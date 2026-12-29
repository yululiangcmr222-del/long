import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { SessionStore, WorkspaceRegistry, deriveTitle, toMeta, workspaceId } from '../packages/host/src/chat-store.ts';
import type { RunStats } from '../packages/host/src/chat-store.ts';

let dataDir: string;
let sandbox: string;

before(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'harness-store-'));
  sandbox = mkdtempSync(join(tmpdir(), 'harness-store-ws-'));
});

after(() => {
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(sandbox, { recursive: true, force: true });
});

test('sidebar shares parses but detects replacement and reports corruption to each reader', async t => {
  const root = join(dataDir, 'sidebar');
  const store = new SessionStore(root);
  const { id } = await store.create('owner', 'first');
  const file = join(root, 'sessions', `${id}.json`);
  const parse = t.mock.method(JSON, 'parse');
  const list = () => store.list(undefined, assert.fail);
  const [a, b] = await Promise.all([list(), list()]);
  a[0]!.title = 'mutated';
  assert.equal(b[0]!.title, 'first');
  assert.equal((await list())[0]!.title, 'first');
  assert.equal(parse.mock.callCount(), 1);
  await writeFile(file + '.new', (await readFile(file, 'utf8')).replace('first', 'other'));
  await rename(file + '.new', file);
  assert.equal((await list())[0]!.title, 'other');
  await writeFile(file, '{');
  const bad: string[] = [];
  await Promise.all([1, 2].map(() => store.list(undefined, key => bad.push(key))));
  assert.deepEqual(bad, [id, id]);
  await assert.rejects(store.list(undefined));
});

test('a pending legacy lookup cannot mask writes or freeze legacy ownership', async () => {
  const root = join(dataDir, 'pending');
  let owner = 'one';
  let signal!: () => void, unblock!: () => void;
  const started = new Promise<void>(resolve => { signal = resolve; });
  const release = new Promise<void>(resolve => { unblock = resolve; });
  let first = true;
  const store = new SessionStore(root, async () => {
    if (first) { first = false; signal(); await release; }
    return owner;
  });
  const legacy = await store.create('owner');
  const file = join(root, 'sessions', `${legacy.id}.json`);
  await writeFile(file, JSON.stringify({ id: legacy.id, projectRoot: sandbox }));
  const list = () => store.list(undefined, assert.fail);
  const pending = list();
  await started;
  const added = await store.create('owner');
  const next = list();
  unblock();
  assert.equal((await next).length, 2);
  await pending;
  await store.delete(added.id);
  owner = 'two';
  assert.deepEqual((await list()).map(m => m.workspaceId), ['two']);
});

describe('workspaceId', () => {
  test('is stable and case-insensitive', () => {
    assert.equal(workspaceId('C:\\Workspace\\Long'), workspaceId('C:\\Workspace\\Long'));
    assert.equal(workspaceId('C:\\Workspace\\Long'), workspaceId('c:\\workspace\\long'));
    assert.notEqual(workspaceId('C:\\a'), workspaceId('C:\\b'));
  });
});

describe('WorkspaceRegistry', () => {
  test('adds directories, dedupes by real path and persists', async () => {
    const registry = new WorkspaceRegistry(dataDir);
    await registry.load([sandbox]);

    assert.equal(registry.list().length, 1);
    const first = registry.list()[0];
    assert.equal(first?.path, realpathSync.native(sandbox));

    const again = await registry.add(sandbox);
    assert.equal(again.id, first?.id);

    const second = await registry.add(dataDir);
    assert.equal(registry.list().length, 2);
    assert.notEqual(second.id, first?.id);

    // A fresh instance reads the same index file.
    const reloaded = new WorkspaceRegistry(dataDir);
    await reloaded.load([]);
    assert.deepEqual(
      reloaded.list().map((workspace) => workspace.id).sort(),
      registry.list().map((workspace) => workspace.id).sort(),
    );
  });

  test('removes a workspace from the index', async () => {
    const indexDir = mkdtempSync(join(tmpdir(), 'harness-store-index-'));
    try {
      const registry = new WorkspaceRegistry(indexDir);
      await registry.load([sandbox]);
      const first = registry.list()[0]!;
      const second = await registry.add(indexDir);
      assert.deepEqual(await Promise.all([registry.remove(first.id), registry.remove(second.id)]), ['removed', 'last']);
      assert.equal(await registry.remove(first.id), 'missing');
      const restarted = new WorkspaceRegistry(indexDir);
      await restarted.load([]);
      assert.deepEqual(restarted.list(), [second]);
    } finally {
      rmSync(indexDir, { recursive: true, force: true });
    }
  });

  test('retiring a restored but unregistered checkout preserves read-only history across restart', async () => {
    const dir = mkdtempSync(join(dataDir, 'retire-'));
    const path = join(realpathSync.native(dir), 'checkout');
    const index = join(dir, 'workspaces.json');
    await writeFile(index, JSON.stringify([{ path, projectRoot: sandbox }]));
    const registry = new WorkspaceRegistry(dir);
    await registry.load([]);
    const old = registry.historyRoots()[0];
    assert.ok(old);
    const saved = await readFile(index, 'utf8');
    mkdirSync(path);
    const matches = (candidate: string) => candidate === path;
    await assert.rejects(registry.retireCheckouts(matches, async () => { throw Error('dirty'); }), /dirty/);
    assert.deepEqual(registry.historyRoots(), [old]);
    assert.equal(registry.get(old.id), undefined);
    assert.equal(await readFile(index, 'utf8'), saved);
    await registry.retireCheckouts(matches, async () => { rmSync(path, { recursive: true }); });
    mkdirSync(path);
    const restarted = new WorkspaceRegistry(dir);
    await restarted.load([]);
    assert.equal(restarted.get(old.id), undefined, 'recreated path must not reactivate retired history');
    const fresh = await restarted.add(path);
    assert.notEqual(fresh.id, old.id);
    assert.deepEqual(restarted.historyRoots(), [old]);
  });

  test('reports the malformed index entry without rewriting valid siblings', async () => {
    const dir = mkdtempSync(join(dataDir, 'mixed-'));
    const file = join(dir, 'workspaces.json');
    const original = Buffer.from(JSON.stringify([sandbox, { path: 42 }], null, 4) + '\n');
    await writeFile(file, original);
    await assert.rejects(new WorkspaceRegistry(dir).load([]), /第 2 项/);
    assert.deepEqual(await readFile(file), original);
  });

  test('retains an offline saved directory across startup and later registry changes', async () => {
    const index = mkdtempSync(join(dataDir, 'index-'));
    const offline = mkdirSync(join(index, 'offline'), { recursive: true })!;
    const registry = new WorkspaceRegistry(index);
    const original = await registry.add(offline);
    rmSync(offline, { recursive: true });
    const restarted = new WorkspaceRegistry(index);
    await restarted.load([]);
    await restarted.add(sandbox);
    assert.equal(restarted.get(original.id), undefined);
    mkdirSync(offline);
    const restored = new WorkspaceRegistry(index);
    await restored.load([]);
    assert.deepEqual(restored.get(original.id), original);
  });

  test('refuses distinct canonical paths with a legacy ID collision', async t => {
    const parent = mkdtempSync(join(dataDir, 'case-'));
    const a = join(parent, 'App'), b = join(parent, 'app');
    mkdirSync(a);
    if (existsSync(b)) return t.skip('case-insensitive volume');
    mkdirSync(b);
    const registry = new WorkspaceRegistry(undefined);
    await registry.add(a);
    await assert.rejects(registry.add(b), /ID 冲突/);
  });

  test('availability status distinguishes missing directories from retired history', async () => {
    const dir = mkdtempSync(join(dataDir, 'status-'));
    const root = join(dir, 'root');
    mkdirSync(root);
    const registry = new WorkspaceRegistry(dir);
    const workspace = await registry.add(root);
    assert.deepEqual(await registry.status(workspace.id), { available: true });
    rmSync(root, { recursive: true });
    assert.deepEqual(await registry.status(workspace.id), { available: false, reason: 'missing-directory' });
    assert.deepEqual(await registry.status('unknown'), { available: false, reason: 'unregistered' });
  });

  test('confirmed legacy recovery preserves original owner through restart', async () => {
    const dir = mkdtempSync(join(dataDir, 'recover-'));
    const path = realpathSync.native(mkdtempSync(join(dir, 'repo-')));
    execFileSync('git', ['init', path]);
    const id = workspaceId(path);
    await writeFile(join(dir, 'workspaces.json'), JSON.stringify([{ retiredId: id, path, projectRoot: path }]));
    const registry = new WorkspaceRegistry(dir);
    await registry.load([]);
    assert.equal(await registry.available(id), false);
    assert.equal((await registry.recoverLegacy(id)).id, id);
    assert.equal(await registry.available(id), true);
    const restarted = new WorkspaceRegistry(dir);
    await restarted.load([]);
    assert.equal(await restarted.available(id), true);
    assert.equal(restarted.historyRoots().length, 0);
  });

  test('legacy recovery rejects an ancestor repository replacing the recorded project', async () => {
    const dir = mkdtempSync(join(dataDir, 'ancestor-'));
    const parent = realpathSync.native(mkdtempSync(join(dir, 'outer-')));
    execFileSync('git',['init',parent]);
    const path = join(parent,'former-repo'); mkdirSync(path);
    const id = workspaceId(path);
    await writeFile(join(dir,'workspaces.json'),JSON.stringify([{retiredId:id,path,projectRoot:path}]));
    const registry = new WorkspaceRegistry(dir); await registry.load([]);
    await assert.rejects(registry.recoverLegacy(id),/所属仓库/);
    assert.equal(await registry.available(id),false);
    assert.equal(existsSync(join(parent,'.git','long-checkout-id')),false);
  });

  test('failed recovery persistence leaves the workspace retired and retryable', async () => {
    const dir = mkdtempSync(join(dataDir,'rollback-'));
    const path = realpathSync.native(mkdtempSync(join(dir,'repo-')));
    execFileSync('git',['init',path]);
    const id = workspaceId(path), index = join(dir,'workspaces.json');
    await writeFile(index,JSON.stringify([{retiredId:id,path}]));
    const registry = new WorkspaceRegistry(dir); await registry.load([]);
    rmSync(index); mkdirSync(index);
    await assert.rejects(registry.recoverLegacy(id));
    assert.equal(registry.get(id),undefined);
    assert.equal(await registry.available(id),false);
    assert.equal(registry.historyRoots().find(w=>w.id===id)?.id,id);
    rmSync(index,{recursive:true});
    assert.equal((await registry.recoverLegacy(id)).id,id);
    const restarted = new WorkspaceRegistry(dir); await restarted.load([]);
    assert.equal(await restarted.available(id),true);
  });

  test('recovery eligibility distinguishes legacy confirmation from conflicting owners', async () => {
    const dir = mkdtempSync(join(dataDir,'eligibility-'));
    const path = realpathSync.native(mkdtempSync(join(dir,'repo-')));
    execFileSync('git',['init',path]);
    const id = workspaceId(path);
    await writeFile(join(dir,'workspaces.json'),JSON.stringify([{retiredId:id,path}]));
    const registry = new WorkspaceRegistry(dir); await registry.load([]);
    assert.equal((await registry.status(id)).canRecoverLegacy,true);
    await registry.add(path);
    assert.equal((await registry.status(id)).canRecoverLegacy,false);
    await assert.rejects(registry.recoverLegacy(id));
  });

  test('legacy recovery accepts a genuine project subdirectory', async () => {
    const dir = mkdtempSync(join(dataDir,'subdir-recovery-'));
    const root = realpathSync.native(mkdtempSync(join(dir,'repo-')));
    execFileSync('git',['init',root]);
    const path = join(root,'src'); mkdirSync(path);
    const id = workspaceId(path);
    await writeFile(join(dir,'workspaces.json'),JSON.stringify([{retiredId:id,path,projectRoot:root}]));
    const registry = new WorkspaceRegistry(dir); await registry.load([]);
    assert.equal((await registry.recoverLegacy(id)).id,id);
    assert.equal(await registry.available(id),true);
  });

  test('known checkout identity survives retirement and blocks a changed checkout after restart', async () => {
    const dir = mkdtempSync(join(dataDir, 'recover-identity-'));
    const path = realpathSync.native(mkdtempSync(join(dir, 'repo-')));
    execFileSync('git', ['init', path]);
    const registry = new WorkspaceRegistry(dir);
    const workspace = await registry.add(path);
    await registry.retireCheckouts(p => p === path, async () => {});
    await writeFile(join(path, '.git', 'long-checkout-id'), '00000000-0000-0000-0000-000000000000');
    const restarted = new WorkspaceRegistry(dir);
    await restarted.load([]);
    await assert.rejects(restarted.recoverLegacy(workspace.id), /身份已变化/);
    assert.equal(await restarted.available(workspace.id), false);
  });

  test('recovery rejects missing directories and conflicting active owners', async () => {
    const dir = mkdtempSync(join(dataDir, 'recover-conflict-'));
    const path = realpathSync.native(sandbox), id = workspaceId(path);
    await writeFile(join(dir, 'workspaces.json'), JSON.stringify([{ retiredId: id, path }]));
    const registry = new WorkspaceRegistry(dir);
    await registry.load([]);
    await registry.add(path);
    await assert.rejects(registry.recoverLegacy(id), /已关联/);
    const missing = mkdtempSync(join(dataDir, 'recover-missing-'));
    await writeFile(join(missing, 'workspaces.json'), JSON.stringify([{ retiredId: id, path: join(missing, 'gone') }]));
    const offline = new WorkspaceRegistry(missing);
    await offline.load([]);
    await assert.rejects(offline.recoverLegacy(id), /ENOENT/);
    assert.equal(await offline.available(id), false);
  });

  test('rejects missing directories', async () => {
    const registry = new WorkspaceRegistry(dataDir);
    await assert.rejects(registry.add(join(sandbox, 'does-not-exist')), /ENOENT|不是目录/);
  });
});

describe('SessionStore', () => {
  test('missing workspaceId resolves the registered root owner rather than a retired path hash', async () => {
    const dir = mkdtempSync(join(dataDir, 'root-owner-'));
    const path = realpathSync.native(sandbox), retiredId = workspaceId(path);
    await writeFile(join(dir, 'workspaces.json'), JSON.stringify([{retiredId,path}]));
    const registry = new WorkspaceRegistry(dir);
    await registry.load([]);
    const active = await registry.add(path);
    const store = new SessionStore(dir, root => registry.rootWorkspaceId(root));
    const record = await store.create(active.id);
    const legacy = {...record, projectRoot:path} as Record<string,unknown>;
    delete legacy.workspaceId;
    await writeFile(join(dir,'sessions',`${record.id}.json`),JSON.stringify(legacy));
    assert.equal((await store.get(record.id))?.workspaceId, active.id);
    assert.notEqual(active.id,retiredId);
  });

  test('missing workspaceId uses the owning project root, never replaces an existing binding', async () => {
    const store = new SessionStore(dataDir);
    const original = await store.create('linked-checkout');
    const file = join(dataDir, 'sessions', `${original.id}.json`);
    const legacy = { ...original, projectRoot: sandbox } as Record<string, unknown>;
    delete legacy.workspaceId;
    await writeFile(file, JSON.stringify(legacy));
    assert.equal((await store.get(original.id))?.workspaceId, workspaceId(sandbox));
    assert.equal((await store.list(workspaceId(sandbox))).some(s => s.id === original.id), true);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).workspaceId, undefined, 'reading does not rewrite history');
    await writeFile(file, JSON.stringify({ ...legacy, workspaceId: 'linked-checkout' }));
    assert.equal((await store.get(original.id))?.workspaceId, 'linked-checkout');
  });

  test('missing workspaceId without a root project does not guess a directory', async () => {
    const store = new SessionStore(dataDir);
    const original = await store.create('original');
    const legacy = { ...original } as Record<string, unknown>;
    delete legacy.workspaceId;
    const file = join(dataDir, 'sessions', `${original.id}.json`);
    await writeFile(file, JSON.stringify(legacy));
    await assert.rejects(store.get(original.id), /无法读取会话/);
    await writeFile(file, JSON.stringify(original));
  });
  test('persists compaction separately from original history', async () => {
    const store = new SessionStore(dataDir);
    const record = await store.create('test');
    record.messages = [{ role: 'user', content: 'original' }];
    record.compaction = { summary: 'summary', firstKept: 1, tokensBefore: 50000 };
    await store.save(record);
    const restored = await new SessionStore(dataDir).get(record.id);
    assert.deepEqual(restored?.compaction, record.compaction);
    assert.equal(restored?.messages[0]?.content, 'original');
  });
  test('readers always see complete JSON while a session is replaced', async () => {
    const store = new SessionStore(dataDir);
    const record = await store.create(workspaceId(sandbox), 'atomic replacement');
    try {
      for (let version = 0; version < 12; version++) {
        const text = `${version}:` + 'x'.repeat(256_000);
        record.messages = [{ role: 'user', content: text }];
        await Promise.all([
          store.save(record),
          (async () => {
            for (let read = 0; read < 8; read++) {
              const snapshot = await store.get(record.id);
              assert.ok(snapshot, 'an existing session must not disappear during save');
              assert.ok(snapshot.messages.length <= 1);
              if (snapshot.messages.length) {
                assert.ok(snapshot.messages[0]!.content.endsWith('x'.repeat(256_000)));
              }
            }
          })(),
        ]);
        assert.equal((await store.get(record.id))?.messages[0]?.content, text);
      }
    } finally {
      await store.delete(record.id);
    }
  });

  test('creates, lists, renames and deletes sessions', async () => {
    const store = new SessionStore(dataDir);
    const workspace = workspaceId(sandbox);

    const created = await store.create(workspace, '新对话', 'test-model');
    assert.equal(created.title, '新对话');
    assert.equal(created.model, 'test-model');
    assert.equal(created.messageCount, 0);

    const listed = await store.list(workspace);
    assert.deepEqual(
      listed.map((session) => session.id),
      [created.id],
    );

    created.messages.push({ role: 'user', content: 'hello' });
    await store.save(created);
    const loaded = await store.get(created.id);
    assert.equal(loaded?.messageCount, 1);
    assert.equal(loaded?.messages[0]?.role, 'user');

    await store.rename(created.id, '改过的标题');
    assert.equal((await store.get(created.id))?.title, '改过的标题');

    const updated = await store.update(created.id, { model: 'other-model' });
    assert.equal(updated?.model, 'other-model');
    assert.equal((await store.get(created.id))?.model, 'other-model');
    assert.equal(toMeta(updated!).model, 'other-model');

    assert.equal(await store.delete(created.id), true);
    assert.equal(await store.get(created.id), undefined);
    assert.deepEqual(await store.list(workspace), []);
  });

  test('keeps sessions of other workspaces out of the list', async () => {
    const store = new SessionStore(dataDir);
    const a = await store.create('aaaaaaaaaaaa');
    await store.create('bbbbbbbbbbbb');

    assert.deepEqual(
      (await store.list('aaaaaaaaaaaa')).map((session) => session.id),
      [a.id],
    );
  });

  test('rejects path-like session ids', async () => {
    const store = new SessionStore(dataDir);
    assert.equal(await store.get('../../etc/passwd'), undefined);
    assert.equal(await store.delete('../x'), false);
  });

  test('persists across instances', async () => {
    const store = new SessionStore(dataDir);
    const record = await store.create('cccccccccccc', '持久化');
    record.messages.push({ role: 'user', content: 'kept' });
    await store.save(record);

    const reopened = new SessionStore(dataDir);
    const loaded = await reopened.get(record.id);
    assert.equal(loaded?.title, '持久化');
    assert.equal(loaded?.messages.length, 1);
    assert.deepEqual(toMeta(loaded!).messageCount, 1);
  });

  test('round-trips run stats and drops malformed entries', async () => {
    const store = new SessionStore(dataDir);
    const record = await store.create('dddddddddddd', '统计');
    record.messages.push(
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'a', toolCalls: [] },
    );
    record.runs = [
      {
        messageIndex: 1,
        model: 'test-model',
        steps: 2,
        // Cached tokens are a subset of the prompt tokens, as providers report them.
        usage: { inputTokens: 103, outputTokens: 73, totalTokens: 176, cacheReadTokens: 98 },
        durationMs: 4200,
        finishReason: 'stop',
        aborted: false,
        at: '2026-01-01T00:00:00.000Z',
      },
    ];
    await store.save(record);

    const loaded = await new SessionStore(dataDir).get(record.id);
    // `aborted: false` is normalized away, so a reader cannot mistake it for a real flag.
    assert.deepEqual(loaded?.runs, [
      {
        messageIndex: 1,
        model: 'test-model',
        steps: 2,
        usage: { inputTokens: 103, outputTokens: 73, totalTokens: 176, cacheReadTokens: 98 },
        durationMs: 4200,
        finishReason: 'stop',
        at: '2026-01-01T00:00:00.000Z',
      },
    ]);

    // Old session files (no `runs`) and junk entries must not break the page.
    const broken = await store.create('eeeeeeeeeeee', '旧会话');
    broken.runs = [
      { messageIndex: 0 },
      {
        messageIndex: 3,
        steps: 1,
        usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
        durationMs: 10,
        finishReason: 'stop',
        at: '2026-01-02T00:00:00.000Z',
      },
    ] as unknown as RunStats[];
    await store.save(broken);
    const sanitized = await store.get(broken.id);
    assert.equal(sanitized?.runs?.length, 1);
    assert.equal(sanitized?.runs?.[0]?.messageIndex, 3);
    assert.equal(sanitized?.runs?.[0]?.usage.cacheReadTokens, undefined);
  });
});

describe('deriveTitle', () => {
  test('uses the visible task instead of expanded skill instructions', () => {
    const title = (displayContent: string) => deriveTitle([{ role: 'user', content: '<skill>private</skill>', displayContent }]);
    assert.equal(title('/skill:sample check\nlogs'), 'check logs');
    assert.equal(title('/skill sample 查询日志'), '查询日志');
    assert.equal(title('/skill:sample'), '/skill:sample');
  });
  test('uses the first user message and truncates long ones', () => {
    assert.equal(deriveTitle([]), '新对话');
    assert.equal(deriveTitle([{ role: 'assistant', content: 'x', toolCalls: [] }]), '新对话');
    assert.equal(deriveTitle([{ role: 'user', content: '  你好   世界  ' }]), '你好 世界');
    const long = deriveTitle([{ role: 'user', content: 'a'.repeat(80) }]);
    assert.equal(long.length, 41);
    assert.match(long, /…$/);
  });
});
