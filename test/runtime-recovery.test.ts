import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { AgentRuntime } from '@long/agent-runtime';
import { Agent } from '@long/agent-core';
import { MockProvider, textTurn } from '@long/ai';
import { SessionStore, WorkspaceRegistry } from '../examples/chat-store.ts';
import { lockDataDirectory } from '../examples/data-directory-lock.ts';
import { createChatServer } from '../examples/chat-server.ts';
const agent = () => new Agent({ provider: new MockProvider([textTurn('ok')]), model: 'mock' });

test('initialization failure is handled without a request and releases ownership', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-init-'));
  try {
    await writeFile(join(dir, 'workspaces.json'), '{broken');
    const server = createChatServer({ dataDir: dir, mode: 'demo' });
    server.listen(0, '127.0.0.1');
    await new Promise(resolve => setTimeout(resolve, 30));
    await assert.rejects(server.ready, /索引/);
    await server.shutdown();
    lockDataDirectory(dir)();
    assert.equal(await readFile(join(dir, 'workspaces.json'), 'utf8'), '{broken');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('restart restores a matching snapshot before allowing acknowledgement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-crash-'));
  const store = new SessionStore(dir);
  const session = await store.create('workspace');
  const runId = 'interrupted-run';
  await mkdir(join(dir, 'runtime-safety'));
  await writeFile(join(dir, 'runtime-safety', `${session.id}.json`), JSON.stringify({ sessionId: session.id, runId, reason: 'running' }));
  await writeFile(join(dir, 'runtime-safety', `${session.id}.snapshot`), JSON.stringify({ runId, session: { ...session, messages: [{ role: 'assistant', content: 'recovered answer' }] } }));
  const server = createChatServer({ dataDir: dir, mode: 'demo' });
  try {
    await server.ready;
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const post = (route: string) => fetch(`http://127.0.0.1:${port}/api/runs/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: session.id, runId, confirmed: true }) });
    assert.equal((await post('acknowledge')).status, 409);
    assert.equal((await post('retry-save')).status, 200);
    assert.equal((await store.get(session.id))?.messages[0]?.content, 'recovered answer');
    assert.equal((await post('acknowledge')).status, 200);
  } finally { await server.shutdown(); await rm(dir, { recursive: true, force: true }); }
});

test('stale snapshot cannot be restored for a different interrupted run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-stale-snapshot-'));
  try {
    await writeFile(join(dir, 'session-one.json'), JSON.stringify({ sessionId: 'session-one', runId: 'current', reason: 'running' }));
    await writeFile(join(dir, 'session-one.snapshot'), JSON.stringify({ runId: 'older', session: {} }));
    const runtime = new AgentRuntime(dir);
    assert.equal(runtime.getBlocked('session-one')?.reason, 'outcome-unknown');
    assert.equal(await runtime.retrySave('session-one', 'current', async () => assert.fail('must not restore an old run')), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('shutdown waits for persistence and refuses new runs', async () => {
  const runtime = new AgentRuntime();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const handle = runtime.start({ sessionId: 's', agent: agent(), input: 'go', persist: () => gate });
  let finished = false;
  const stop = runtime.shutdown().then(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  assert.throws(() => runtime.start({ sessionId: 'b', agent: agent(), input: 'go', persist: async () => {} }), /shutting down/);
  release(); await stop; await handle.completion;
});

test('failed save persists protection; retry never reruns the agent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-recovery-'));
  try {
    const runtime = new AgentRuntime(dir);
    let saves = 0;
    const instance = agent();
    const handle = runtime.start({ sessionId: 'session-one', agent: instance, input: 'go', persist: async () => { if (++saves === 1) throw new Error('disk failure'); } });
    await assert.rejects(handle.completion, /disk failure/);
    assert.equal(new AgentRuntime(dir).getBlocked('session-one')?.reason, 'save-failed');
    const count = instance.history.length;
    assert.equal(await runtime.retrySave('session-one', handle.runId), true);
    assert.equal(instance.history.length, count);
    assert.equal(saves, 2);
    assert.equal(new AgentRuntime(dir).getBlocked('session-one'), undefined);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('unfinished run survives restart and requires matching acknowledgement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-recovery-'));
  try {
    await writeFile(join(dir, 'session-one.json'), JSON.stringify({ sessionId: 'session-one', runId: 'run-one', reason: 'running' }));
    const runtime = new AgentRuntime(dir);
    assert.equal(runtime.getBlocked('session-one')?.reason, 'outcome-unknown');
    assert.equal(runtime.acknowledgeUnknown('session-one', 'wrong'), false);
    assert.equal(runtime.acknowledgeUnknown('session-one', 'run-one'), true);
    assert.equal(new AgentRuntime(dir).getBlocked('session-one'), undefined);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('restart recovery saves only and retains human-review protection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-recovery-'));
  try {
    await writeFile(join(dir, 'session-one.json'), JSON.stringify({ sessionId: 'session-one', runId: 'run-one', reason: 'save-failed' }));
    const runtime = new AgentRuntime(dir);
    let saved = 0;
    assert.equal(await runtime.retrySave('session-one', 'wrong', async () => { saved++; }), false);
    assert.equal(await runtime.retrySave('session-one', 'run-one', async () => { saved++; }), true);
    assert.equal(saved, 1);
    assert.equal(new AgentRuntime(dir).getBlocked('session-one')?.reason, 'outcome-unknown');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('corrupt workspace indexes are not silently replaced', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-store-'));
  try {
    const path = join(dir, 'workspaces.json');
    await writeFile(path, '{broken');
    await assert.rejects(new WorkspaceRegistry(dir).load([]), /索引/);
    assert.equal(await readFile(path, 'utf8'), '{broken');
    const store = new SessionStore(dir);
    const session = await store.create('workspace');
    await writeFile(join(dir, 'sessions', `${session.id}.json`), '{broken');
    await assert.rejects(store.get(session.id), /无法读取会话/);
    assert.equal(await store.get('missing-session'), undefined);
    const invalid = JSON.stringify({ ...session, messages: 'damaged' });
    await writeFile(join(dir, 'sessions', `${session.id}.json`), invalid);
    await assert.rejects(store.get(session.id), /无法读取会话/);
    assert.equal(await readFile(join(dir, 'sessions', `${session.id}.json`), 'utf8'), invalid);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('directory ownership rejects another writer and releases explicitly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-lock-'));
  try {
    const release = lockDataDirectory(dir);
    assert.throws(() => lockDataDirectory(dir), /独占/);
    release(); release();
    lockDataDirectory(dir)();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('cleanup runs after safety commit and cleanup failure does not block a saved run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-cleanup-'));
  try {
    const runtime = new AgentRuntime(dir);
    let cleaned = false;
    await runtime.start({ sessionId: 'session-one', agent: agent(), input: 'go', persist: async () => {}, cleanup: async () => {
      assert.equal(new AgentRuntime(dir).getBlocked('session-one'), undefined);
      cleaned = true;
      throw new Error('cleanup unavailable');
    } }).completion;
    assert.equal(cleaned, true);
    assert.equal(runtime.getBlocked('session-one'), undefined);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('shutdown waits for an already accepted workspace write request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-drain-'));
  const server = createChatServer({ dataDir: dir, mode: 'demo' });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    let arrived!: () => void;
    const received = new Promise<void>(resolve => { arrived = resolve; });
    server.once('request', arrived);
    const req = request(`http://127.0.0.1:${port}/api/workspaces`, { method: 'POST', headers: { 'content-type': 'application/json' } });
    const response = new Promise<number | undefined>((resolve, reject) => { req.once('error', reject); req.once('response', res => { res.resume(); res.once('end', () => resolve(res.statusCode)); }); });
    req.write('{"path":');
    await received;
    let finished = false;
    const stop = server.shutdown().then(() => { finished = true; });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(finished, false);
    req.end(JSON.stringify(dir) + '}');
    assert.equal(await response, 200);
    await stop;
    assert.ok(JSON.parse(await readFile(join(dir, 'workspaces.json'), 'utf8')).includes(await realpath(dir)));
  } finally { await server.shutdown(); await rm(dir, { recursive: true, force: true }); }
});

test('recovery cleanup keeps the session locked until it settles', async () => {
  for (const restarted of [false, true]) {
    const dir = await mkdtemp(join(tmpdir(), 'long-retry-lock-'));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
      const runtime = new AgentRuntime(dir);
      let fail = true;
      const handle = runtime.start({ sessionId: 'session-one', agent: agent(), input: 'go', persist: async () => {
        if (fail) throw new Error('disk failure');
      }, cleanup: () => gate });
      await assert.rejects(handle.completion);
      fail = false;
      const owner = restarted ? new AgentRuntime(dir) : runtime;
      const saving = owner.retrySave('session-one', handle.runId, async () => {}, () => gate);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(owner.acknowledgeUnknown('session-one', handle.runId), false);
      assert.throws(() => owner.start({ sessionId: 'session-one', agent: agent(), input: 'again', persist: async () => {} }), /recovery/);
      release();
      assert.equal(await saving, true);
      if (restarted) assert.equal(owner.acknowledgeUnknown('session-one', handle.runId), true);
      await owner.start({ sessionId: 'session-one', agent: agent(), input: 'again', persist: async () => {} }).completion;
    } finally { release(); await rm(dir, { recursive: true, force: true }); }
  }
});

test('failed safety commit retains recovery material until retry succeeds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-commit-'));
  const target = join(dir, 'session-one.json');
  try {
    const runtime = new AgentRuntime(dir);
    let saves = 0;
    let cleaned = false;
    const handle = runtime.start({ sessionId: 'session-one', agent: agent(), input: 'go', persist: async () => {
      if (++saves === 1) await rm(target);
    }, cleanup: async () => { cleaned = true; } });
    await assert.rejects(handle.completion);
    assert.equal(cleaned, false);
    assert.equal(new AgentRuntime(dir).getBlocked('session-one')?.reason, 'save-failed');
    assert.equal(await runtime.retrySave('session-one', handle.runId), true);
    assert.equal(cleaned, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('blocked sessions reject patch and delete; shutdown releases directory ownership', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-blocked-'));
  const store = new SessionStore(dir);
  const session = await store.create('workspace');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(dir, 'runtime-safety'));
  await writeFile(join(dir, 'runtime-safety', `${session.id}.json`), JSON.stringify({ sessionId: session.id, runId: 'run-one', reason: 'save-failed' }));
  const server = createChatServer({ dataDir: dir, mode: 'demo' });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    for (const method of ['PATCH', 'DELETE']) {
      const response = await fetch(`http://127.0.0.1:${port}/api/sessions/${session.id}`, { method, headers: { 'content-type': 'application/json' }, ...(method === 'PATCH' ? { body: JSON.stringify({ title: 'changed' }) } : {}) });
      assert.equal(response.status, 409);
    }
    assert.equal((await store.get(session.id))?.title, session.title);
    await server.shutdown();
    lockDataDirectory(dir)();
  } finally { await server.shutdown(); await rm(dir, { recursive: true, force: true }); }
});
