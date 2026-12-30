import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { execFile } from 'node:child_process';
import { writeFile, rename } from 'node:fs/promises';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { MockProvider, textTurn, toolCallTurn } from '@long/ai';
import type { ChatRequest } from '@long/ai';
import { createChatServer, parseWorkspaceList, resolveToolSelection } from '../packages/host/src/chat-server.ts';

function echoProvider(): MockProvider {
  const turn = (request: ChatRequest) => {
    const lastUser = [...request.messages].reverse().find((message) => message.role === 'user');
    const text = lastUser?.role === 'user' ? lastUser.content : '';
    return textTurn(`echo: ${text}`, { usage: { inputTokens: 5, outputTokens: 2 } });
  };
  return new MockProvider([turn], { whenExhausted: 'repeat-last' });
}

interface RunningServer {
  baseUrl: string;
  dataDir: string;
  provider: MockProvider;
  server: Server;
  close: () => Promise<void>;
}

const temporaryDirs: string[] = [];

function rawGet(url: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { headers }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    });
    request.on('error', reject);
    request.end();
  });
}

async function startServer(overrides: { maxSteps?: number; models?: string[]; restrictedMode?: boolean; system?: string; provider?: MockProvider } = {}, existingDir?: string): Promise<RunningServer> {
  const dataDir = existingDir ?? mkdtempSync(join(tmpdir(), 'harness-chat-'));
  if (!existingDir) temporaryDirs.push(dataDir);
  const provider = overrides.provider ?? echoProvider();
  const server = createChatServer({
    provider,
    model: 'test-model',
    mode: 'demo',
    dataDir,
    ...overrides,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    dataDir,
    provider,
    server,
    close: () => server.shutdown(),
  };
}

afterEach(() => {
  for (const directory of temporaryDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('plain desktop workspace startup and first listing need no child processes', async () => {
  const events = channel('child_process');
  let starts = 0;
  const count = () => { starts++; };
  events.subscribe(count);
  try {
    const app = await startServer({ restrictedMode: false });
    try {
      const response = await api(app.baseUrl, 'GET', '/api/workspaces');
      assert.ok(response.ok);
      assert.ok((await response.json()).workspaces.length);
      assert.equal(starts, 0);
    } finally { await app.close(); }
  } finally { events.unsubscribe(count); }
});

test('workspace display reuses Git queries until expiry, removal or registration', async t => {
  const app = await startServer({ restrictedMode: false });
  const repo = mkdtempSync(join(tmpdir(), 'sidebar-git-'));
  temporaryDirs.push(repo, repo + '-away');
  const events = channel('child_process');
  let starts = 0;
  const count = () => { starts++; };
  const list = async () => (await api(app.baseUrl, 'GET', '/api/workspaces')).json();
  const register = async () => assert.ok((await api(app.baseUrl, 'POST', '/api/workspaces', { path: repo })).ok);
  try {
    await promisify(execFile)('git', ['init', '-b', 'sidebar', repo]);
    await register();
    const plain = mkdtempSync(join(tmpdir(),'sidebar-plain-'));
    temporaryDirs.push(plain);
    assert.ok((await api(app.baseUrl,'POST','/api/workspaces',{path:plain})).ok);
    const now = Date.now();
    const clock = t.mock.method(Date, 'now', () => now);
    events.subscribe(count);
    const cold = await list();
    assert.ok(starts > 0);
    starts = 0;
    assert.deepEqual(await list(), cold);
    assert.equal(starts, 0);
    clock.mock.mockImplementation(() => now + 15001);
    // Expired entries return immediately. Git starts after the async directory check.
    let signal!: () => void;
    const started = new Promise<void>(resolve => { signal = resolve; });
    events.subscribe(signal);
    try {
      await list();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([started, new Promise<void>(resolve => { timer = setTimeout(resolve, 3000); })]);
        assert.ok(starts > 0);
      } finally { clearTimeout(timer); }
    } finally { events.unsubscribe(signal); }
    await register();
    starts = 0;
    await list();
    assert.ok(starts > 0);
    await rename(repo, repo + '-away');
    const missing = await list();
    assert.ok(missing.workspaces.some((w: { unavailable?: boolean }) => w.unavailable));
  } finally {
    events.unsubscribe(count);
    await app.close();
  }
});

async function api(baseUrl: string, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test('chat keeps partial model text in history and records the run as failed', async () => {
  const app = await startServer();
  try {
    app.provider.stream = async function* () {
      yield { type: 'text-delta', text: 'partial evidence' };
      throw new Error('upstream stream lost');
    };
    const { workspaces } = await (await api(app.baseUrl, 'GET', '/api/workspaces')).json();
    const { session } = await (await api(app.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces[0].id })).json();
    const response = await api(app.baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: 'go' });
    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /partial evidence/);
    assert.match(stream, /upstream stream lost/);
    const detail = await (await api(app.baseUrl, 'GET', `/api/sessions/${session.id}`)).json();
    assert.deepEqual(detail.messages.findLast((message: { role: string }) => message.role === 'assistant'), { role: 'assistant', content: 'partial evidence', toolCalls: [] });
    assert.equal(detail.runs.at(-1).finishReason, 'error');
    assert.equal(detail.runs.at(-1).aborted, undefined);
  } finally { await app.close(); }
});

test('streamed manual compaction handles legacy messages, retries, recovery and terminal errors', async () => {
  const {requestCompact} = await import('@long/shared/compact-request');
  const {SessionStore} = await import('../packages/host/src/chat-store.ts');
  const app = await startServer();
  try {
    const store = new SessionStore(app.dataDir);
    const {workspaces} = await (await api(app.baseUrl,'GET','/api/workspaces')).json();
    const session = await store.create(workspaces[0].id);
    session.messages = JSON.parse(JSON.stringify([{role:'user',content:'first '.repeat(300)},
      {role:'assistant',content:'legacy'}, {role:'user',content:'second '.repeat(300)}]));
    await store.save(session);
    const path = `/api/sessions/${session.id}`;
    const updates:string[]=[];
    const compact = () => requestCompact(`${app.baseUrl}${path}/compact`,'',new AbortController().signal,
      (progress:string)=>updates.push(progress),'en');
    let calls=0;
    app.provider.stream=async function* () { yield* textTurn(++calls===1?'oversized '.repeat(500):`summary ${calls}`); };
    assert.equal((await compact()).retries,1);
    assert.match(updates.join('|'),/Summarizing history.*retry 1\/2/);
    const next=(await store.get(session.id))!;
    assert.deepEqual(next.messages,session.messages);
    next.messages.push({role:'user',content:'third'});
    await store.save(next);
    await compact();
    const damaged=(await store.get(session.id))!;
    damaged.compaction!.summary='damaged';
    await store.save(damaged);
    for(const suffix of ['', '?historyPage=0&overview=1']) {
      const data=await (await api(app.baseUrl,'GET',path+suffix)).json();
      assert.equal(data.compactionStats.recovered,true);
      assert.ok(data.contextBudget);
    }
    app.provider.stream=async function* () {throw new Error('failed after progress');};
    await assert.rejects(compact(),/failed after progress/);
    const {ProviderError}=await import('@long/ai');
    let attempts=0;
    app.provider.stream=async function* () {
      attempts++;
      throw new ProviderError('temporary',{retryable:true,retryAfterMs:5000});
    };
    const controller=new AbortController();
    const progress:string[]=[];
    await assert.rejects(requestCompact(`${app.baseUrl}${path}/compact`,'',controller.signal,(message:string)=>{
      progress.push(message);
      if (message.includes('retry')) controller.abort();
    },'en'),{name:'AbortError'});
    assert.match(progress.join('|'),/Summarizing history.*retry 1\/2 in 5s/);
    for(let i=0;i<100;i++) {
      if (!(await (await api(app.baseUrl,'GET',path)).json()).startConflict) break;
      assert.ok(i<99,'cancelled stream did not release session');
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.equal(attempts,1);
    assert.equal((await store.get(session.id))!.compaction!.summary,'damaged');
  } finally {await app.close();}
});

test('manual compaction is exclusive, commits only a summary and rejects stale snapshots', async () => {
  const app = await startServer();
  const { SessionStore } = await import('../packages/host/src/chat-store.ts');
  const store = new SessionStore(app.dataDir);
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(ok => { resolve = ok; });
    return { promise, resolve };
  }
  const started = deferred();
  const gate = deferred();
  try {
    const { workspaces } = await (await api(app.baseUrl, 'GET', '/api/workspaces')).json();
    const session = await store.create(workspaces[0].id);
    const path = `/api/sessions/${session.id}`;
    const compact = () => api(app.baseUrl, 'POST', `${path}/compact`, { instructions: 'retain decisions' });
    assert.equal((await compact()).status, 422);
    session.messages = [{ role: 'user', content: 'old'.repeat(500) }, { role: 'assistant', content: 'done', toolCalls: [] }, { role: 'user', content: 'latest' }];
    await store.save(session);
    app.provider.stream = async function* (req) {
      assert.match(req.messages[1]!.content, /retain decisions/);
      assert.doesNotMatch(req.messages[1]!.content, /latest/);
      started.resolve(); await gate.promise; yield* textTurn('decision');
    };
    const pending = compact();
    await Promise.race([started.promise, pending.then(async r => assert.fail(await r.text()))]);
    assert.equal((await compact()).status, 409);
    assert.equal((await api(app.baseUrl, 'DELETE', path)).status, 409);
    assert.equal((await api(app.baseUrl, 'PATCH', path, { archived: true })).status, 409);
    assert.equal((await api(app.baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: 'race' })).status, 409);
    session.title = 'changed outside server';
    await store.save(session, false);
    gate.resolve();
    assert.equal((await pending).status, 422);
    assert.equal((await store.get(session.id))?.compaction, undefined);
    const original = app.provider.stream;
    const cancelled = deferred();
    const running = deferred();
    app.provider.stream = async function* (req) {
      req.signal!.addEventListener('abort', cancelled.resolve, { once: true });
      running.resolve(); await cancelled.promise; yield* textTurn('cancelled');
    };
    const controller = new AbortController();
    const cancelling = fetch(`${app.baseUrl}${path}/compact`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: controller.signal });
    await running.promise;
    controller.abort();
    await assert.rejects(cancelling, {name: 'AbortError'});
    await cancelled.promise;
    assert.equal((await store.get(session.id))?.compaction, undefined);
    app.provider.stream = original;
    const result = await compact();
    const data = await result.json();
    assert.equal(result.status, 200, JSON.stringify(data));
    assert.ok(data.tokensBefore > data.tokensAfter);
    const saved = await store.get(session.id);
    assert.equal(saved?.compaction?.reason, 'manual');
    assert.equal(saved?.compaction?.firstKept, 2);
    const full = await (await api(app.baseUrl, 'GET', path)).json();
    const overview = await (await api(app.baseUrl, 'GET', `${path}?historyPage=0&overview=1`)).json();
    assert.deepEqual(overview.compactionStats, full.compactionStats);
    assert.equal(full.compactionStats.recent.length, 1);
    assert.equal(full.compactionStats.recent[0].reason, 'manual');
    assert.equal(full.compactionStats.recent[0].tokensAfter, data.tokensAfter);
    assert.doesNotMatch(JSON.stringify(full.compactionStats), /decision|summary|details/);
    assert.deepEqual(saved?.messages, session.messages);
    assert.deepEqual(saved?.runs, []);
  } finally { gate.resolve(); await app.close(); }
});

test('ordinary retired historical owner can send without checkout recovery',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'path-chat-'));temporaryDirs.push(dir);
 const cwd=mkdtempSync(join(tmpdir(),'path-chat-cwd-'));temporaryDirs.push(cwd);
 await writeFile(join(dir,'workspaces.json'),JSON.stringify({schemaVersion:1,workspaces:[{path:cwd,retiredId:'historical-owner'}]}));
 const {SessionStore}=await import('../packages/host/src/chat-store.ts');const historical=await new SessionStore(dir).create('historical-owner');
 const server=await startServer({},dir);try{
  const response=await api(server.baseUrl,'POST','/api/chat',{sessionId:historical.id,message:'continue'});assert.equal(response.status,200);await response.text();
  assert.equal(JSON.parse(readFileSync(join(dir,'workspaces.json'),'utf8')).schemaVersion,2);
 }finally{await server.close();}
});

test('simultaneous starts through different historical workspace IDs may share an execution directory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'alias-lock-')); temporaryDirs.push(dir);
  const cwd = realpathSync.native(dir);
  await writeFile(join(dir, 'workspaces.json'), JSON.stringify([{path:cwd,retiredId:'first'}, {path:cwd,ownerId:'second'}]));
  const {SessionStore} = await import('../packages/host/src/chat-store.ts');
  const store = new SessionStore(dir);
  const sessions = [await store.create('first'), await store.create('second')];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const server = await startServer({}, dir);
  server.provider.stream = async function* () { await gate; yield* textTurn('done'); };
  try {
    const responses = await Promise.all(sessions.map(s => api(server.baseUrl, 'POST', '/api/chat', {sessionId:s.id,message:'hold'})));
    assert.deepEqual(responses.map(r => r.status), [200, 200]);
    release(); await Promise.all(responses.map(r => r.text()));
  } finally { release(); await server.close(); }
});

test('explicit session cwd controls prompt and execution context instead of owner root', async () => {
 const dir=mkdtempSync(join(tmpdir(),'session-execution-'));temporaryDirs.push(dir);
 const root=realpathSync.native(dir);
 const cwd=mkdtempSync(join(root,'checkout-'));
 await writeFile(join(cwd,'AGENTS.md'),'EXPLICIT_CWD_CONTEXT');
 await writeFile(join(cwd,'only-in-checkout.txt'),'CHECKOUT_TOOL_CONTENT');
 await writeFile(join(dir,'workspaces.json'),JSON.stringify([{path:root,ownerId:'root-owner'},{path:cwd,ownerId:'checkout-owner',projectRoot:root}]));
 const provider=new MockProvider([toolCallTurn([{id:'read-fixture',name:'read',arguments:{path:'only-in-checkout.txt'}}]),textTurn('done')]);
 const server=await startServer({provider},dir);
 try{
  const created=await api(server.baseUrl,'POST','/api/sessions',{workspaceId:'checkout-owner'});assert.equal(created.status,200);
  const {session}=await created.json();assert.equal(session.workspaceId,'root-owner');assert.equal(session.cwd,cwd);
  const response=await api(server.baseUrl,'POST','/api/chat',{sessionId:session.id,message:'check directory'});
  assert.equal(response.status,200);await response.text();
  const detail=await (await fetch(server.baseUrl+`/api/sessions/${session.id}`)).json();
  assert.equal(detail.workspace.path,session.cwd);
  const system=server.provider.requests.at(-1)!.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
  assert.match(system,/EXPLICIT_CWD_CONTEXT/);
  assert.match(JSON.stringify(server.provider.requests.at(-1)?.messages),/CHECKOUT_TOOL_CONTENT/);
 }finally{await server.close();}
});

test('registering a retired directory permits new chat without rebinding history, including restart', async () => {
  const dir=mkdtempSync(join(tmpdir(),'new-history-'));temporaryDirs.push(dir);
  const repo=join(dir,'repo');await promisify(execFile)('git',['init',repo]);
  const {workspaceId,SessionStore}=await import('../packages/host/src/chat-store.ts');
  const path=realpathSync.native(repo),oldId=workspaceId(path);
  await writeFile(join(dir,'workspaces.json'),JSON.stringify([{retiredId:oldId,path,projectRoot:path}]));
  const store=new SessionStore(dir),history=await store.create(oldId);
  const original=readFileSync(join(dir,'sessions',`${history.id}.json`),'utf8');
  let server=await startServer({},dir);
  try {
    const registered=await api(server.baseUrl,'POST','/api/workspaces',{path});assert.equal(registered.status,200);
    const {workspace}=await registered.json();assert.equal(workspace.id,oldId);
    const created=await api(server.baseUrl,'POST','/api/sessions',{workspaceId:workspace.id});assert.equal(created.status,200);
    const {session}=await created.json();
    const send=await api(server.baseUrl,'POST','/api/chat',{sessionId:session.id,message:'new work'});assert.equal(send.status,200);await send.text();
    await server.close();server=await startServer({},dir);
    const snapshot=await (await fetch(`${server.baseUrl}/api/sessions/${history.id}`)).json();assert.equal(snapshot.workspaceUnavailable,false);assert.equal(snapshot.session.workspaceId,oldId);
    const fresh=await (await fetch(`${server.baseUrl}/api/sessions/${session.id}`)).json();assert.equal(fresh.workspaceUnavailable,false);
    assert.equal(readFileSync(join(dir,'sessions',`${history.id}.json`),'utf8'),original);
  } finally {await server.close();}
});

test('unregistered history is visible without inventing a directory and cannot execute', async () => {
  const server = await startServer();
  try {
    const {SessionStore} = await import('../packages/host/src/chat-store.ts');
    const record = await new SessionStore(server.dataDir).create('orphan-owner');
    const {workspaces} = await (await fetch(server.baseUrl+'/api/workspaces')).json();
    const orphan = workspaces.find((w:{id:string})=>w.id==='orphan-owner');
    assert.ok(orphan); assert.equal(orphan.unavailableReason,'unregistered');assert.equal(orphan.path,'');
    const {sessions} = await (await fetch(server.baseUrl+'/api/sessions?scope=registered')).json();
    assert.ok(sessions.some((s:{id:string})=>s.id===record.id));
    assert.equal((await (await fetch(`${server.baseUrl}/api/sessions/${record.id}`)).json()).workspaceUnavailable,true);
    assert.notEqual((await api(server.baseUrl,'POST','/api/chat',{sessionId:record.id,message:'do not execute'})).status,200);
  } finally { await server.close(); }
});

test('workspace list explains when a registered directory is missing', async () => {
  const server = await startServer();
  const directory = mkdtempSync(join(tmpdir(), 'missing-checkout-'));
  try {
    const result = await api(server.baseUrl, 'POST', '/api/workspaces', { path: directory });
    const { workspace } = await result.json();
    rmSync(directory, { recursive: true });
    const { workspaces } = await (await fetch(server.baseUrl + '/api/workspaces')).json();
    assert.equal(workspaces.find((w: {id: string}) => w.id === workspace.id).unavailableReason, 'missing-directory');
  } finally {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('worktree API selects a real checkout, preserves session ownership and retains removed history', async () => {
  const server = await startServer();
  try {
    const {workspaces} = await (await fetch(server.baseUrl+'/api/workspaces')).json();
    const root = workspaces[0];
    const git = (...args:string[]) => promisify(execFile)('git',['-C',root.path,...args]);
    await git('init','-q'); await git('-c','user.name=test','-c','user.email=test@example.org','commit','--allow-empty','-qm','base');
    // The default directory was registered before git init. Explicitly register the new checkout.
    const registeredRoot = await (await api(server.baseUrl,'POST','/api/workspaces',{path:root.path})).json();
    assert.equal(registeredRoot.workspace.id,root.id);
    const endpoint = server.baseUrl+'/api/worktrees?workspaceId='+root.id;
    const outside = join(server.dataDir,'legacy-checkout');
    await git('worktree','add','-b','legacy',outside);
    const registration = await (await api(server.baseUrl,'POST','/api/workspaces',{path:outside})).json();
    assert.equal(registration.workspace.projectRoot,root.path);
    const {token} = await (await fetch(endpoint)).json();
    const post = (body:unknown) => fetch(endpoint,{method:'POST',headers:{'content-type':'application/json','x-long-settings-token':token},body:JSON.stringify(body)});
    const {workspace} = await (await post({action:'create',branch:'topic'})).json();
    const {session} = await (await api(server.baseUrl,'POST','/api/sessions',{workspaceId:workspace.id})).json();
    assert.equal(session.workspaceId,root.id);
    assert.equal(session.cwd,workspace.path);
    assert.equal((await post({action:'remove',path:root.path})).status,400);
    const candidates = (await (await fetch(endpoint)).json()).trees as {path:string; checkoutId:string}[];
    const idFor = (path:string) => candidates.find(t=>t.path===path)!.checkoutId;
    assert.ok(idFor(workspace.path));
    assert.equal((await post({action:'remove',path:workspace.path})).status,409);
    const { SessionStore } = await import('../packages/host/src/chat-store.ts');
    const store = new SessionStore(server.dataDir);
    const saved = (await store.get(session.id))!;
    saved.messages = [{role:'user',content:'old '.repeat(500)}, {role:'user',content:'latest'}];
    await store.save(saved);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { started = resolve; });
    const original = server.provider.stream;
    server.provider.stream = async function* () { started(); await gate; yield* textTurn('summary'); };
    const compact = api(server.baseUrl,'POST',`/api/sessions/${session.id}/compact`,{});
    try {
      await Promise.race([ready, compact.then(response => assert.fail(`Compaction ended before provider started: ${response.status}`))]);
      for (const force of [false, true]) {
        const blocked = await post({action:'remove',path:workspace.path,checkoutId:idFor(workspace.path),force});
        assert.equal(blocked.status,400);
        assert.match((await blocked.json()).error,/有运行或待恢复任务/);
      }
      assert.equal((await (await fetch(server.baseUrl+'/api/sessions/'+session.id)).json()).workspaceUnavailable,false);
    } finally {
      release();
      const result = await compact;
      server.provider.stream = original;
      assert.equal(result.status,200,await result.text());
    }
    // Failure and cancellation must also release ownership, not just successful completion.
    for (const cancel of [false, true]) {
      const disposable = (await (await post({action:'create',branch:cancel?'compact-cancel':'compact-fail'})).json()).workspace;
      const entry = (await (await fetch(endpoint)).json()).trees.find((tree:{path:string})=>tree.path===disposable.path);
      const transient = (await (await api(server.baseUrl,'POST','/api/sessions',{workspaceId:disposable.id})).json()).session;
      const record = (await store.get(transient.id))!;
      record.messages = saved.messages;
      await store.save(record);
      let began!:()=>void;
      const running = new Promise<void>(resolve=>{began=resolve;});
      server.provider.stream = async function* (request) {
        began();
        if (cancel) await new Promise<void>(resolve=>{
          if (request.signal!.aborted) resolve();
          else request.signal!.addEventListener('abort',()=>resolve(),{once:true});
        });
        throw new Error('summary failed');
      };
      const controller = new AbortController();
      const operation = fetch(`${server.baseUrl}/api/sessions/${transient.id}/compact`,{method:'POST',headers:{'content-type':'application/json'},body:'{}',signal:controller.signal});
      await running;
      if (cancel) {
        controller.abort();
        await assert.rejects(operation,{name:'AbortError'});
      } else assert.equal((await operation).status,422);
      server.provider.stream = original;
      // Disconnection cleanup is asynchronous; wait for the session guard to clear.
      for (let attempt=0; attempt<100; attempt++) {
        const detail = await (await fetch(`${server.baseUrl}/api/sessions/${transient.id}`)).json();
        if (!detail.startConflict) break;
        assert.ok(attempt<99,'compaction ownership was not released');
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.equal((await post({action:'remove',path:disposable.path,checkoutId:entry.checkoutId})).status,200);
    }
    // Completion releases the path guard; ordinary removal works again.
    assert.equal((await post({action:'remove',path:workspace.path,checkoutId:idFor(workspace.path)})).status,200);
    assert.equal((await fetch(server.baseUrl+'/api/sessions/'+session.id)).status,200);
    assert.equal((await api(server.baseUrl,'POST','/api/chat',{sessionId:session.id,message:'test'})).status,409);
    const history = await (await fetch(server.baseUrl+'/api/sessions?scope=registered')).json();
    assert.ok(history.sessions.some((s:{id:string})=>s.id===session.id));
    const replacement = await (await post({action:'create',branch:'topic'})).json();
    assert.equal(replacement.workspace.path, workspace.path);
    assert.equal(replacement.workspace.id, workspace.id);
    const resumed=await api(server.baseUrl,'POST','/api/chat',{sessionId:session.id,message:'same saved path'});assert.equal(resumed.status,200);await resumed.text();
    for (const force of [false,true]) {
      assert.equal((await post({action:'remove',path:replacement.workspace.path,checkoutId:idFor(workspace.path),force})).status,409);
    }
    assert.equal((await post({action:'select',path:replacement.workspace.path,checkoutId:idFor(workspace.path)})).status,409);
    assert.equal((await post({action:'remove',path:outside,checkoutId:idFor(outside)})).status,200);
    const moved = replacement.workspace.path + '-moved';
    const created = await (await api(server.baseUrl,'POST','/api/sessions',{workspaceId:replacement.workspace.id})).json();
    await rename(replacement.workspace.path, moved);
    try {
      assert.equal((await api(server.baseUrl,'POST','/api/sessions',{workspaceId:replacement.workspace.id})).status,409);
      const detail = await (await fetch(server.baseUrl+'/api/sessions/'+created.session.id)).json();
      assert.equal(detail.workspaceUnavailable, true);
      assert.equal((await api(server.baseUrl,'POST','/api/chat',{sessionId:created.session.id,message:'no directory'})).status,409);
    } finally { await rename(moved, replacement.workspace.path); }
    const {PathWorkspaceRegistry} = await import('../packages/host/src/path-workspace-registry.ts');
    const reloaded = new PathWorkspaceRegistry(server.dataDir);
    await reloaded.load([]);
    assert.equal(reloaded.get(workspace.id)?.path, workspace.path);
    assert.equal(reloaded.get(replacement.workspace.id)?.path, workspace.path);
    assert.equal(reloaded.list().find(w=>w.path===outside)?.projectRoot,root.path);
    await server.close();
    const restarted = await startServer({},server.dataDir);
    try {
      assert.equal((await fetch(restarted.baseUrl+'/api/sessions/'+session.id)).status,200);
      const old=await api(restarted.baseUrl,'POST','/api/chat',{sessionId:session.id,message:'old'});assert.equal(old.status,200);await old.text();
      const fresh = await (await api(restarted.baseUrl,'POST','/api/sessions',{workspaceId:replacement.workspace.id})).json();
      const response = await api(restarted.baseUrl,'POST','/api/chat',{sessionId:fresh.session.id,message:'fresh'});
      assert.equal(response.status,200); assert.match(await response.text(),/echo: fresh/);
      await git('-C', replacement.workspace.path, 'switch', '-c', 'normal-switch');
      const detail = () => fetch(restarted.baseUrl+'/api/sessions/'+fresh.session.id).then(r=>r.json());
      assert.equal((await detail()).workspaceUnavailable, false);
      await git('worktree','remove',replacement.workspace.path);
      await git('worktree','add',replacement.workspace.path,'topic');
      assert.equal((await detail()).workspaceUnavailable,false);
      const recreated=await api(restarted.baseUrl,'POST','/api/chat',{sessionId:fresh.session.id,message:'same saved path'});assert.equal(recreated.status,200);await recreated.text();
      const stale = replacement.workspace.id;
      const listing = await (await fetch(restarted.baseUrl+'/api/workspaces')).json();
      assert.equal(listing.workspaces.find((w:{id:string})=>w.id===stale)?.unavailable,undefined);
      for (const route of ['/api/worktrees','/api/workspace-files','/api/skills?scope=project']) {
        const query = route.includes('?') ? '&' : '?';
        assert.equal((await fetch(`${restarted.baseUrl}${route}${query}workspaceId=${stale}`)).status,200,route);
      }
      assert.notEqual((await api(restarted.baseUrl,'POST','/api/uploads',{workspaceId:stale,name:'test.txt',data:'eA=='})).status,409);
      assert.equal((await api(restarted.baseUrl,'DELETE','/api/workspaces/'+root.id)).status,400);
      const added = await (await api(restarted.baseUrl,'POST','/api/workspaces',{path:replacement.workspace.path})).json();
      assert.equal(added.workspace.id,replacement.workspace.id);
      assert.equal((await detail()).workspaceUnavailable,false);
      assert.equal((await api(restarted.baseUrl,'POST','/api/sessions',{workspaceId:added.workspace.id})).status,200);
    } finally { await restarted.close(); }
  } finally { await server.close(); }
});

test('model requests include goal-completeness guidance unless the system prompt is overridden', async () => {
  for (const system of [undefined, 'Custom system instructions.']) {
    const server = await startServer(system === undefined ? {} : { system });
    try {
      const { workspaces } = await (await fetch(`${server.baseUrl}/api/workspaces`)).json();
      const { session } = await (await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces[0].id })).json();
      for (const message of ['修改默认行为', '针对本次目标整体 review']) {
        const response = await api(server.baseUrl, 'POST', '/api/chat', { sessionId: session.id, message });
        assert.equal(response.status, 200);
        await response.text();
        const prompts = server.provider.requests.at(-1)!.messages.filter(message => message.role === 'system');
        assert.equal(prompts.length, 1);
        const prompt = prompts[0]!.content;
        assert.match(prompt, /工作区根目录/);
        if (system === undefined) {
          for (const rule of [
            '最小改动是完整解决目标所需的最少修改',
            '缺失信息追问和成功反馈',
            '必要时完整读取',
            '修改后用 diff 和相关搜索检查遗漏',
            '不以最近一条反馈代替整体目标',
            '区分已有回归测试与本次目标的针对性验证',
            '全部累计修改及相关现有逻辑',
          ]) assert.ok(prompt.includes(rule), `Missing guidance: ${rule}`);
        } else {
          assert.ok(prompt.startsWith(system));
          assert.ok(!prompt.includes('最小改动是完整解决目标所需的最少修改'));
        }
      }
    } finally { await server.close(); }
  }
});

test('chat admission allows independent sessions in the same workspace while rejecting duplicate starts', async () => {
  const server = await startServer();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  server.provider.stream = async function* (request) {
    if (request.messages.at(-1)?.content === 'hold') await gate;
    yield* textTurn('done');
  };
  try {
    const post = (path: string, body: unknown) => api(server.baseUrl, 'POST', path, body);
    const { workspaces } = await (await fetch(`${server.baseUrl}/api/workspaces`)).json();
    const { workspace } = await (await post('/api/workspaces', { path: server.dataDir })).json();
    const session = async (workspaceId: string) => (await (await post('/api/sessions', { workspaceId })).json()).session.id;
    const [a, b, c] = await Promise.all([session(workspaces[0].id), session(workspaces[0].id), session(workspace.id)]);
    const chat = (sessionId: string, message: string) => post('/api/chat', { sessionId, message });
    const first = await chat(a, 'hold');
    assert.equal(first.status, 200);
    const status = async (id: string) => (await (await fetch(`${server.baseUrl}/api/sessions/${id}`)).json()).startConflict;
    const conflict = await chat(a, 'duplicate');
    assert.equal(conflict.status, 409);
    assert.deepEqual(await status(a), await conflict.json());
    assert.equal(await status(b), null);
    const peer = await chat(b, 'parallel');
    assert.equal(peer.status, 200);
    await peer.text();
    assert.equal(await status(c), null);
    const other = await chat(c, 'independent');
    assert.equal(other.status, 200);
    await other.text();
    release();
    await first.text();
    const next = await chat(b, 'retry');
    assert.equal(next.status, 200);
    await next.text();
  } finally { release(); await server.close(); }
});

test('session list isolates a corrupt file, but workspace removal requires a complete inventory', async () => {
  const server = await startServer();
  try {
    const { workspace } = await (await api(server.baseUrl, 'POST', '/api/workspaces', { path: server.dataDir })).json();
    const { session } = await (await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: workspace.id })).json();
    const directory = join(server.dataDir, 'sessions');
    const corrupt = join(directory, 'bad-session.json');
    await writeFile(corrupt, '{broken');
    const list = () => api(server.baseUrl, 'GET', `/api/sessions?workspaceId=${workspace.id}`);
    const listing = await (await list()).json();
    assert.deepEqual(listing.sessions.map((s: { id: string }) => s.id), [session.id]);
    assert.deepEqual(listing.unreadable, ['bad-session']);
    assert.equal((await api(server.baseUrl, 'DELETE', `/api/workspaces/${workspace.id}`)).status, 500);
    assert.equal(readFileSync(corrupt, 'utf8'), '{broken');
    await rename(directory, directory + '-backup');
    await writeFile(directory, 'not a directory');
    assert.equal((await list()).status, 500);
  } finally { await server.close(); }
});

test('CLI help follows the selected locale without changing command names', async () => {
  for (const locale of ['zh-CN', 'en']) {
    const { stdout } = await promisify(execFile)(process.execPath, ['apps/cli/src/cli.ts', '--help'], { env: { ...process.env, LONG_LOCALE: locale } });
    assert.match(stdout, locale === 'en' ? /Usage:/ : /用法：/);
    assert.ok(stdout.includes('/resume ID'));
  }
});

test('CLI streams an answer and continues the same session', async () => {
  const server = await startServer();
  try {
    const run = (...args: string[]) => promisify(execFile)(process.execPath, ['apps/cli/src/cli.ts', ...args], {
      env: { ...process.env, LONG_LOCALE: 'en', PORT: new URL(server.baseUrl).port },
    });
    const first = await run('--workspace', server.dataDir, 'hello');
    assert.equal(first.stdout.trim(), 'echo: hello');
    const id = /Session: (\S+)/.exec(first.stderr)?.[1];
    assert.ok(id);
    assert.equal((await run('--session', id, 'again')).stdout.trim(), 'echo: again');
  } finally { await server.close(); }
});

test('interactive CLI accepts multiple prompts, reviews history and switches session model', async () => {
  const server = await startServer({ models: ['test-model', 'second-model'] });
  try {
    const run = promisify(execFile)(process.execPath, ['apps/cli/src/cli.ts', '--workspace', server.dataDir], {
      env: { ...process.env, LONG_LOCALE: 'en', PORT: new URL(server.baseUrl).port },
    });
    run.child.stdin!.end('first\n/model second-model\nsecond\n/history\n/sessions\n/exit\n');
    const { stdout, stderr } = await run;
    assert.equal(stdout.trim(), 'echo: first\necho: second');
    assert.equal(stderr.match(/Session: /g)?.length, 1);
    assert.match(stderr, /  first/);
    assert.match(stderr, /assistant › echo: second/);
    assert.doesNotMatch(stderr, /\x1b/);
    const id = /Session: (\S+)/.exec(stderr)?.[1];
    const snapshot = await (await fetch(`${server.baseUrl}/api/sessions/${id}`)).json();
    assert.equal(snapshot.session.model, 'second-model');
  } finally { await server.close(); }
});

interface StreamEvent {
  detail?: string;
  type: string;
  text?: string;
  result?: {
    text: string;
    steps: number;
    durationMs?: number;
    usage: { inputTokens: number; outputTokens: number; totalTokens: number; cacheReadTokens?: number };
    finishReason: string;
  };
}

function parseEvents(body: string): StreamEvent[] {
  return body
    .split('\n\n')
    .map((block) =>
      block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n'),
    )
    .filter((data) => data !== '')
    .map((data) => JSON.parse(data) as StreamEvent);
}

test('workspace file picker lists files and rejects paths outside the workspace', async () => {
  const server = await startServer();
  try {
    const response = await fetch(`${server.baseUrl}/api/workspaces`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: server.dataDir }),
    });
    const { workspace } = await response.json();
    assert.ok(workspace?.id);
    const endpoint = `${server.baseUrl}/api/workspace-files?workspaceId=${workspace.id}`;
    const listed = await fetch(endpoint);
    assert.equal(listed.status, 200);
    assert.ok(Array.isArray((await listed.json()).entries));
    assert.equal((await fetch(`${endpoint}&path=..`)).status, 400);
    assert.equal((await fetch(`${server.baseUrl}/api/workspace-files?workspaceId=missing`)).status, 404);
  } finally { await server.close(); }
});

test('workspace file preview reads text and images inside the workspace only', async () => {
  const server = await startServer();
  const root = mkdtempSync(join(tmpdir(), 'long-preview-'));
  temporaryDirs.push(root);
  const text = '# Preview\n\nA small document.\n';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64');
  await writeFile(join(root, 'hello.md'), text);
  await writeFile(join(root, 'pixel.png'), png);
  await writeFile(join(root, 'raw.bin'), Buffer.from([0, 1, 2, 3]));
  await writeFile(join(root, 'big.txt'), 'a'.repeat(512 * 1024 + 1));
  try {
    const registered = await fetch(`${server.baseUrl}/api/workspaces`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: root }),
    });
    const { workspace } = await registered.json();
    const endpoint = `${server.baseUrl}/api/workspace-file?workspaceId=${encodeURIComponent(workspace.id)}`;
    const read = await fetch(`${endpoint}&path=hello.md`);
    assert.equal(read.status, 200);
    assert.equal(read.headers.get('cache-control'), 'no-store');
    const document = await read.json();
    assert.equal(document.kind, 'text');
    assert.equal(document.text, text);
    assert.equal(document.size, Buffer.byteLength(text));

    const binary = await (await fetch(`${endpoint}&path=raw.bin`)).json();
    assert.equal(binary.kind, 'binary');
    const large = await (await fetch(`${endpoint}&path=big.txt`)).json();
    assert.equal(large.kind, 'too-large');
    assert.equal(large.limit, 512 * 1024);

    const image = await (await fetch(`${endpoint}&path=pixel.png`)).json();
    assert.equal(image.kind, 'image');
    const raw = await fetch(`${endpoint}&path=pixel.png&raw=1`);
    assert.equal(raw.status, 200);
    assert.equal(raw.headers.get('content-type'), 'image/png');
    assert.match(raw.headers.get('content-security-policy') ?? '', /sandbox/);
    assert.equal(raw.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), png);
    assert.equal((await fetch(`${endpoint}&path=hello.md&raw=1`)).status, 400);

    assert.equal((await fetch(`${endpoint}&path=..`)).status, 400);
    assert.equal((await fetch(endpoint)).status, 400);
    assert.equal((await fetch(`${server.baseUrl}/api/workspace-file?workspaceId=missing&path=hello.md`)).status, 404);

    const crossOrigin = await rawGet(`${endpoint}&path=hello.md`, { origin: 'https://evil.example' });
    assert.equal(crossOrigin.status, 403);
    assert.doesNotMatch(crossOrigin.body, /Preview|SECRET|small document/);
    assert.equal((await rawGet(`${endpoint}&path=hello.md`, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await rawGet(`${endpoint}&path=pixel.png&raw=1`, { origin: 'https://evil.example' })).status, 403);
    const rebound = await rawGet(`${endpoint}&path=hello.md`, { host: 'evil.example:3210', origin: 'http://evil.example:3210' });
    assert.equal(rebound.status, 403);
    const sameOrigin = await rawGet(`${endpoint}&path=hello.md`, { host: new URL(server.baseUrl).host, origin: server.baseUrl });
    assert.equal(sameOrigin.status, 200);
    assert.match(sameOrigin.body, /Preview/);
  } finally { await server.close(); }
});

test('history revision is stable across reads and renames, but changes with history', async () => {
  const server = await startServer();
  try {
    const { workspaces } = await (await fetch(`${server.baseUrl}/api/workspaces`)).json();
    const { session } = await (await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces[0].id })).json();
    const path = `/api/sessions/${session.id}`;
    const first = await (await fetch(server.baseUrl + path)).json();
    assert.match(first.historyRevision, /^[a-f0-9]{64}$/);
    await api(server.baseUrl, 'PATCH', path, { title: 'Renamed' });
    const renamed = await (await fetch(server.baseUrl + path)).json();
    assert.equal(renamed.historyRevision, first.historyRevision);
    const response = await api(server.baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: 'hello' });
    await response.text();
    const changed = await (await fetch(server.baseUrl + path)).json();
    assert.notEqual(changed.historyRevision, first.historyRevision);
    assert.equal((await fetch(`${server.baseUrl}/session-view-cache.js`)).status, 404);
  } finally { await server.close(); }
});

describe('chat server: run limits', () => {
  test('long shell tasks have no default or outer deadline', () => {
    const source = readFileSync(new URL('../packages/host/src/chat-server.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /shellTimeoutMs:/);
    assert.match(source, /toolTimeoutMs: 0/);
  });

  test('non-editable controls hide the caret without removing keyboard focus', () => {
    const css = readFileSync(new URL('../apps/web/src/styles/tokens.css', import.meta.url), 'utf8');
    const sidebar = readFileSync(new URL('../apps/web/src/Sidebar.tsx', import.meta.url), 'utf8');
    assert.match(css, /button, summary, \[role="button"\] \{ caret-color: transparent; user-select: none; \}/);
    assert.match(css, /input, textarea, \[contenteditable\]:not\(\[contenteditable="false"\]\) \{ caret-color: auto; user-select: text; \}/);
    assert.match(sidebar, /session-rename[^"']*cursor-text/);
    assert.match(css, /:focus-visible\s*\{ outline: 2px solid var\(--ring\)/);
  });

  test('save retry rejects cross-site, non-JSON and stale requests; acknowledgement is gone', async () => {
    const server = await startServer();
    try {
      const rejectedHeaders: Record<string, string>[] = [
        { origin: 'https://evil.invalid', 'content-type': 'application/json' },
        { 'content-type': 'text/plain' },
      ];
      for (const headers of rejectedHeaders) {
        const response = await fetch(`${server.baseUrl}/api/runs/retry-save`, {
          method: 'POST', headers, body: JSON.stringify({ sessionId: 's', runId: 'stale' }),
        });
        assert.equal(response.status, 403);
      }
      assert.equal((await api(server.baseUrl, 'POST', '/api/runs/retry-save', { sessionId: 's', runId: 'stale' })).status, 409);
      assert.equal((await api(server.baseUrl, 'POST', '/api/runs/acknowledge', { sessionId: 's', runId: 'stale' })).status, 405);
    } finally { await server.close(); }
  });
  test('new mutation endpoints reject cross-origin requests and stale steering', async () => {
    const server = await startServer();
    try {
      for (const path of ['/api/uploads', '/api/runs/steer', '/api/runs/steer-withdraw', '/api/sessions/missing/generate-title']) {
        const response = await fetch(`${server.baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' });
        assert.equal(response.status, 403);
      }
      assert.equal((await api(server.baseUrl, 'POST', '/api/runs/steer', { sessionId: 'missing', runId: 'stale', content: 'hello' })).status, 409);
      assert.equal((await api(server.baseUrl, 'POST', '/api/runs/steer', { content: '' })).status, 400);
    } finally { await server.close(); }
  });
  test('rejects malformed HARNESS_MAX_STEPS rather than silently disabling limits', async t => {
    const previous = process.env['HARNESS_MAX_STEPS'];
    t.after(() => {
      if (previous === undefined) delete process.env['HARNESS_MAX_STEPS'];
      else process.env['HARNESS_MAX_STEPS'] = previous;
    });
    for (const value of ['', '   ', '1e-400', '0x10', '1.0', '-1', '9007199254740992']) {
      process.env['HARNESS_MAX_STEPS'] = value;
      await assert.rejects(async () => {
        const server = await startServer();
        await server.close();
      }, /HARNESS_MAX_STEPS/, JSON.stringify(value));
    }
  });

  for (const limit of [undefined, '0', '2']) {
    test(`web run respects HARNESS_MAX_STEPS=${limit ?? 'unset'}`, async t => {
      const previous = process.env['HARNESS_MAX_STEPS'];
      t.after(() => {
        if (previous === undefined) delete process.env['HARNESS_MAX_STEPS'];
        else process.env['HARNESS_MAX_STEPS'] = previous;
      });
      if (limit === undefined) delete process.env['HARNESS_MAX_STEPS'];
      else process.env['HARNESS_MAX_STEPS'] = limit;
      const capped = limit === '2';
      const provider = new MockProvider([
        ...Array.from({ length: capped ? 1 : 50 }, (_, i) => toolCallTurn([
          { id: `read${i}`, name: 'read', arguments: { path: 'package.json', limit: 1 } },
        ])),
        textTurn('done'),
      ]);
      const server = await startServer({ provider });
      try {
        const { workspaces } = await (await fetch(`${server.baseUrl}/api/workspaces`)).json();
        const { session } = await (await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces[0].id })).json();
        const response = await api(server.baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: 'go' });
        const result = parseEvents(await response.text()).at(-1)?.result;
        assert.equal(result?.steps, capped ? 2 : 51);
        assert.equal(result?.finishReason, capped ? 'max-steps' : 'stop');
        assert.equal(provider.requests.at(-1)?.tools === undefined, capped);
      } finally { await server.close(); }
    });
  }

  test('accepts unlimited and large explicit step budgets', async () => {
    for (const maxSteps of [0, 201]) {
      const server = await startServer({ maxSteps });
      await server.close();
    }
  });
  test('rejects invalid step budgets before starting', () => {
    for (const maxSteps of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => createChatServer({ maxSteps }), /HARNESS_MAX_STEPS/);
    }
  });
});

describe('chat server: static + info', () => {
  test('serves the page and its modules', async () => {
    const server = await startServer();
    try {
      const retired = await fetch(`${server.baseUrl}/legacy/`);
      assert.equal(retired.status, 404);
      const page = await fetch(`${server.baseUrl}/`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type') ?? '', /text\/html/);
      const html = await page.text();
      assert.match(html, /<title>Long<\/title>/);
      assert.match(html, /src="\/assets\/[^\"]+\.js"/);
      const webIndex = await fetch(`${server.baseUrl}/`);
      assert.equal(webIndex.status, 200);
      assert.match(await webIndex.text(), /<title>Long<\/title>/);

      for (const asset of ['/long-pal.svg', '/long-word.svg', '/long-mark.svg']) {
        const response = await fetch(`${server.baseUrl}${asset}`);
        assert.equal(response.status, 200, asset);
        assert.match(response.headers.get('content-type') ?? '', /image\/svg\+xml/, asset);
        assert.match(await response.text(), /<svg\b/, asset);
      }

      const traversal = await fetch(`${server.baseUrl}/%2e%2e%2fpackage.json`);
      assert.notEqual(traversal.status, 200);
    } finally {
      await server.close();
    }
  });

  test('reports mode, model and the active tool set', async () => {
    const server = await startServer();
    try {
      const response = await fetch(`${server.baseUrl}/api/info`);
      const info = (await response.json()) as Record<string, unknown>;
      assert.equal(info['mode'], 'demo');
      assert.equal(info['model'], 'test-model');
      assert.equal(info['provider'], 'mock');
      assert.equal(typeof info['dataDir'], 'string');
      assert.ok(Array.isArray(info['tools']));
      assert.equal(info['sandbox'], 'open');
      assert.equal(info['shell'], true);
      assert.ok((info['tools'] as string[]).includes('read'));
      assert.deepEqual([...(info['tools'] as string[])].sort(), ['bash', 'edit', 'read', 'write']);
    } finally {
      await server.close();
    }
  });
});

describe('chat server: restricted mode', () => {
  test('keeps execution tools disabled when explicitly requested', async () => {
    const server = await startServer({ restrictedMode: true });
    try {
      const info = await (await fetch(`${server.baseUrl}/api/info`)).json();
      assert.equal(info.sandbox, 'workspace');
      assert.equal(info.shell, false);
      for (const name of ['bash', 'shell', 'run_js', 'http_request']) {
        assert.ok(!info.tools.includes(name));
      }
      assert.ok(info.tools.includes('read'));
    } finally {
      await server.close();
    }
  });
});

describe('chat server: workspaces', () => {
  test('browses folders and rejects missing directories', async () => {
    const server = await startServer();
    try {
      const response = await fetch(`${server.baseUrl}/api/directories?path=${encodeURIComponent(process.cwd())}`);
      assert.equal(response.status, 200);
      const data = await response.json() as { path: string; parent: string; directories: Array<{ name: string; path: string }>; roots: string[] };
      assert.ok(data.path);
      assert.ok(data.parent);
      assert.ok(data.roots.length > 0);
      assert.ok(data.directories.some((entry) => entry.name === 'examples'));
      assert.ok(!data.directories.some((entry) => entry.name === 'package.json'));
      const missing = await fetch(`${server.baseUrl}/api/directories?path=${encodeURIComponent(join(process.cwd(), 'missing-directory-for-test'))}`);
      assert.equal(missing.status, 400);
    } finally {
      await server.close();
    }
  });
  test('lists the default workspace and accepts new directories', async () => {
    const server = await startServer();
    try {
      const listed = (await (await fetch(`${server.baseUrl}/api/workspaces`)).json()) as {
        workspaces: Array<{ id: string; path: string }>;
      };
      assert.equal(listed.workspaces.length, 1);
      assert.equal(listed.workspaces[0]?.path, realpathSync.native(join(server.dataDir, 'workspace')));
      assert.notEqual(listed.workspaces[0]?.path, process.cwd());

      const directory = mkdtempSync(join(tmpdir(), 'harness-ws-'));
      temporaryDirs.push(directory);
      const added = await api(server.baseUrl, 'POST', '/api/workspaces', { path: directory });
      assert.equal(added.status, 200);
      const { workspace } = (await added.json()) as { workspace: { id: string; path: string } };
      assert.equal(workspace.path, realpathSync.native(directory));

      const again = (await (await fetch(`${server.baseUrl}/api/workspaces`)).json()) as {
        workspaces: Array<{ id: string }>;
      };
      assert.equal(again.workspaces.length, 2);

      const duplicate = await api(server.baseUrl, 'POST', '/api/workspaces', { path: directory });
      const duplicated = (await duplicate.json()) as { workspace: { id: string } };
      assert.equal(duplicated.workspace.id, workspace.id);

      const missing = await api(server.baseUrl, 'POST', '/api/workspaces', { path: join(directory, 'nope') });
      assert.equal(missing.status, 400);
    } finally {
      await server.close();
    }
  });
});

describe('chat server: sessions', () => {
  test('creates, lists, renames and deletes sessions', async () => {
    const server = await startServer();
    try {
      const workspaces = (await (await fetch(`${server.baseUrl}/api/workspaces`)).json()) as {
        workspaces: Array<{ id: string }>;
      };
      const workspaceId = workspaces.workspaces[0]?.id ?? '';

      const created = await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId });
      assert.equal(created.status, 200);
      const { session } = (await created.json()) as { session: { id: string; title: string } };
      assert.equal(session.title, '新对话');

      const listed = (await (
        await fetch(`${server.baseUrl}/api/sessions?workspaceId=${encodeURIComponent(workspaceId)}`)
      ).json()) as { sessions: Array<{ id: string }> };
      assert.deepEqual(
        listed.sessions.map((entry) => entry.id),
        [session.id],
      );

      const renamed = await api(server.baseUrl, 'PATCH', `/api/sessions/${session.id}`, { title: '重命名' });
      assert.equal(((await renamed.json()) as { session: { title: string } }).session.title, '重命名');

      const deleted = await api(server.baseUrl, 'DELETE', `/api/sessions/${session.id}`);
      assert.equal(deleted.status, 200);
      assert.equal((await fetch(`${server.baseUrl}/api/sessions/${session.id}`)).status, 404);

      const missingWorkspace = await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: 'nope' });
      assert.equal(missingWorkspace.status, 404);
    } finally {
      await server.close();
    }
  });
});

describe('chat server: chat', () => {
  test('terminal save errors carry detail for both stream clients', async () => {
    const server = await startServer();
    try {
      const { workspaces } = await (await fetch(`${server.baseUrl}/api/workspaces`)).json();
      const { session } = await (await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces[0].id })).json();
      server.provider.stream = async function* () {
        const sessions = join(server.dataDir, 'sessions');
        await rename(sessions, sessions + '-original');
        await writeFile(sessions, 'not a directory');
        yield { type: 'finish', reason: 'stop' };
      };
      const response = await api(server.baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: 'go' });
      const error = parseEvents(await response.text()).at(-1);
      assert.equal(error?.type, 'error');
      assert.match(String(error?.detail), /未可靠保存/);
    } finally { await server.close(); }
  });

  test('streams a run, persists messages and derives the title', async () => {
    const server = await startServer();
    try {
      const workspaces = (await (await fetch(`${server.baseUrl}/api/workspaces`)).json()) as {
        workspaces: Array<{ id: string }>;
      };
      const { session } = (await (
        await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces.workspaces[0]?.id })
      ).json()) as { session: { id: string } };

      const response = await api(server.baseUrl, 'POST', '/api/chat', {
        sessionId: session.id,
        message: '你好',
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);

      const events = parseEvents(await response.text());
      assert.equal(events.filter((event) => event.type === 'text-delta').map((event) => event.text).join(''), 'echo: 你好');
      assert.equal(events.at(-1)?.result?.text, 'echo: 你好');

      const stored = (await (await fetch(`${server.baseUrl}/api/sessions/${session.id}`)).json()) as {
        session: { title: string; messageCount: number };
        messages: Array<{ role: string }>;
        contextBudget: { estimatedInputTokens: number; contextWindow: number | null };
      };
      assert.equal(stored.session.title, '你好');
      assert.ok(stored.contextBudget.estimatedInputTokens > 5, 'context budget is not the run usage');
      assert.equal(stored.contextBudget.contextWindow, 131_072);
      assert.equal(stored.session.messageCount, 3);
      assert.deepEqual(
        stored.messages.map((message) => message.role),
        ['system', 'user', 'assistant'],
      );
    } finally {
      await server.close();
    }
  });

  test('a cleaned-up bash timeout continues the run and its warning survives SSE, reopening history and locale changes', { skip: process.platform !== 'win32' }, async () => {
    const { createLocale } = await import('@long/shared/i18n');
    const provider = new MockProvider([
      toolCallTurn([{ id: 'delay', name: 'bash', arguments: { command: 'printf raw-out; printf raw-err >&2; sleep 8', timeoutMs: 3000 } }]),
      textTurn('I will retry with a narrower command.'),
    ]);
    const server = await startServer({ provider, restrictedMode: false });
    try {
      const { workspaces } = await (await fetch(`${server.baseUrl}/api/workspaces`)).json();
      const { session } = await (await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces[0].id })).json();
      const response = await fetch(`${server.baseUrl}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-long-locale': 'en' }, body: JSON.stringify({ sessionId: session.id, message: 'timeout test' }) });
      const events = parseEvents(await response.text());
      const locale = createLocale();
      locale.setLocale('en');
      assert.equal(events.some(event => event.type === 'error'), false);
      const liveTool = events.find(event => event.type === 'tool-result')?.result as unknown as { content: string; isError: boolean; outcomeUnknown?: boolean };
      assert.equal(liveTool.isError, true);
      assert.equal(liveTool.outcomeUnknown, undefined);
      assert.equal(provider.callCount, 2, 'the timeout result must be sent back to the model for another turn');
      assert.equal(events.find(event => event.type === 'done')?.result?.finishReason, 'stop');
      const { runs, messages } = await (await fetch(`${server.baseUrl}/api/sessions/${session.id}`)).json();
      assert.equal(runs.length, 1);
      assert.equal(runs[0].finishReason, 'stop');
      assert.equal(runs[0].error, undefined);
      const { shellCardContent } = await import('@long/shared/shell-card');
      const savedTool = messages.find((m: {role: string}) => m.role === 'tool');
      for (const tool of [liveTool, savedTool]) {
        for (const language of ['zh-CN', 'en']) {
          locale.setLocale(language);
          const shell = JSON.parse(shellCardContent(tool.content, locale.t));
          assert.equal(shell.stdout, 'raw-out');
          assert.equal(shell.stderr, 'raw-err');
          assert.match(shell.warning, /Command timed out/);
          assert.equal(shell.warningParts, undefined);
        }
      }
    } finally { await server.close(); }
  });

  test('persists first-request failures without an assistant message', async () => {
    const server = await startServer();
    server.provider.stream = async function* () { throw new Error('upstream request timed out'); };
    try {
      const { workspaces } = await (await fetch(`${server.baseUrl}/api/workspaces`)).json();
      const { session } = await (await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces[0].id })).json();
      await (await api(server.baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: 'hi' })).text();
      const stored = await (await fetch(`${server.baseUrl}/api/sessions/${session.id}`)).json();
      assert.equal(stored.runs.length, 1);
      assert.equal(stored.runs[0].error, 'upstream request timed out');
      assert.equal(stored.runs[0].finishReason, 'error');
      assert.equal(stored.messages[stored.runs[0].messageIndex].role, 'user');
    } finally {
      await server.close();
    }
  });

  test('rejects unknown sessions and empty messages', async () => {
    const server = await startServer();
    try {
      const unknown = await api(server.baseUrl, 'POST', '/api/chat', { sessionId: 'ghost', message: 'hi' });
      assert.equal(unknown.status, 404);

      const empty = await api(server.baseUrl, 'POST', '/api/chat', { sessionId: 'ghost', message: '   ' });
      assert.equal(empty.status, 400);

      const noWorkspace = await fetch(`${server.baseUrl}/api/sessions`);
      assert.equal(noWorkspace.status, 400);
    } finally {
      await server.close();
    }
  });

  test('keeps archived history across restart and allows chatting again after restore', async () => {
    const first = await startServer();
    const workspaces = (await (await fetch(`${first.baseUrl}/api/workspaces`)).json()) as {
      workspaces: Array<{ id: string }>;
    };
    const { session } = (await (
      await api(first.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces.workspaces[0]?.id })
    ).json()) as { session: { id: string } };
    await (await api(first.baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: 'first' })).text();
    const sessionPath = `/api/sessions/${session.id}`;
    const listPath = `/api/sessions?workspaceId=${workspaces.workspaces[0]?.id}`;
    const before = await (await api(first.baseUrl, 'GET', sessionPath)).json();
    assert.equal((await api(first.baseUrl, 'PATCH', sessionPath, { archived: 'true' })).status, 400);
    const archived = await (await api(first.baseUrl, 'PATCH', sessionPath, { archived: true })).json();
    assert.ok(archived.session.archivedAt);
    assert.equal(archived.session.updatedAt, before.session.updatedAt);
    assert.deepEqual((await (await api(first.baseUrl, 'GET', listPath)).json()).sessions, []);
    const dataDir = first.dataDir;
    await first.close();

    // Same data directory, fresh process-level state.
    const second = createChatServer({ provider: echoProvider(), model: 'test-model', mode: 'demo', dataDir });
    await new Promise<void>((resolve) => second.listen(0, '127.0.0.1', resolve));
    const { port } = second.address() as AddressInfo;
    try {
      const base = `http://127.0.0.1:${port}`;
      const stored = await (await api(base, 'GET', sessionPath)).json();
      assert.equal(stored.session.title, 'first');
      assert.equal(stored.session.archivedAt, archived.session.archivedAt);
      assert.deepEqual(stored.messages, before.messages);
      assert.deepEqual(stored.runs, before.runs);
      const archiveList = await (await api(base, 'GET', `${listPath}&includeArchived=true`)).json();
      assert.deepEqual(archiveList.sessions.map((entry: { id: string }) => entry.id), [session.id]);
      assert.equal((await api(base, 'POST', '/api/chat', { sessionId: session.id, message: 'second' })).status, 409);
      const restored = await (await api(base, 'PATCH', sessionPath, { archived: false })).json();
      assert.equal(restored.session.archivedAt, undefined);
      assert.equal(restored.session.updatedAt, before.session.updatedAt);
      const activeList = await (await api(base, 'GET', listPath)).json();
      assert.equal(activeList.sessions[0]?.id, session.id);
      const chat = await api(base, 'POST', '/api/chat', { sessionId: session.id, message: 'second' });
      assert.ok(parseEvents(await chat.text()).some((event) => event.type === 'done'));
    } finally {
      second.closeAllConnections();
      await new Promise<void>((resolve) => second.close(() => resolve()));
    }
  });
});

describe('chat server: run stats', () => {
  /** Provider that reports a prompt cache hit, like OpenAI / DeepSeek do. */
  function cachedProvider(): MockProvider {
    const turn = (request: ChatRequest) => {
      const lastUser = [...request.messages].reverse().find((message) => message.role === 'user');
      const text = lastUser?.role === 'user' ? lastUser.content : '';
      return textTurn(`echo: ${text}`, {
        // Cached tokens are a subset of the prompt, like OpenAI / DeepSeek report them.
        usage: { inputTokens: 109_671, outputTokens: 73, cacheReadTokens: 109_568 },
      });
    };
    return new MockProvider([turn], { whenExhausted: 'repeat-last' });
  }

  test('reports duration and cache tokens, and persists them per answer', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'harness-stats-'));
    temporaryDirs.push(dataDir);
    const server = createChatServer({ provider: cachedProvider(), model: 'test-model', mode: 'demo', dataDir });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const workspaces = (await (await fetch(`${baseUrl}/api/workspaces`)).json()) as {
        workspaces: Array<{ id: string }>;
      };
      const { session } = (await (
        await api(baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces.workspaces[0]?.id })
      ).json()) as { session: { id: string } };

      const events = parseEvents(
        await (await api(baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: '你好' })).text(),
      );
      const done = events.at(-1)?.result;
      assert.equal(done?.usage.inputTokens, 109_671);
      assert.equal(done?.usage.cacheReadTokens, 109_568);
      assert.equal(typeof done?.durationMs, 'number');
      assert.ok((done?.durationMs ?? -1) >= 0);

      const stored = (await (await fetch(`${baseUrl}/api/sessions/${session.id}`)).json()) as {
        messages: Array<{ role: string }>;
        runs: Array<{
          messageIndex: number;
          steps: number;
          durationMs: number;
          finishReason: string;
          usage: { cacheReadTokens?: number };
        }>;
      };
      assert.equal(stored.runs.length, 1);
      const [run] = stored.runs;
      assert.equal(run?.messageIndex, 2); // system, user, assistant
      assert.equal(stored.messages[2]?.role, 'assistant');
      assert.equal(run?.steps, 1);
      assert.equal(run?.finishReason, 'stop');
      assert.equal(run?.usage.cacheReadTokens, 109_568);
      assert.ok((run?.durationMs ?? -1) >= 0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('records each run against its own answer and remembers the model', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'harness-stats-'));
    temporaryDirs.push(dataDir);
    const server = createChatServer({ provider: cachedProvider(), model: 'test-model', mode: 'demo', dataDir });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const workspaces = (await (await fetch(`${baseUrl}/api/workspaces`)).json()) as {
        workspaces: Array<{ id: string }>;
      };
      const { session } = (await (
        await api(baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces.workspaces[0]?.id })
      ).json()) as { session: { id: string } };

      await (await api(baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: 'first' })).text();
      await (await api(baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: 'second' })).text();

      const stored = (await (await fetch(`${baseUrl}/api/sessions/${session.id}`)).json()) as {
        messages: Array<{ role: string }>;
        runs: Array<{ messageIndex: number; model?: string }>;
      };
      // system, user, assistant, user, assistant — one run per answer.
      assert.deepEqual(
        stored.runs.map((run) => run.messageIndex),
        [2, 4],
      );
      for (const index of stored.runs.map((run) => run.messageIndex)) {
        assert.equal(stored.messages[index]?.role, 'assistant');
      }
      assert.deepEqual(
        stored.runs.map((run) => run.model),
        ['test-model', 'test-model'],
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  for (const cancel of [false, true]) test(`disconnected run ${cancel ? 'can be explicitly cancelled' : 'continues and persists its answer'}`, async () => {
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    // The provider signals entry, then waits while the test drops the connection.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = new MockProvider(
      [
        async () => {
          markStarted();
          await gate;
          return textTurn('late answer', { usage: { inputTokens: 3, outputTokens: 1 } });
        },
      ],
      { whenExhausted: 'repeat-last' },
    );

    const dataDir = mkdtempSync(join(tmpdir(), 'harness-abort-'));
    temporaryDirs.push(dataDir);
    const server = createChatServer({ provider: slow, model: 'test-model', mode: 'demo', dataDir });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const workspaces = (await (await fetch(`${baseUrl}/api/workspaces`)).json()) as {
        workspaces: Array<{ id: string }>;
      };
      const { session } = (await (
        await api(baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces.workspaces[0]?.id })
      ).json()) as { session: { id: string } };

      const controller = new AbortController();
      const pending = fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, message: 'disconnect me' }),
        signal: controller.signal,
      })
        .then((response) => response.text())
        .catch(() => undefined);

      // Wait for actual execution, not a wall-clock guess under concurrent test load.
      let startTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([started, new Promise<never>((_, reject) => {
          startTimer = setTimeout(() => reject(new Error('Provider did not start within 10s')), 10000);
        })]);
      } finally { clearTimeout(startTimer); }
      controller.abort();
      await pending;

      const status = await (await fetch(`${baseUrl}/api/sessions/${session.id}`)).json() as {
        activeRun: { runId: string; cancelling: boolean; preview: { input: { content: string }; events: { type: string }[] } };
      };
      assert.ok(status.activeRun);
      assert.equal(status.activeRun.preview.input.content, 'disconnect me');
      assert.ok(status.activeRun.preview.events.some((event) => event.type === 'step-start'));
      assert.equal(status.activeRun.cancelling, false, 'disconnect must not abort execution');
      const cursor=status.activeRun.preview.events.length-1;
      const poll=`${baseUrl}/api/sessions/${session.id}?historyPage=0&previewRun=${status.activeRun.runId}&cursor=${cursor}`;
      const delta=await (await fetch(poll)).json();
      assert.equal(delta.cursor,cursor);
      assert.deepEqual(delta.events,status.activeRun.preview.events.slice(cursor));
      assert.ok(!('messages' in delta || 'input' in delta));
      assert.equal((await fetch(poll.replace(status.activeRun.runId,'stale'))).status,409);
      const workspaceId = workspaces.workspaces[0]?.id;
      const listing = await (await fetch(`${baseUrl}/api/sessions?workspaceId=${workspaceId}`)).json() as { sessions: { id: string; running: boolean }[] };
      assert.equal(listing.sessions.find((entry) => entry.id === session.id)?.running, true);
      assert.equal((await api(baseUrl, 'PATCH', `/api/sessions/${session.id}`, { archived: true })).status, 409);
      const otherDirectory = mkdtempSync(join(tmpdir(), 'harness-other-'));
      temporaryDirs.push(otherDirectory);
      assert.equal((await api(baseUrl, 'POST', '/api/workspaces', { path: otherDirectory })).status, 200);
      assert.equal((await api(baseUrl, 'DELETE', `/api/workspaces/${workspaceId}`)).status, 409);
      const stale = await api(baseUrl, 'POST', '/api/runs/cancel', { sessionId: session.id, runId: 'stale' });
      assert.equal(stale.status, 409);
      if (cancel) {
        const rejected = await fetch(`${baseUrl}/api/runs/cancel`, {
          method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
          body: JSON.stringify({ sessionId: session.id, runId: status.activeRun.runId }),
        });
        assert.equal(rejected.status, 403);
        const stopped = await api(baseUrl, 'POST', '/api/runs/cancel', { sessionId: session.id, runId: status.activeRun.runId });
        assert.equal(stopped.status, 202);
      }
      release();

      let roles: string[] = [];
      let settled = false;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const response = await fetch(`${baseUrl}/api/sessions/${session.id}`);
        assert.equal(response.status, 200, 'saving must not make the session temporarily disappear');
        const stored = (await response.json()) as {
          messages: Array<{ role: string; content: string }>;
          activeRun: unknown;
          runs: Array<{ aborted?: boolean }>;
        };
        roles = stored.messages.map((message) => message.role);
        if (!stored.activeRun && roles.includes('user')) {
          if (!cancel) assert.ok(stored.messages.some((m) => m.role === 'assistant' && m.content === 'late answer'));
          else assert.equal(stored.runs.at(-1)?.aborted, true);
          settled = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(settled, 'run must settle and persist within the polling deadline');
      assert.ok(roles.includes('user'), `the user message should survive, got [${roles.join(', ')}]`);
    } finally {
      release();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('omits the cache field when the backend has no cache metric', async () => {
    const server = await startServer();
    try {
      const workspaces = (await (await fetch(`${server.baseUrl}/api/workspaces`)).json()) as {
        workspaces: Array<{ id: string }>;
      };
      const { session } = (await (
        await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces.workspaces[0]?.id })
      ).json()) as { session: { id: string } };
      const events = parseEvents(
        await (await api(server.baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: 'hi' })).text(),
      );
      assert.equal(events.at(-1)?.result?.usage.cacheReadTokens, undefined);
    } finally {
      await server.close();
    }
  });
});

describe('chat server: models', () => {
  test('lists selectable models', async () => {
    const server = await startServer({ models: ['test-model', 'deepseek-reasoner'] });
    try {
      const response = await fetch(`${server.baseUrl}/api/models`);
      const payload = (await response.json()) as { models: string[]; default: string };
      assert.deepEqual(payload.models, ['test-model', 'deepseek-reasoner']);
      assert.equal(payload.default, 'test-model');
    } finally {
      await server.close();
    }
  });

  test('a session remembers its model and switching it rebuilds the agent', async () => {
    const server = await startServer({ models: ['test-model', 'deepseek-reasoner'] });
    try {
      const workspaces = (await (await fetch(`${server.baseUrl}/api/workspaces`)).json()) as {
        workspaces: Array<{ id: string }>;
      };
      const workspaceId = workspaces.workspaces[0]?.id;

      const created = (await (
        await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId, model: 'deepseek-reasoner' })
      ).json()) as { session: { id: string; model?: string } };
      assert.equal(created.session.model, 'deepseek-reasoner');

      await (await api(server.baseUrl, 'POST', '/api/chat', { sessionId: created.session.id, message: 'first' })).text();
      assert.equal(server.provider.requests.at(-1)?.model, 'deepseek-reasoner');

      const patched = await api(server.baseUrl, 'PATCH', `/api/sessions/${created.session.id}`, {
        model: 'test-model',
      });
      assert.equal(((await patched.json()) as { session: { model: string } }).session.model, 'test-model');

      await (await api(server.baseUrl, 'POST', '/api/chat', { sessionId: created.session.id, message: 'second' })).text();
      assert.equal(server.provider.requests.at(-1)?.model, 'test-model');

      const invalid = await api(server.baseUrl, 'PATCH', `/api/sessions/${created.session.id}`, {
        model: 'not-a-model',
      });
      assert.equal(invalid.status, 400);
    } finally {
      await server.close();
    }
  });
});

describe('chat server: workspace removal', () => {
  test('removes a workspace but keeps the last one', async () => {
    const server = await startServer();
    try {
      const directory = mkdtempSync(join(tmpdir(), 'harness-remove-'));
      temporaryDirs.push(directory);
      const added = (await (
        await api(server.baseUrl, 'POST', '/api/workspaces', { path: directory })
      ).json()) as { workspace: { id: string } };

      const removed = await api(server.baseUrl, 'DELETE', `/api/workspaces/${added.workspace.id}`);
      assert.equal(removed.status, 200);

      const listed = (await (await fetch(`${server.baseUrl}/api/workspaces`)).json()) as {
        workspaces: Array<{ id: string }>;
      };
      assert.equal(listed.workspaces.length, 1);

      const last = await api(server.baseUrl, 'DELETE', `/api/workspaces/${listed.workspaces[0]?.id}`);
      assert.equal(last.status, 400);
    } finally {
      await server.close();
    }
  });
});

describe('workspace + tool configuration', () => {
  test('parses HARNESS_WORKSPACES', () => {
    assert.deepEqual(parseWorkspaceList(undefined, 'C:\\a'), ['C:\\a']);
    assert.deepEqual(parseWorkspaceList('C:\\a;C:\\b', 'C:\\a'), ['C:\\a', 'C:\\b']);
    assert.deepEqual(parseWorkspaceList('  ;  ', 'C:\\a'), ['C:\\a']);
  });

  test('resolves presets and explicit tool lists', () => {
    assert.deepEqual(resolveToolSelection({}, {}).only, ['read', 'write', 'edit', 'bash']);
    assert.equal(resolveToolSelection({ profile: 'full' }, {}).only, undefined);
    assert.deepEqual(resolveToolSelection({}, { HARNESS_TOOLS: 'read,shell' }).only, ['read', 'bash']);
    assert.deepEqual(resolveToolSelection({ profile: 'code' }, {}).only, ['run_js']);
    assert.deepEqual(resolveToolSelection({}, { HARNESS_TOOLS: 'read, search' }).only, ['read', 'search']);
    assert.equal(resolveToolSelection({}, { HARNESS_PROFILE: 'nope' }).profile, 'coding');
  });
});

test('screenshot-only messages persist and invalid attachments are rejected', async () => {
  const server = await startServer();
  try {
    const { workspaces } = await (await fetch(server.baseUrl + '/api/workspaces')).json();
    const { session } = await (await api(server.baseUrl, 'POST', '/api/sessions', { workspaceId: workspaces[0].id })).json();
    for (const images of [['data:image/svg+xml;base64,AAAA'], ['https://example.com/a.png'], [123], Array(101).fill('data:image/png;base64,AAAA')]) {
      assert.equal((await api(server.baseUrl, 'POST', '/api/chat', { sessionId: session.id, images })).status, 400);
    }
    const images = ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII='];
    const response = await api(server.baseUrl, 'POST', '/api/chat', { sessionId: session.id, message: '', images });
    assert.equal(response.status, 200);
    await response.text();
    const stored = await (await fetch(server.baseUrl + '/api/sessions/' + session.id)).json();
    assert.deepEqual(stored.messages.find((m: { role: string }) => m.role === 'user').images, images);
    assert.equal(stored.session.title, '图片消息');
  } finally { await server.close(); }
});
