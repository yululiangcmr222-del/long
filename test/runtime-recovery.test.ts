import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { sealCheckpoint } from '../packages/host/src/compaction-checkpoints.ts';
import { compactingProvider, projectContext } from '../packages/host/src/context-compaction.ts';
import { AgentRuntime } from '@long/agent-runtime';
import { Agent } from '@long/agent-core';
import { MockProvider, textTurn } from '@long/ai';
import { SessionStore, WorkspaceRegistry } from '../packages/host/src/chat-store.ts';
import { lockDataDirectory } from '../packages/host/src/data-directory-lock.ts';
import { createChatServer } from '../packages/host/src/chat-server.ts';
const agent = () => new Agent({ provider: new MockProvider([textTurn('ok')]), model: 'mock' });

for (const main of ['missing', 'corrupt']) test(`snapshot-only recovery (${main} main) reports the same conflict for status and chat`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-snapshot-owner-'));
  let server: ReturnType<typeof createChatServer> | undefined;
  try {
    const first = join(dir, 'first'), second = join(dir, 'second');
    await mkdir(first); await mkdir(second);
    const registry = new WorkspaceRegistry(dir);
    await registry.load([first, second]);
    const workspace = registry.list().find(item => item.name === 'first')!;
    await mkdir(join(dir, 'runtime-safety'));
    await writeFile(join(dir, 'runtime-safety', 'session-one.json'), JSON.stringify({ sessionId: 'session-one', runId: 'run-one', reason: 'running' }));
    await writeFile(join(dir, 'runtime-safety', 'session-one.snapshot'), JSON.stringify({ runId: 'run-one', session: {
      id: 'session-one', workspaceId: workspace.id, title: 'Recovery', messages: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } }));
    const mainFile = join(dir, 'sessions', 'session-one.json');
    if (main === 'corrupt') { await mkdir(join(dir, 'sessions'), { recursive: true }); await writeFile(mainFile, '{broken'); }
    const provider = new MockProvider([]);
    let calls = 0;
    provider.stream = async function* () { calls++; yield* textTurn('unexpected'); };
    server = createChatServer({ dataDir: dir, workspace: second, provider, mode: 'demo', restrictedMode: true });
    await server.ready;
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    // The destructive listing deliberately rejects corrupt main files before checking recovery.
    if (main === 'missing') assert.equal((await fetch(`${base}/api/workspaces/${workspace.id}`, { method: 'DELETE' })).status, 409);
    const listing = await (await fetch(`${base}/api/sessions?scope=registered`)).json();
    assert.ok(listing.sessions.some((session: { id: string }) => session.id === 'session-one'));
    const status = await (await fetch(`${base}/api/sessions/session-one`)).json();
    assert.equal(status.startConflict.blockedRun.recoveryAction, 'retry-save');
    const chat = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'session-one', message: 'continue' }) });
    assert.equal(chat.status, 409);
    assert.deepEqual(await chat.json(), status.startConflict);
    assert.equal(calls, 0);
    if (main === 'corrupt') assert.equal(await readFile(mainFile, 'utf8'), '{broken');
    else await assert.rejects(readFile(mainFile), { code: 'ENOENT' });
  } finally {
    await server?.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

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

test('hard kill after a real tool write informs the next run without replay or blocking siblings', { timeout: 30000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-kill-'));
  await mkdir(join(dir, 'workspace'));
  const child = fork(new URL('./fixtures/interrupted-chat.mjs', import.meta.url), [dir], { env: { ...process.env, HARNESS_TOOLS: 'write', HARNESS_WORKSPACES: '', HARNESS_WORKSPACE: join(dir, 'workspace') } });
  const exited = once(child, 'exit');
  try {
    const [port] = await once(child, 'message', { signal: AbortSignal.timeout(10000) });
    const base = `http://127.0.0.1:${port}`;
    const post = (url: string, body: object) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const workspaceResponse = await fetch(base + '/api/workspaces');
    assert.equal(workspaceResponse.status, 200);
    const { workspaces } = await workspaceResponse.json();
    assert.equal(workspaces.length, 1, 'fixture must register its isolated workspace before accepting requests');
    const sessionResponse = await post(base + '/api/sessions', { workspaceId: workspaces[0].id });
    assert.equal(sessionResponse.status, 200);
    const { session } = await sessionResponse.json();
    const returned = once(child, 'message', { signal: AbortSignal.timeout(10000) });
    const response = await post(base + '/api/chat', { sessionId: session.id, message: 'write once' });
    assert.equal(response.status, 200);
    assert.equal((await returned)[0], 'tool-returned');
    child.kill('SIGKILL'); await exited;
    assert.throws(() => lockDataDirectory(dir), /独占/);
    await rm(join(dir, 'server.lock')); // Test owns the directory and observed its only writer exit.
    const server = createChatServer({ dataDir: dir, mode: 'demo', model: 'mock' });
    try {
      await server.ready;
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const restarted = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const { blockedRun } = await (await fetch(restarted + '/api/sessions/' + session.id)).json();
      assert.equal(blockedRun, null);
      const { session: sibling } = await (await post(restarted + '/api/sessions', { workspaceId: workspaces[0].id })).json();
      for (const id of [sibling.id, session.id]) {
        const allowed = await post(restarted + '/api/chat', { sessionId: id, message: 'hello' });
        assert.equal(allowed.status, 200);
        await allowed.text();
      }
      const resumed = await new SessionStore(dir).get(session.id);
      assert.ok(resumed?.messages.some(message => message.role === 'user' && message.internal && /returned.*write/.test(message.content)));
      assert.equal(await readFile(join(workspaces[0].path, 'effects.txt'), 'utf8'), 'once\n');
    } finally { await server.shutdown(); }
  } finally { child.kill('SIGKILL'); await exited; await rm(dir, { recursive: true, force: true }); }
});

for (const fault of ['owner', 'message', 'compaction']) test(`recovery rejects conflicting ${fault} without replacing data`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-invalid-snapshot-'));
  const session = await new SessionStore(dir).create('original');
  const main = join(dir, 'sessions', `${session.id}.json`);
  const before = await readFile(main);
  const journal = join(dir, 'runtime-safety');
  await mkdir(journal);
  const runId = 'failed-save';
  await writeFile(join(journal, `${session.id}.json`), JSON.stringify({ sessionId: session.id, runId, reason: 'save-failed' }));
  const file = join(journal, `${session.id}.snapshot`);
  const snapshot = JSON.stringify({ runId, session: { ...session, ...(fault === 'owner' ? { workspaceId: 'different' } : fault === 'message' ? { messages: [null] } : { compaction: { summary: 'old', firstKept: 99, tokensBefore: 500 } }) } });
  await writeFile(file, snapshot);
  const server = createChatServer({ dataDir: dir, mode: 'demo' });
  try {
    await server.ready;
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
    const retry = await fetch(base + '/runs/retry-save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: session.id, runId, confirmed: true }) });
    assert.ok(!retry.ok);
    assert.deepEqual(await readFile(main), before);
    assert.equal(await readFile(file, 'utf8'), snapshot);
    const detail = await (await fetch(`${base}/sessions/${session.id}`)).json();
    assert.equal(detail.blockedRun, null);
    assert.ok(detail.recoveryWarning);
  } finally { await server.shutdown(); await rm(dir, { recursive: true, force: true }); }
});

test('restart restores a matching snapshot with no acknowledgement step', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-crash-'));
  const store = new SessionStore(dir);
  const session = await store.create('workspace');
  const healthy = await store.create('workspace');
  const main = join(dir, 'sessions', `${session.id}.json`);
  await writeFile(main, '{');
  const runId = 'interrupted-run';
  await mkdir(join(dir, 'runtime-safety'));
  await writeFile(join(dir, 'runtime-safety', `${session.id}.json`), JSON.stringify({ sessionId: session.id, runId, reason: 'running' }));
  session.messages = JSON.parse(JSON.stringify([{role:'assistant',content:'recovered answer'},
    {role:'user',content:'middle '.repeat(300)}, {role:'user',content:'latest'}]));
  session.compaction = {summary:'first',firstKept:1,tokensBefore:500};
  sealCheckpoint(session.messages, session.compaction);
  await writeFile(join(dir, 'runtime-safety', `${session.id}.snapshot`), JSON.stringify({ runId, session }));
  const server = createChatServer({ dataDir: dir, mode: 'demo' });
  try {
    await server.ready;
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const post = (route: string) => fetch(`http://127.0.0.1:${port}/api/runs/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: session.id, runId, confirmed: true }) });
    const base = `http://127.0.0.1:${port}/api/sessions`;
    const list = await (await fetch(base + '?workspaceId=workspace')).json();
    assert.deepEqual(list.sessions.map((s: { id: string }) => s.id).sort(), [session.id, healthy.id].sort());
    assert.equal((await fetch(base + '/' + healthy.id)).status, 200);
    assert.equal((await (await fetch(base + '/' + session.id)).json()).blockedRun.reason, 'save-failed');
    assert.equal(await readFile(main, 'utf8'), '{');
    assert.equal((await post('retry-save')).status, 200);
    assert.equal((await (await fetch(base + '/' + session.id)).json()).blockedRun, null);
    const restored = (await new SessionStore(dir).get(session.id))!;
    assert.deepEqual(restored.messages,session.messages);
    assert.match(projectContext(restored.messages,restored.compaction)[0]!.content,/first/);
    const wrapped = compactingProvider(new MockProvider([textTurn('updated')]), {
      manual:{instructions:''}, record:restored.compaction, commit:async compaction=>{await store.save({...restored,compaction});}
    });
    for await (const event of wrapped.stream({model:'mock',messages:restored.messages})) void event;
    const reloaded = (await new SessionStore(dir).get(session.id))!;
    assert.deepEqual(reloaded.messages,session.messages);
    assert.match(projectContext(reloaded.messages,reloaded.compaction)[0]!.content,/updated/);
  } finally { await server.shutdown(); await rm(dir, { recursive: true, force: true }); }
});

test('recovery detail distinguishes a pending save from a required manual action',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'long-retry-detail-'));
  const store=new SessionStore(dir);
  const session=await store.create('workspace');
  const runId='retrying';
  const journal=join(dir,'runtime-safety');
  await mkdir(journal);
  await writeFile(join(journal,session.id+'.json'),JSON.stringify({sessionId:session.id,runId,reason:'save-failed'}));
  await writeFile(join(journal,session.id+'.snapshot'),JSON.stringify({session,runId}));
  const server=createChatServer({dataDir:dir,mode:'demo'});
  let release!:()=>void,started!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const saving=new Promise<void>(resolve=>{started=resolve;});
  try {
    await server.ready;
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${(server.address() as {port:number}).port}/api`;
    t.mock.method(SessionStore.prototype,'save',async()=>{started();await hold;throw Error('fixture save failed');});
    const retry=fetch(base+'/runs/retry-save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:session.id,runId,confirmed:true})});
    await Promise.race([saving,retry.then(()=>{throw Error('retry returned before save');})]);
    const detail=async()=>await (await fetch(`${base}/sessions/${session.id}?historyPage=0`)).json();
    const pending=await detail();
    release();await retry;
    assert.equal(pending.blockedRun.recoveryAction,null);
    assert.equal(pending.recoveryPending,true);
    const failed=await detail();
    assert.ok(!failed.recoveryPending);
    assert.equal(failed.blockedRun.recoveryAction,'retry-save');
  } finally {release();await server.shutdown();await rm(dir,{recursive:true,force:true});}
});

test('snapshot-only pending session prevents workspace removal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-owner-'));
  const registry = new WorkspaceRegistry(dir);
  const a = await registry.add(await mkdtemp(join(dir, 'a-')));
  const b = await registry.add(await mkdtemp(join(dir, 'b-')));
  const store = new SessionStore(dir);
  const session = await store.create(a.id);
  const sibling = await store.create('alternate-history-owner');
  const other = await store.create(b.id);
  await writeFile(join(dir, 'workspaces.json'), JSON.stringify({ schemaVersion: 1, workspaces: [
    {path:a.path,ownerId:a.id}, {path:a.path,retiredId:'alternate-history-owner'}, {path:b.path,ownerId:b.id},
  ] }));
  const runId = 'interrupted';
  const journal = join(dir, 'runtime-safety');
  await mkdir(journal);
  await store.delete(session.id);
  await writeFile(join(journal, session.id + '.json'), JSON.stringify({ sessionId: session.id, runId, reason: 'save-failed' }));
  const snapshot = join(journal, session.id + '.snapshot');
  const valid = JSON.stringify({ session, runId });
  await writeFile(snapshot, valid);
  const server = createChatServer({ dataDir: dir, workspace: a.path, mode: 'demo' });
  try {
    await server.ready;
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
    const post = (path: string, data: object) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    assert.equal((await fetch(base + '/workspaces/' + a.id, { method: 'DELETE' })).status, 409);
    const chat = (sessionId: string) => post('/chat', { sessionId, message: 'hello' });
    const otherResponse = await chat(other.id);
    assert.equal(otherResponse.status, 200); await otherResponse.text();
    assert.equal((await post('/runs/retry-save', { sessionId: session.id, runId })).status, 200);
    const siblingResponse = await chat(sibling.id);
    assert.equal(siblingResponse.status, 200); await siblingResponse.text();
  } finally { await server.shutdown(); await rm(dir, { recursive: true, force: true }); }
});

for (const snapshot of [undefined, '{', JSON.stringify({ runId: 'lost', session: { id: 'wrong' } })]) test(`unusable snapshot (${snapshot ?? 'missing'}) does not block the session after restart`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-lost-save-'));
  const workspace = await mkdtemp(join(dir, 'workspace-'));
  const registry = new WorkspaceRegistry(dir);
  const { id: workspaceId } = await registry.add(workspace);
  const store = new SessionStore(dir);
  const session = await store.create(workspaceId);
  const journal = join(dir, 'runtime-safety');
  await mkdir(journal);
  await writeFile(join(journal, `${session.id}.json`), JSON.stringify({ sessionId: session.id, runId: 'lost', reason: 'save-failed', toolHint: { phase: 'requested', step: 1, batch: 'write (a.txt)' } }));
  if (snapshot !== undefined) await writeFile(join(journal, `${session.id}.snapshot`), snapshot);
  const server = createChatServer({ dataDir: dir, workspace, mode: 'demo', model: 'mock' });
  try {
    await server.ready;
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
    const detail = async () => (await fetch(`${base}/sessions/${session.id}`)).json();
    const before = await detail();
    assert.equal(before.blockedRun, null);
    assert.ok(before.recoveryWarning);
    const post = (path: string, body: object) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post('/runs/retry-save', { sessionId: session.id, runId: 'lost' })).status, 409);
    const chat = await post('/chat', { sessionId: session.id, message: 'next' });
    assert.equal(chat.status, 200);
    await chat.text();
    assert.ok((await store.get(session.id))?.messages.some(message => message.role === 'user' && message.internal && /write \(a\.txt\)/.test(message.content)));
    assert.equal((await detail()).recoveryWarning, undefined);
  } finally { await server.shutdown(); await rm(dir, { recursive: true, force: true }); }
});

test('interruption survives recovered save and the next run checkpoint until history commits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-pending-hint-'));
  try {
    await writeFile(join(dir, 's.json'), JSON.stringify({ sessionId: 's', runId: 'old', reason: 'running', toolHint: { phase: 'returned', step: 1, batch: 'write (a.txt)' } }));
    await writeFile(join(dir, 's.snapshot'), JSON.stringify({ runId: 'old', session: {} }));
    assert.equal(await new AgentRuntime(dir).retrySave('s', 'old', async () => {}), true);
    const owner = new AgentRuntime(dir);
    assert.match(owner.interruptionContext('s')!, /write \(a\.txt\)/);
    const handle = owner.start({ sessionId: 's', agent: agent(), input: 'next', persist: async () => {} });
    assert.match(new AgentRuntime(dir).interruptionContext('s')!, /write \(a\.txt\)/);
    await handle.completion;
    assert.equal(new AgentRuntime(dir).interruptionContext('s'), undefined);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('stale snapshot cannot be restored for a different interrupted run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-stale-snapshot-'));
  try {
    await writeFile(join(dir, 'session-one.json'), JSON.stringify({ sessionId: 'session-one', runId: 'current', reason: 'running' }));
    await writeFile(join(dir, 'session-one.snapshot'), JSON.stringify({ runId: 'older', session: {} }));
    const runtime = new AgentRuntime(dir);
    assert.equal(runtime.getBlocked('session-one'), undefined);
    assert.match(runtime.interruptionContext('session-one')!, /interrupted/);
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
    const restarted = new AgentRuntime(dir);
    assert.equal(restarted.getBlocked('session-one'), undefined);
    assert.equal(restarted.hasLostSave('session-one'), true);
    const count = instance.history.length;
    assert.equal(await runtime.retrySave('session-one', handle.runId), true);
    assert.equal(instance.history.length, count);
    assert.equal(saves, 2);
    assert.equal(new AgentRuntime(dir).getBlocked('session-one'), undefined);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('legacy uncertain runs survive restart as context, not a block', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-recovery-'));
  try {
    for (const reason of ['running', 'outcome-unknown']) {
      await writeFile(join(dir, 'session-one.json'), JSON.stringify({ sessionId: 'session-one', runId: 'run-one', reason }));
      const runtime = new AgentRuntime(dir);
      assert.equal(runtime.startConflictCode('session-one'), null);
      assert.match(runtime.interruptionContext('session-one')!, /interrupted/);
      await runtime.start({ sessionId: 'session-one', agent: agent(), input: 'next', persist: async () => {} }).completion;
      assert.equal(new AgentRuntime(dir).interruptionContext('session-one'), undefined);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('restart recovery saves only and removes the persistence block', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'long-recovery-'));
  try {
    await writeFile(join(dir, 'session-one.json'), JSON.stringify({ sessionId: 'session-one', runId: 'run-one', reason: 'save-failed' }));
    await writeFile(join(dir, 'session-one.snapshot'), JSON.stringify({ runId: 'run-one', session: {} }));
    const runtime = new AgentRuntime(dir);
    let saved = 0;
    assert.equal(await runtime.retrySave('session-one', 'wrong', async () => { saved++; }), false);
    assert.equal(await runtime.retrySave('session-one', 'run-one', async () => { saved++; }), true);
    assert.equal(saved, 1);
    assert.equal(new AgentRuntime(dir).getBlocked('session-one'), undefined);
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
    const actual=await realpath(dir);
    assert.ok(JSON.parse(await readFile(join(dir, 'workspaces.json'), 'utf8')).aliases.some((a:{cwd:string})=>a.cwd===actual));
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
      if (restarted) await writeFile(join(dir, 'session-one.snapshot'), JSON.stringify({ runId: handle.runId, session: {} }));
      const owner = restarted ? new AgentRuntime(dir) : runtime;
      const saving = owner.retrySave('session-one', handle.runId, async () => {}, () => gate);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(await owner.retrySave('session-one', handle.runId), false);
      assert.throws(() => owner.start({ sessionId: 'session-one', agent: agent(), input: 'again', persist: async () => {} }), /recovery/);
      release();
      assert.equal(await saving, true);
      assert.equal(owner.getBlocked('session-one'), undefined);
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
      if (++saves === 1) {
        await writeFile(join(dir, 'session-one.snapshot'), JSON.stringify({ runId: handle.runId, session: {} }));
        await rm(target);
        await mkdir(target);
      }
    }, cleanup: async () => { cleaned = true; } });
    await assert.rejects(handle.completion);
    assert.equal(cleaned, false);
    assert.equal(runtime.getBlocked('session-one')?.reason, 'save-failed');
    await rm(target, { recursive: true });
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
  await writeFile(join(dir, 'runtime-safety', `${session.id}.snapshot`), JSON.stringify({ session, runId: 'run-one' }));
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
