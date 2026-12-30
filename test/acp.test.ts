import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { Readable, Writable } from 'node:stream';
import { client as acpClient, methods, ndJsonStream, RequestError, type SessionNotification } from '@agentclientprotocol/sdk';
import { join, resolve } from 'node:path';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { MockProvider, textTurn, toolCallTurn, type JsonObject } from '@long/ai';
import { ToolRegistry } from '@long/agent-core';
import { createAtomicTools } from '@long/coding-agent';
import { createLocale } from '@long/shared/i18n';
import { createChatServer } from '../packages/host/src/chat-server.ts';
import { SessionStore } from '../packages/host/src/chat-store.ts';
import { PathWorkspaceRegistry } from '../packages/host/src/path-workspace-registry.ts';
import test, { type TestContext } from 'node:test';

async function chatFixture(t: TestContext, onChat?: (res: ServerResponse) => void, cancelStatus = 200, model = 'm-default', catalogStatus = () => 200) {
  let count = 0;
  const roots: string[] = [];
  const sessionRoots = new Map<string, string>();
  const sessionModels = new Map<string, string>();
  const streams = new Map<string, ServerResponse>();
  const chatBodies: Record<string, any>[] = [];
  const chatLocales: (string | string[] | undefined)[] = [];
  const models = model ? ['m-default', 'm-other'] : [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    switch (req.url) {
      case '/api/info': res.writeHead(catalogStatus()); res.end(JSON.stringify({ model, models })); break;
      case '/api/workspaces': roots.push(body.path); res.end(JSON.stringify({workspace:{id:body.path,path:body.path}})); break;
      case '/api/sessions': {
        const id = `s${++count}`;
        sessionRoots.set(id, body.workspaceId);
        sessionModels.set(id, model);
        res.end(JSON.stringify({session:{id,model}}));
        break;
      }
      case '/api/chat': {
        chatBodies.push(body);
        chatLocales.push(req.headers['x-long-locale']);
        streams.set(body.sessionId, res);
        if (onChat) { onChat(res); break; }
        res.writeHead(200, {'content-type':'text/event-stream'});
        res.write(`data: ${JSON.stringify({type:'run-start',runId:body.sessionId+'run'})}\n\n`);
        res.write(`data: ${JSON.stringify({type:'text-delta',text:body.message})}\n\n`);
        break;
      }
      case '/api/runs/cancel':
        assert.equal(body.runId, body.sessionId+'run');
        if (!cancelStatus) break; // Simulate a daemon that never replies to cancellation.
        if (cancelStatus === 200) streams.get(body.sessionId)!.end('data: {"type":"done","result":{"aborted":true}}\n\n');
        res.writeHead(cancelStatus); res.end('{}'); break;
      default: {
        if (req.method === 'GET' && req.url?.startsWith('/api/sessions/')) {
          const id = decodeURIComponent(req.url.slice('/api/sessions/'.length));
          const root = sessionRoots.get(id);
          if (root === undefined) { res.writeHead(404); res.end('{}'); break; }
          res.end(JSON.stringify({ session: { id, model: sessionModels.get(id) }, workspace: { path: root } }));
          break;
        }
        if (req.method === 'PATCH' && req.url?.startsWith('/api/sessions/')) {
          const id = decodeURIComponent(req.url.slice('/api/sessions/'.length));
          if (!sessionRoots.has(id)) { res.writeHead(404); res.end('{}'); break; }
          if (!models.includes(body.model)) { res.writeHead(400); res.end('{}'); break; }
          sessionModels.set(id, body.model);
          res.end(JSON.stringify({ session: { id, model: body.model } }));
          break;
        }
        res.writeHead(404); res.end('{}');
      }
    }
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  t.after(()=>{server.closeAllConnections(); server.close();});
  return { roots, streams, port: address.port, sessionRoots, sessionModels, chatBodies, chatLocales };
}

async function fixture(...args: Parameters<typeof chatFixture>) {
  const chat = await chatFixture(...args);
  return { ...await client(args[0], chat.port), ...chat };
}

const availableModels = [{modelId:'m-default',name:'m-default'},{modelId:'m-other',name:'m-other'}];
const modelConfigOptions = (currentValue: string) => [{
  id: 'model', name: 'Model', category: 'model', type: 'select', currentValue,
  options: [{value:'m-default',name:'m-default'},{value:'m-other',name:'m-other'}],
}];

function sse(...events: object[]) {
  return events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
}

function startCli(t: TestContext, port: number, locale = 'en') {
  const proc = spawn(process.execPath,['apps/cli/src/cli.ts','acp'],{env:{...process.env,PORT:String(port),LONG_LOCALE:locale}});
  t.after(()=>{proc.kill();});
  return proc;
}

async function client(t: TestContext, port: number, notices = false) {
  const proc = startCli(t, port);
  const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value!);
  const send = (id: number | undefined, method: string, params: object) => proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  send(1,'initialize',{protocolVersion:1,clientCapabilities:notices ? {session:{notices:{}}} : {}});
  const initialized = await next();
  assert.equal(initialized.result.protocolVersion,1);
  const prompt = (id:number, sessionId:string) => send(id,'session/prompt',{sessionId,prompt:[{type:'text',text:sessionId}]});
  return { proc, next, send, prompt, capabilities: initialized.result.agentCapabilities };
}

function sdkClient(t: TestContext, port: number, locale = 'en') {
  const proc = startCli(t, port, locale);
  const updates: SessionNotification[] = [];
  const connection = acpClient()
    .onNotification(methods.client.session.update, ({ params }) => { updates.push(params); })
    .connect(ndJsonStream(Writable.toWeb(proc.stdin), Readable.toWeb(proc.stdout) as ReadableStream<Uint8Array>));
  t.after(() => connection.close());
  return { agent: connection.agent, updates };
}

test('official ACP client opens, configures, resumes and prompts Long over stdio', { timeout: 15000 }, async t => {
  const { port, roots } = await chatFixture(t, res => res.end('data: {"type":"text-delta","text":"你好"}\n\ndata: {"type":"done","result":{}}\n\n'));
  const { agent, updates } = sdkClient(t, port);
  const session = methods.agent.session;
  const cwd = resolve('.');
  const rpcError = (code: number) => (error: unknown) => error instanceof RequestError && error.code === code;
  await assert.rejects(agent.request(session.new, { cwd, mcpServers: [] }), rpcError(-32600));
  const init = await agent.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
  assert.equal(init.protocolVersion, 1);
  assert.ok(init.agentCapabilities?.sessionCapabilities?.resume);
  assert.equal(init.agentCapabilities?.mcpCapabilities?.http, true);
  await assert.rejects(agent.request('unknown'), rpcError(-32601));
  await assert.rejects(agent.request(session.new, { cwd: '.', mcpServers: [] }), rpcError(-32602));
  await assert.rejects(agent.request(session.resume, { cwd, sessionId: 'missing' }), rpcError(-32002));
  assert.deepEqual(roots, []);
  const { sessionId, configOptions } = await agent.request(session.new, { cwd, mcpServers: [] });
  assert.deepEqual(configOptions, modelConfigOptions('m-default'));
  await agent.request(session.setConfigOption, { sessionId, configId: 'model', value: 'm-other' });
  const resumed = await agent.request(session.resume, { sessionId, cwd });
  assert.deepEqual(resumed.configOptions, modelConfigOptions('m-other'));
  assert.deepEqual(updates, []);
  const result = await agent.request(session.prompt, { sessionId, prompt: [{ type: 'text', text: 'Hi' }] });
  assert.equal(result.stopReason, 'end_turn');
  assert.deepEqual(updates, [{ sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '你好' } } }]);
});

test('official ACP client can cancel a prompt with its request signal', {timeout: 15000}, async t => {
  const { port, streams } = await chatFixture(t);
  const { agent } = sdkClient(t, port);
  await agent.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
  const session = methods.agent.session;
  const { sessionId } = await agent.request(session.new, { cwd: resolve('.'), mcpServers: [] });
  const controller = new AbortController();
  const pending = agent.request(session.prompt, { sessionId, prompt: [{ type: 'text', text: 'cancel' }] },
    { cancellationSignal: controller.signal });
  controller.abort();
  assert.equal((await pending).stopReason, 'cancelled');
  assert.ok(streams.get(sessionId)!.writableEnded);
});

for (const early of [true, false]) test(`ACP keeps streaming when request cancellation fails ${early ? 'before' : 'after'} run-start`, {timeout: 15000}, async t => {
  let markChatReady!: (res: ServerResponse) => void;
  const chatReady = new Promise<ServerResponse>(resolve => { markChatReady = resolve; });
  const {proc,send,next,prompt} = await fixture(t, res => {
    res.writeHead(200, {'content-type':'text/event-stream'});
    res.flushHeaders();
    markChatReady(res);
    if (!early) res.write(sse({type:'run-start',runId:'s1run'},{type:'text-delta',text:'started'}));
  }, 503);
  send(2,'session/new',{cwd:resolve('.')});
  const {sessionId} = (await next()).result;
  prompt(3,sessionId);
  if (!early) assert.equal((await next()).params.update.content.text,'started');
  send(undefined,'$/cancel_request',{requestId:3});
  if (early) {
    // A response on the same connection confirms that the cancel notification was processed.
    send(4,'unknown',{});
    assert.equal((await next()).id,4);
  }
  const stream = await chatReady;
  const failed = once(proc.stderr,'data').then(([chunk]) => String(chunk));
  const result = next();
  if (early) stream.write(sse({type:'run-start',runId:'s1run'}));
  assert.match(await Promise.race([failed,result.then(JSON.stringify)]),/Could not forward prompt cancellation/);
  stream.end(sse({type:'text-delta',text:'still running'},{type:'done',result:{}}));
  assert.equal((await result).params.update.content.text,'still running');
  assert.deepEqual((await next()).result,{stopReason:'end_turn'});
});

test('ACP keeps client locale and literal MCP maps isolated across new and resumed sessions', {timeout: 15000}, async t => {
  const { port, chatBodies, chatLocales } = await chatFixture(t, res => res.end(sse({type:'done',result:{}})));
  const cwd = resolve('.');
  const servers = [{name:'local',command:'example',env:{SAMPLE:'${LITERAL}'}},
    {name:'remote',type:'http',url:'http://127.0.0.1:1/mcp',headers:{'X-Sample':'literal'}}];
  await Promise.all(['en', 'zh-CN'].map(async locale => {
    const { agent } = sdkClient(t, port, locale);
    await agent.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const session = methods.agent.session;
    await assert.rejects(agent.request(session.new, { cwd: '.', mcpServers: [] }),
      locale === 'en' ? /absolute workspace directory/ : /工作区目录的绝对路径/);
    const { sessionId, configOptions } = await agent.request(session.new, { cwd, mcpServers: [] });
    assert.equal(configOptions?.[0]?.name, locale === 'en' ? 'Model' : '模型');
    // Long also accepts map-style env/headers, beyond the SDK's list-shaped types.
    await agent.request('session/resume', { sessionId, cwd, mcpServers: locale === 'en' ? servers : [] });
    await agent.request(session.prompt, { sessionId, prompt: [{ type: 'text', text: locale }] });
  }));
  assert.equal(chatBodies.length, 2);
  chatBodies.forEach(({message, mcpServers}, i) => {
    assert.equal(chatLocales[i], message);
    assert.deepEqual(mcpServers, message === 'en' ? servers : []);
  });
});

test('invalid request IDs are rejected before creating a session', {timeout: 15000}, async t => {
  const {proc, next, roots} = await fixture(t);
  const request = (id: unknown) => proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method:'session/new',params:{cwd:resolve('.'),mcpServers:[]}})+'\n');
  for (const id of [{bad:1}, [], false]) {
    request(id);
    const response = await next();
    assert.equal(response.id, null);
    assert.equal(response.error.code, -32600);
  }
  assert.deepEqual(roots, []);
  request('valid');
  assert.deepEqual(await next(), {jsonrpc:'2.0',id:'valid',result:{
    sessionId:'s1', models:{availableModels, currentModelId:'m-default'}, configOptions:modelConfigOptions('m-default'),
  }});
});

test('ACP checks the model catalog before creating a workspace or session', {timeout:15000}, async t => {
  let status = 503;
  const {send,next,roots,sessionModels} = await fixture(t, undefined, 200, 'm-default', () => status);
  send(2,'session/new',{cwd:resolve('.')});
  assert.equal((await next()).error.code,-32603);
  assert.equal(roots.length,0);
  assert.equal(sessionModels.size,0);
  status = 200;
  send(3,'session/new',{cwd:resolve('.')});
  assert.equal((await next()).result.sessionId,'s1');
  assert.equal(sessionModels.size,1);
});

test('ACP uses the missing-session code for unmounted sessions', {timeout:15000}, async t => {
  const {send,next,prompt} = await fixture(t);
  prompt(2,'unmounted');
  const {error} = await next();
  assert.equal(error.code,-32002);
  assert.deepEqual(error.data,{sessionId:'unmounted'});
  send(3,'session/set_model',{sessionId:'unmounted',modelId:'m-default'});
  assert.equal((await next()).error.code,-32002);
  send(4,'session/set_model',{sessionId:'',modelId:'m-default'});
  assert.equal((await next()).error.code,-32602);
});

test('ACP does not advertise a model selector when no model is configured', { timeout: 15000 }, async t => {
  const {send,next} = await fixture(t, undefined, 200, '');
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[]});
  assert.deepEqual((await next()).result, {sessionId:'s1',configOptions:[]});
});

test('ACP exposes Long models and applies session/set_model through the session store', { timeout: 15000 }, async t => {
  const {send,next,sessionModels} = await fixture(t);
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[]});
  const sessionId = (await next()).result.sessionId;
  send(3,'session/set_model',{sessionId,modelId:'m-other'});
  assert.deepEqual(await next(), {jsonrpc:'2.0',id:3,result:{}});
  assert.equal(sessionModels.get(sessionId),'m-other');
  send(4,'session/set_model',{sessionId,modelId:'m-missing'});
  assert.equal((await next()).error.code,-32602);
});

test('ACP validates model config updates and does not change the model on failure', { timeout: 15000 }, async t => {
  const {send,next,sessionModels} = await fixture(t);
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[]});
  const sessionId = (await next()).result.sessionId;
  const method = 'session/set_config_option';
  for (const params of [{configId:'missing',value:'m-other'}, {configId:'model',value:false},
    {configId:'model',type:'boolean',value:'m-other'}, {configId:'model',value:'m-missing'}]) {
    send(3,method,{sessionId,...params});
    assert.equal((await next()).error.code,-32602);
    assert.equal(sessionModels.get(sessionId),'m-default');
  }
  send(4,method,{sessionId,configId:'model',value:'m-other'});
  assert.deepEqual(await next(), {jsonrpc:'2.0',id:4,result:{configOptions:modelConfigOptions('m-other')}});
  assert.equal(sessionModels.get(sessionId),'m-other');
});

test('ACP advertises resumable sessions and reconnects an existing Long chat after process restart', { timeout: 15000 }, async t => {
  const first = await fixture(t);
  assert.deepEqual(first.capabilities.sessionCapabilities, { resume: {} });
  first.send(2,'session/new',{cwd:resolve('.'),mcpServers:[]});
  const sessionId = (await first.next()).result.sessionId;
  first.send(3,'session/set_config_option',{sessionId,configId:'model',value:'m-other'});
  assert.equal((await first.next()).result.configOptions[0].currentValue,'m-other');
  first.proc.stdin.end();
  await once(first.proc,'exit');

  const second = await client(t, first.port);
  second.send(2,'session/resume',{sessionId,cwd:resolve('.'),mcpServers:[]});
  assert.deepEqual(await second.next(), {jsonrpc:'2.0',id:2,result:{
    models:{availableModels, currentModelId:'m-other'}, configOptions:modelConfigOptions('m-other'),
  }});
  second.prompt(3,sessionId);
  assert.equal((await second.next()).params.update.sessionUpdate,'agent_message_chunk');
  first.streams.get(sessionId)!.end(sse({type:'tool-result',result:{call:{id:'call_0',name:'read'},isError:true,content:'skipped'}},
    {type:'done',result:{}}));
  assert.match((await second.next()).params.update.toolCallId,/^long-tool:/);
  assert.equal((await second.next()).result.stopReason,'end_turn');
});

test('ACP rejects resume for unknown sessions and a mismatched workspace', { timeout: 15000 }, async t => {
  const {send,next,prompt} = await fixture(t);
  send(2,'session/resume',{sessionId:'missing',cwd:resolve('.'),mcpServers:[]});
  assert.equal((await next()).error.code,-32002);
  send(3,'session/new',{cwd:resolve('.'),mcpServers:[]});
  const sessionId = (await next()).result.sessionId;
  send(4,'session/resume',{sessionId,cwd:resolve('test'),mcpServers:[]});
  assert.equal((await next()).error.code,-32602);
  prompt(5,sessionId);
  assert.equal((await next()).params.update.content.text,sessionId);
});

test('ACP stdio routes simultaneous turns and cancels only the selected session', { timeout: 15000 }, async t => {
  const {proc,next,send,prompt,roots,streams} = await fixture(t);
  proc.stdin.write('{\n'); assert.equal((await next()).error.code,-32700);
  for(const [id,cwd] of [[2,resolve('.')],[3,resolve('test')]] as const){send(id,'session/new',{cwd,mcpServers:[]}); assert.equal((await next()).result.sessionId,`s${id-1}`);}
  assert.deepEqual(roots,[resolve('.'),resolve('test')]);
  prompt(4,'foreign'); assert.ok((await next()).error);
  prompt(5,'s1'); prompt(6,'s2'); send(undefined,'session/cancel',{sessionId:'s1'});
  const texts = new Map(); let cancelled = false;
  while(texts.size<2 || !cancelled){const msg=await next(); if(msg.id===5){assert.equal(msg.result.stopReason,'cancelled'); cancelled=true;} else {assert.equal(msg.method,'session/update');texts.set(msg.params.sessionId,msg.params.update.content.text);} }
  assert.deepEqual(Object.fromEntries(texts),{s1:'s1',s2:'s2'});
  prompt(7,'s2'); assert.ok((await next()).error);
  streams.get('s2')!.end('data: {"type":"done","result":{}}\n\n'); assert.equal((await next()).result.stopReason,'end_turn');
  prompt(8,'s1'); assert.equal((await next()).params.sessionId,'s1');
  proc.stdin.end(); assert.equal((await once(proc,'exit'))[0],0);
  assert.ok(streams.get('s1')!.writableEnded, 'EOF cancels the active run');
});

for (const admitted of [false, true]) test(`ACP EOF disconnects stalled HTTP ${admitted ? 'during cancellation' : 'before chat headers'}`, {timeout:15000}, async t => {
  let ready!: (closed: Promise<unknown>) => void;
  const chat = new Promise<{closed: Promise<unknown>}>(resolve => { ready = closed => resolve({closed}); });
  const {proc,send,next,prompt} = await fixture(t,res => {
    ready(once(res,'close'));
    if (admitted) {
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.write(sse({type:'run-start',runId:'s1run'},{type:'text-delta',text:'ready'}));
    }
  }, 0);
  send(2,'session/new',{cwd:resolve('.')});
  prompt(3,(await next()).result.sessionId);
  const {closed} = await chat;
  if (admitted) assert.equal((await next()).params.update.content.text,'ready');
  const exited = once(proc,'exit');
  proc.stdin.end();
  await closed;
  assert.equal((await exited)[0],0);
});

test('stdin EOF before run-start still cancels the admitted run and drains the chat stream', {timeout: 15000}, async t => {
  let opened!: (stream: ServerResponse) => void;
  const chat = new Promise<ServerResponse>(resolve => { opened = resolve; });
  const { proc, send, next, prompt, streams } = await fixture(t, res => {
    if (streams.size === 1) res.write(sse({ type: 'run-start', runId: 's1run' }, { type: 'text-delta', text: 'ready' }));
    else opened(res);
  });
  send(2, 'session/new', { cwd: resolve('.') });
  const first = (await next()).result.sessionId;
  send(3, 'session/new', { cwd: resolve('test') });
  const second = (await next()).result.sessionId;
  prompt(4, first);
  assert.equal((await next()).params.update.content.text, 'ready');
  prompt(5, second);
  const stream = await chat;
  const exited = once(proc, 'exit');
  // Wait for proof the CLI observed EOF, not just that the parent closed its pipe.
  const cancelled = once(streams.get(first)!, 'finish');
  proc.stdin.end();
  await cancelled;
  stream.write(sse({ type: 'run-start', runId: second + 'run' }));
  assert.equal((await exited)[0], 0);
  assert.ok(stream.writableEnded, 'the server received cancellation for the late run ID');
});

for (const [reason, expected] of [['max-steps','max_turn_requests'], ['content-filter','refusal'], ['length','max_tokens']] as const) {
  test(`ACP translates ${reason}`, {timeout: 15000}, async t => {
    const {send,next,prompt} = await fixture(t, res => res.end(`data: ${JSON.stringify({type:'done', result:{finishReason:reason}})}\n\n`));
    send(2,'session/new',{cwd:resolve('.'),mcpServers:[]}); const session = (await next()).result.sessionId;
    prompt(3,session); assert.equal((await next()).result.stopReason,expected);
  });
}

test('client-provided MCP servers travel with session/new and prompt without leaking into other sessions', {timeout: 15000}, async t => {
  const {send,next,prompt,streams,chatBodies} = await fixture(t);
  const servers = [{name:'paseo',type:'http',url:'http://127.0.0.1:1/mcp',headers:[{name:'Authorization',value:'Bearer test'}]}];
  send(2,'session/new',{cwd:resolve('.'),mcpServers:servers});
  const first = (await next()).result.sessionId;
  send(3,'session/new',{cwd:resolve('.'),mcpServers:[]});
  const second = (await next()).result.sessionId;
  prompt(4,first); await next();
  streams.get(first)!.end('data: {"type":"done","result":{}}\n\n'); assert.equal((await next()).result.stopReason,'end_turn');
  prompt(5,second); await next();
  streams.get(second)!.end('data: {"type":"done","result":{}}\n\n'); assert.equal((await next()).result.stopReason,'end_turn');
  assert.deepEqual(chatBodies[0]!.mcpServers,servers);
  assert.deepEqual(chatBodies[1]!.mcpServers,[]);
});

test('ACP reconnects an invalidated MCP transport on the next prompt without replay', {timeout:20000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'long-acp-mcp-reconnect-'));
  let initialized = 0;
  const calls: unknown[] = [];
  let acceptFirst!: () => void;
  const firstCall = new Promise<void>(resolve => { acceptFirst = resolve; });
  const remote = createServer(async (req,res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const {id,method,params} = JSON.parse(raw);
    let result;
    switch (method) {
      case 'initialize':
        initialized++;
        result = {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}};
        break;
      case 'tools/list': result = {tools:[{name:'ping',inputSchema:{type:'object'}}]}; break;
      case 'tools/call':
        calls.push(params.arguments);
        if (calls.length === 1) { acceptFirst(); return; }
        result = {content:[{type:'text',text:'reconnected'}]};
        break;
      default: res.writeHead(202).end(); return;
    }
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id,result}));
  });
  const tool = (turn: number) => toolCallTurn([{id:`mcp-${turn}`,name:'mcp_remote_ping',arguments:{turn}}]);
  const provider = new MockProvider([tool(1),tool(2),textTurn('done')]);
  const server = createChatServer({dataDir:dir,provider,mode:'demo',restrictedMode:false});
  t.after(async () => { remote.closeAllConnections(); remote.close(); await server.shutdown(); await rm(dir,{recursive:true,force:true}); });
  remote.listen(0,'127.0.0.1'); await once(remote,'listening');
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const address = server.address(), remoteAddress = remote.address();
  assert.ok(address && typeof address !== 'string' && remoteAddress && typeof remoteAddress !== 'string');
  const {send,next,prompt} = await client(t,address.port);
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[{name:'remote',type:'http',url:`http://127.0.0.1:${remoteAddress.port}/mcp`}]});
  const {sessionId} = (await next()).result;
  const reply = async (id: number) => {
    let event; do { event = await next(); } while (event.id !== id);
    return event;
  };
  prompt(3,sessionId);
  await firstCall;
  send(undefined,'session/cancel',{sessionId});
  assert.equal((await reply(3)).result.stopReason,'cancelled');
  assert.deepEqual(calls,[{turn:1}]);
  prompt(4,sessionId);
  assert.equal((await reply(4)).result.stopReason,'end_turn');
  assert.equal(initialized,2);
  assert.deepEqual(calls,[{turn:1},{turn:2}]);
});

for (const scenario of ['initialize', 'notifications/initialized', 'tools/list', 'shutdown', 'workdir', 'delete', 'cancel-request', 'cancel-notification']) {
  const cancelling = scenario.startsWith('cancel-');
  const phase = cancelling ? 'tools/list' : scenario === 'shutdown' || scenario === 'workdir' ? 'initialize' : scenario;
  const reason = cancelling ? `${scenario} during MCP discovery` : scenario === 'delete' ? 'session deletion' : scenario === 'shutdown' ? 'daemon shutdown' : `disconnect during ${phase}`;
  const title = scenario === 'workdir' ? 'ACP checks the workspace again after MCP setup' : `ACP releases the session MCP transport on ${reason}`;
  test(title, {timeout: 20000}, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'long-acp-mcp-lifecycle-'));
    let markWaiting!: () => void;
    const waiting = new Promise<void>(resolve => { markWaiting = resolve; });
    let markDisconnected!: () => void;
    const disconnected = new Promise<void>(resolve => { markDisconnected = resolve; });
    let initialized = 0;
    let modelCalls = 0;
    let finishInitialize!: () => void;
    const remote = createServer(async (req, res) => {
      if (req.method === 'GET') {
        res.once('close', markDisconnected);
        res.writeHead(200, {'content-type':'text/event-stream'}).flushHeaders();
        markWaiting();
        return;
      }
      let raw = ''; for await (const chunk of req) raw += chunk;
      const {id, method, params} = JSON.parse(raw);
      if (method === 'initialize') initialized++;
      const initialize = () => ({protocolVersion:params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:'fixture',version:'1'}});
      if (method === phase && initialized === 1) {
        if (scenario === 'workdir') finishInitialize = () => res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0', id, result:initialize()}));
        res.once('close', markDisconnected);
        markWaiting();
        return;
      }
      if (method === 'notifications/initialized') { res.writeHead(202).end(); return; }
      const result = method === 'initialize' ? initialize() : {tools:[]};
      res.writeHead(200, {'content-type':'application/json', ...(phase === 'delete' && method === 'initialize' && {'mcp-session-id':'fixture'})})
        .end(JSON.stringify({jsonrpc:'2.0', id, result}));
    });
    const provider = new MockProvider([() => { modelCalls++; return textTurn('done'); }]);
    const server = createChatServer({dataDir:dir, provider, mode:'demo', restrictedMode:false});
    t.after(async () => { remote.closeAllConnections(); remote.close(); await server.shutdown(); await rm(dir,{recursive:true,force:true}); });
    remote.listen(0,'127.0.0.1'); await once(remote,'listening');
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    const address = server.address(), remoteAddress = remote.address();
    assert.ok(address && typeof address !== 'string' && remoteAddress && typeof remoteAddress !== 'string');
    const first = await client(t, address.port);
    const cwd = scenario === 'workdir' ? await mkdtemp(join(dir,'workspace-')) : resolve('.');
    const mcpServers = [{name:'remote',type:'http',url:`http://127.0.0.1:${remoteAddress.port}/mcp`}];
    first.send(2,'session/new',{cwd,mcpServers});
    const {sessionId} = (await first.next()).result;
    const url = `http://127.0.0.1:${address.port}/api/sessions/${sessionId}`;
    first.prompt(3,sessionId);
    await waiting;
    if (phase === 'delete') {
      let reply; do { reply = await first.next(); } while (reply.id !== 3);
      assert.equal(reply.result.stopReason,'end_turn');
      const response = await fetch(url,{method:'DELETE'});
      assert.equal(response.status,200);
      await response.body?.cancel();
      await disconnected;
      first.prompt(4,sessionId);
      const missing = (await first.next()).error;
      assert.equal(missing.code,-32002);
      assert.deepEqual(missing.data,{sessionId});
      return;
    }
    if (scenario === 'EOF' || scenario === 'SIGKILL') {
      const exited = once(first.proc,'exit');
      if (scenario === 'EOF') first.proc.stdin.end(); else first.proc.kill('SIGKILL');
      await exited;
      await disconnected;
      return;
    }
    if (scenario === 'workdir') {
      await rename(cwd,`${cwd}-moved`);
      finishInitialize();
      assert.equal((await first.next()).error.code,-32603);
      assert.equal(modelCalls,0);
      return;
    }
    if (scenario === 'shutdown') {
      await server.shutdown();
      await disconnected;
      assert.equal((await first.next()).error.code,-32603);
      assert.equal(modelCalls,0);
      return;
    }
    if (cancelling) {
      const request = scenario === 'cancel-request';
      first.send(request ? 4 : undefined,'session/cancel',{sessionId});
      for (let i = 0; i < (request ? 2 : 1); i++) {
        const reply = await first.next();
        if (reply.id === 4 && request) assert.deepEqual(reply.result,{});
        else { assert.equal(reply.id,3); assert.equal(reply.result.stopReason,'cancelled'); }
      }
    } else {
      const exited = once(first.proc,'exit');
      first.proc.stdin.end();
      assert.equal((await exited)[0],0);
    }
    await disconnected;
    const patched = await fetch(url,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({title:'renamed'})});
    assert.equal(patched.status,200);
    await patched.body?.cancel();
    assert.equal(modelCalls,0);
    const resumed = cancelling ? first : await client(t,address.port);
    if (!cancelling) {
      resumed.send(2,'session/resume',{sessionId,cwd,mcpServers});
      assert.ok((await resumed.next()).result);
    }
    resumed.prompt(3,sessionId);
    let reply; do { reply = await resumed.next(); } while (reply.id !== 3);
    assert.equal(reply.result.stopReason,'end_turn');
    assert.equal(initialized,2);
    assert.equal(modelCalls,1);
  });
}

for (const exit of ['delete', 'EOF', 'SIGKILL']) test(`${exit} stops an idle ACP session's stdio MCP subprocess`, {timeout:15000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'long-acp-mcp-delete-'));
  const provider = new MockProvider([
    toolCallTurn([{id:'pid',name:'mcp_fixture_echo',arguments:{text:'pid'}}]), textTurn('done'),
  ]);
  const server = createChatServer({dataDir:dir,provider,mode:'demo',restrictedMode:false});
  t.after(async () => { await server.shutdown(); await rm(dir,{recursive:true,force:true}); });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const port = (server.address() as {port:number}).port;
  const {proc,send,next,prompt} = await client(t,port);
  const mcpServers = [{name:'fixture',type:'stdio',command:process.execPath,args:[resolve('test/fixtures/mcp-server.mjs')]}];
  send(2,'session/new',{cwd:resolve('.'),mcpServers});
  const {sessionId} = (await next()).result;
  prompt(3,sessionId);
  let pid = 0;
  for (;;) {
    const event = await next();
    if (event.id === 3) { assert.equal(event.result.stopReason,'end_turn'); break; }
    const {update} = event.params;
    if (update.toolCallId === 'pid' && update.status === 'completed') {
      pid = Number(JSON.parse(update.rawOutput).content[0].text);
    }
  }
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  assert.equal(process.kill(pid,0),true);
  if (exit === 'delete') {
    const deleted = await fetch(`http://127.0.0.1:${port}/api/sessions/${sessionId}`,{method:'DELETE'});
    assert.equal(deleted.status,200);
    await deleted.body?.cancel();
  } else {
    const exited = once(proc,'exit');
    if (exit === 'EOF') proc.stdin.end();
    else proc.kill('SIGKILL');
    const [code] = await exited;
    if (exit === 'EOF') assert.equal(code,0);
  }
  const alive = () => {
    try { return process.kill(pid,0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error; }
  };
  for (let i = 0; i < 100 && alive(); i++) await delay(20);
  assert.equal(alive(),false);
});

test('ACP maps a deleted mounted session to unknown when changing models', {timeout:15000}, async t => {
  const {send,next,prompt,sessionRoots,chatBodies} = await fixture(t);
  send(2,'session/new',{cwd:resolve('.')});
  const {sessionId} = (await next()).result;
  sessionRoots.delete(sessionId);
  send(3,'session/set_model',{sessionId,modelId:'m-other'});
  const missing = (await next()).error;
  assert.equal(missing.code,-32002);
  assert.deepEqual(missing.data,{sessionId});
  prompt(4,sessionId);
  assert.equal((await next()).error.code,-32002);
  assert.deepEqual(chatBodies,[]);
});

test('legacy ACP cancel checks that an idle session still exists', {timeout:15000}, async t => {
  const {send,next,sessionRoots} = await fixture(t);
  send(2,'session/new',{cwd:resolve('.')});
  const {sessionId} = (await next()).result;
  send(3,'session/cancel',{sessionId});
  assert.deepEqual((await next()).result,{});
  sessionRoots.delete(sessionId);
  send(4,'session/cancel',{sessionId});
  const {error} = await next();
  assert.equal(error.code,-32002);
  assert.deepEqual(error.data,{sessionId});
});

test('ACP rejects unsupported system prompts on new and resume', {timeout:15000}, async t => {
  const {send,next,roots} = await fixture(t);
  const cwd = resolve('.');
  const systemPrompt = {mode:'append',content:[{type:'text',text:'custom instructions'}]};
  send(2,'session/new',{cwd,systemPrompt});
  assert.equal((await next()).error.code,-32602);
  assert.deepEqual(roots,[]);
  send(3,'session/new',{cwd});
  const {sessionId} = (await next()).result;
  send(4,'session/resume',{cwd,sessionId,systemPrompt});
  assert.equal((await next()).error.code,-32602);
});

for (const outcome of ['retryable persistence', 'a lost save', 'an interrupted run']) test(`ACP resume exposes ${outcome} after daemon restart`, {timeout:15000}, async t => {
  const recoverable = outcome === 'retryable persistence';
  const dir = await mkdtemp(join(tmpdir(),'long-acp-recovery-'));
  const cwd = await realpath(resolve('.'));
  const journal = join(dir,'runtime-safety');
  const store = new SessionStore(dir);
  const registry = new PathWorkspaceRegistry(dir);
  await registry.load([cwd]);
  const record = await store.create(registry.projectId(registry.list().find(workspace => workspace.path === cwd)!.id)!,'ACP','mock',cwd);
  const sessionId = record.id;
  const runId = 'previous-run';
  await mkdir(journal);
  const reason = outcome === 'an interrupted run' ? 'running' : 'save-failed';
  await writeFile(join(journal,`${sessionId}.json`),JSON.stringify({sessionId,runId,reason}));
  if (recoverable) await writeFile(join(journal,`${sessionId}.snapshot`),JSON.stringify({runId,session:record}));
  const provider = new MockProvider([textTurn('continued')]);
  const server = createChatServer({dataDir:dir,workspace:cwd,mode:'demo',model:'mock',provider});
  t.after(async () => { await server.shutdown(); await rm(dir,{recursive:true,force:true}); });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const port = (server.address() as {port:number}).port;
  const {send,next,prompt} = await client(t,port,!recoverable);
  send(2,'session/resume',{sessionId,cwd});
  const notice = await next();
  assert.ifError(notice.error);
  const {update} = notice.params;
  assert.equal(update.sessionUpdate,recoverable ? 'agent_message_chunk' : 'notice');
  assert.match(recoverable ? update.content.text : update.title,/verify the previous operations/);
  const resumed = await next();
  assert.ifError(resumed.error);
  const recovery = resumed.result._meta.long;
  if (recoverable) {
    assert.equal(recovery.blockedRun.runId,runId);
    assert.equal(recovery.blockedRun.recoveryAction,'retry-save');
    prompt(3,sessionId);
    const {error} = await next();
    assert.match(error.message,/Retry saving in Long Chat/);
    assert.equal(error.data.blockedRun.runId,runId);
    assert.equal(provider.callCount,0);
    const saved = await fetch(`http://127.0.0.1:${port}/api/runs/retry-save`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId,runId})});
    assert.equal(saved.status,200);
    await saved.body?.cancel();
  } else assert.match(recovery.recoveryWarning,/no usable recovery snapshot/);
  prompt(4,sessionId);
  assert.equal((await next()).params.update.content.text,'continued');
  assert.equal((await next()).result.stopReason,'end_turn');
});

test('the ACP admission ID only cancels the run started by that request', {timeout:15000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'long-acp-admission-'));
  let entered!: () => void;
  const modelStarted = new Promise<void>(resolve => { entered = resolve; });
  const provider = new MockProvider([async ({signal}) => {
    entered();
    if (!signal?.aborted) await once(signal!, 'abort');
    return textTurn('cancelled');
  }, textTurn('next')]);
  const server = createChatServer({dataDir:dir,provider,mode:'demo'});
  t.after(async () => { await server.shutdown(); await rm(dir,{recursive:true,force:true}); });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const port = (server.address() as {port:number}).port;
  const {send,next} = await client(t,port);
  send(2,'session/new',{cwd:resolve('.')});
  const {sessionId} = (await next()).result;
  const post = (path: string, body: object) => fetch(`http://127.0.0.1:${port}/api/${path}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const response = await post('chat',{sessionId,message:'first',cancelOnDisconnect:true,cancelBeforeRun:true,mcpServers:[]});
  assert.equal(response.status,200);
  const chunks = createInterface({input:Readable.fromWeb(response.body! as Parameters<typeof Readable.fromWeb>[0])});
  const lines = chunks[Symbol.asyncIterator]();
  const event = async () => {
    for (;;) {
      const line = await lines.next();
      assert.ok(!line.done);
      if (line.value.startsWith('data: ')) return JSON.parse(line.value.slice(6));
    }
  };
  const pending = await event();
  assert.equal(pending.type,'run-pending');
  const active = await event();
  assert.equal(active.type,'run-start');
  await modelStarted;
  const cancel = await post('runs/cancel',{sessionId,admissionId:pending.admissionId});
  assert.equal(cancel.status,202);
  assert.equal((await cancel.json()).runId,active.runId);
  for (;;) {
    const item = await event();
    if (item.type === 'done') { assert.equal(item.result.aborted,true); break; }
  }
  while (!(await lines.next()).done) { /* drain through persistence */ }
  const stale = await post('runs/cancel',{sessionId,admissionId:pending.admissionId});
  assert.equal(stale.status,409);
  await stale.body?.cancel();
  const following = await post('chat',{sessionId,message:'next'});
  assert.equal(following.status,200);
  assert.match(await following.text(),/"type":"text-delta",[^\n]*"text":"next"/);
});

test('killing an ACP process cancels only its run on the shared server', {timeout: 20000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'long-acp-kill-'));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const provider = new MockProvider([async () => { await gate; return textTurn('survived'); }],{whenExhausted:'repeat-last'});
  const server = createChatServer({dataDir:dir, provider, mode:'demo'});
  t.after(async () => { release(); await server.shutdown(); await rm(dir,{recursive:true,force:true}); });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const sessions = await Promise.all([resolve('.'),resolve('test')].map(async cwd => {
    const c = await client(t,address.port); c.send(2,'session/new',{cwd,mcpServers:[]});
    const id = (await c.next()).result.sessionId;
    c.prompt(3,id);
    const status = async () => (await fetch(`http://127.0.0.1:${address.port}/api/sessions/${id}`)).json();
    for (let i=0;i<200 && !(await status()).activeRun;i++) await delay(20);
    assert.ok((await status()).activeRun);
    return {...c,status};
  }));
  const killed = sessions[0]!, survivor = sessions[1]!;
  const closed = once(killed.proc,'close'); killed.proc.kill('SIGKILL'); await closed;
  for (let i=0;i<150;i++) { const run=(await killed.status()).activeRun; if (!run || run.cancelling) break; await delay(20); }
  assert.notEqual((await killed.status()).activeRun?.cancelling,false,'backend received cancellation');
  assert.equal((await survivor.status()).activeRun.cancelling,false);
  release();
  let reply; do { reply = await survivor.next(); } while (reply.id !== 3);
  assert.equal(reply.result.stopReason,'end_turn');
  for (let i=0;i<150 && (await killed.status()).activeRun;i++) await delay(20);
  assert.equal((await killed.status()).runs.at(-1).aborted,true);
});

test('resource links reach chat in prompt order as references', {timeout: 15000}, async t => {
  const {send,next,streams} = await fixture(t);
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[]}); const sessionId = (await next()).result.sessionId;
  send(3,'session/prompt',{sessionId,prompt:[{type:'resource_link',name:'broken'}]});
  assert.equal((await next()).error.code,-32602);
  send(4,'session/prompt',{sessionId,prompt:[{type:'text',text:'Compare'},
    {type:'resource_link',name:'my file',uri:'file:///workspace/my%20file'},
    {type:'text',text:'with'}, {type:'resource_link',name:'remote',uri:'https://example.invalid/ref'}]});
  assert.equal((await next()).params?.update.content.text,'Compare\nmy file: file:///workspace/my%20file\nwith\nremote: https://example.invalid/ref');
  streams.get(sessionId)!.end('data: {"type":"done","result":{}}\n\n');
  assert.equal((await next()).result.stopReason,'end_turn');
});

test('official ACP client receives real tool inputs, locations and paired results despite reused IDs', {timeout: 20000}, async t => {
  const cwd = resolve('test');
  const dir = await mkdtemp(join(tmpdir(), 'long-acp-tools-'));
  const alias = join(dir, 'workspace-link');
  await symlink(cwd, alias, 'junction');
  const args = { path: 'acp.test.ts', offset: 2, limit: 1 };
  const read = { name: 'read', arguments: args };
  const provider = new MockProvider([
    toolCallTurn([read, {id:'call_0',name:'stat',arguments:{path:join(cwd,'acp.test.ts')}}]),
    toolCallTurn([read]), textTurn('first', {reasoning:'not a user-facing message',usage:{inputTokens:20}}),
    toolCallTurn([read]), textTurn('second'),
    toolCallTurn([read]), textTurn('resumed'),
  ]);
  const server = createChatServer({dataDir:dir, workspace:cwd, provider, mode:'demo', profile:'read', restrictedMode:true});
  t.after(async () => { await server.shutdown(); await rm(dir,{recursive:true,force:true}); });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const { agent, updates } = sdkClient(t, address.port);
  await agent.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
  const session = methods.agent.session;
  const { sessionId } = await agent.request(session.new, { cwd: alias, mcpServers: [] });
  for (const text of ['first', 'second', 'resumed']) {
    if (text === 'resumed') await agent.request(session.resume, { sessionId, cwd: alias });
    const result = await agent.request(session.prompt, { sessionId, prompt: [{ type:'text', text }] });
    assert.equal(result.stopReason, 'end_turn');
  }
  const events = updates.map(({update}) => update);
  const starts = events.filter(e => e.sessionUpdate === 'tool_call');
  const ends = events.filter(e => e.sessionUpdate === 'tool_call_update');
  assert.deepEqual(starts.map(e => e.name), ['read', 'stat', 'read', 'read', 'read']);
  assert.equal(new Set(starts.map(e => e.toolCallId)).size, 5);
  assert.deepEqual(ends.map(e => e.toolCallId), starts.map(e => e.toolCallId));
  assert.deepEqual(starts[0]!.rawInput, args);
  assert.deepEqual(starts.map(e => e.locations), [
    [{ path: join(cwd, args.path), line: 2 }], [{ path: join(cwd,args.path) }],
    [{ path: join(cwd, args.path), line: 2 }], [{ path: join(cwd,args.path), line: 2 }],
    [{ path: join(cwd, args.path), line: 2 }],
  ]);
  assert.ok(starts.every(e => e.kind === 'read' && e.status === 'in_progress'));
  assert.ok(ends.every(e => e.status === 'completed'));
  const output = ends[0]!.rawOutput;
  assert.ok(typeof output === 'string' && output.includes('node:child_process'));
  assert.deepEqual(ends[0]!.content, [{ type: 'content', content: { type: 'text', text: output } }]);
  assert.deepEqual(events.filter(e => !e.sessionUpdate.startsWith('tool_call')).map(e => e.sessionUpdate),
    ['agent_message_chunk', 'agent_message_chunk', 'agent_message_chunk']);
});

test('tool results update known calls and introduce skipped calls in their terminal state', {timeout:15000}, async t => {
  const call = {id:'a',name:'read'}, skipped = {id:'b',name:'write'};
  const events = [{type:'tool-call',call}, {type:'tool-result',result:{call,content:'ok',isError:false}},
    {type:'tool-result',result:{call:skipped,content:'Not executed',isError:true}}, {type:'done',result:{}}];
  const {send,next,prompt} = await fixture(t,res=>res.end(events.map(e=>`data: ${JSON.stringify(e)}\n\n`).join('')));
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[]}); prompt(3,(await next()).result.sessionId);
  const updates=[]; for(let i=0;i<3;i++) updates.push((await next()).params.update);
  assert.deepEqual(updates.map(u=>[u.sessionUpdate,u.toolCallId,u.status]),[
    ['tool_call','a','in_progress'],['tool_call_update','a','completed'],['tool_call','b','failed']]);
  assert.equal(updates[2].title,'write'); assert.equal(updates[2].content[0].content.text,'Not executed');
  assert.equal(updates[2].kind,'edit'); assert.equal(updates[2].rawOutput,'Not executed');
  assert.equal((await next()).result.stopReason,'end_turn');
});

test('ACP maps tool targets only for workspace tools and keeps execution diagnostics', {timeout:15000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'long-acp-paths-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = await mkdtemp(join(root, 'workspace-'));
  await symlink(await mkdtemp(join(root, 'outside-')), join(cwd, 'link'), 'junction');
  const calls = [
    {id:'move',name:'move',arguments:{from:'a',to:'b'}},
    {id:'outer',name:'delete',arguments:{path:'../a'}},
    {id:'mcp',name:'mcp_local_read',arguments:{path:'a'}},
    {id:'invalid',name:'search',arguments:{},rawArguments:'{"pattern":',argumentError:'invalid'},
    {id:'run',name:'bash',arguments:{command:'example'}},
    {id:'link',name:'write',arguments:{path:'link/new.txt'}},
  ];
  const results = calls.map(call => ({type:'tool-result',result:{call,content:'external message',isError:true,
    durationMs:12, ...(call.id === 'run' && {outcomeUnknown:true,diagnostic:{kind:'timeout',milliseconds:12}})}}));
  const {send,next,prompt} = await fixture(t,res=>res.end(sse(...results,{type:'done',result:{}})));
  send(2,'session/new',{cwd}); prompt(3,(await next()).result.sessionId);
  const updates = []; for (const _ of calls) updates.push((await next()).params.update);
  assert.deepEqual(updates.map(u=>u.kind), ['move','delete','other','search','execute','edit']);
  assert.deepEqual(updates[0].locations,[{path:join(cwd,'a')},{path:join(cwd,'b')}]);
  assert.ok(updates.slice(1).every(u=>!u.locations?.length));
  assert.equal(updates[3].rawInput,calls[3]!.rawArguments);
  assert.equal(updates[4].rawOutput,'external message');
  assert.deepEqual(updates[4]._meta.long,{durationMs:12,outcomeUnknown:true,diagnostic:{kind:'timeout',milliseconds:12}});
  assert.equal((await next()).result.stopReason,'end_turn');
});

test('ACP omits HTTP request inputs and bounds oversized tool parameters', {timeout:15000}, async t => {
  const responseBody = 'External body including https://example.invalid/?preserve=value#fragment';
  const upstream = createServer((req, res) => {
    assert.equal(req.url, '/resource?key=private-query');
    res.setHeader('x-test', 'preserved');
    res.end(responseBody);
  });
  upstream.listen(0,'127.0.0.1'); await once(upstream,'listening');
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const address = upstream.address(); assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/resource`;
  const call = {id:'http',name:'http_request',arguments:{url:`${url}?key=private-query#private-fragment`,
    headers:{Authorization:'private-header'},body:'private-body'}};
  const malformed = {id:'bad',name:'http_request',arguments:{},rawArguments:'{"body":"private-partial',
    argumentError:'Invalid JSON: private-partial',argumentDiagnostic:{errorKey:'feedback.argumentJson',
      errorOptions:{reason:'private-parser',arguments:'private-partial'}}};
  const cancelled = {...malformed,id:'cancelled'};
  const registry = new ToolRegistry(createAtomicTools());
  const locale = createLocale();
  const failures: object[] = [];
  const invalidArgs: JsonObject[] = [
    {url:'bad-url?key=private-url'}, {url:'private-scheme://example.invalid'},
    {url:'https://user:private-password@example.invalid/'},
    {url:'https://example.invalid/',headers:{'X-Test':'private-header\ninvalid'}},
    {url:'https://example.invalid/','private-field':true},
    {url:'https://example.invalid/',headers:{'private-header-name':123}},
  ];
  const invalidInputs = invalidArgs.map((args,i)=>({...call,id:`invalid-${i}`,arguments:args,rawArguments:JSON.stringify(args)}));
  for (const language of ['en','zh-CN']) {
    locale.setLocale(language);
    for (const bad of [malformed, ...invalidInputs, cancelled]) {
      const signal = bad === cancelled ? AbortSignal.abort() : new AbortController().signal;
      const result = await registry.execute(bad,{toolCallId:bad.id,signal,messages:[],translate:(key,opts)=>locale.t(key,opts)});
      assert.equal(result.isError,true);
      assert.doesNotMatch(result.content,/private-/);
      failures.push({type:'tool-call',call:bad},{type:'tool-result',result});
    }
  }
  const result = await registry.execute({...call,rawArguments:JSON.stringify(call.arguments)},
    {toolCallId:call.id,messages:[],signal:new AbortController().signal});
  assert.equal(result.isError,false);
  const large = {id:'large',name:'write',arguments:{path:'example',content:'x'.repeat(100_000)}};
  const {send,next,prompt} = await fixture(t,res=>res.end(sse(
    {type:'tool-call',call}, {type:'tool-result',result},
    ...failures,
    {type:'tool-call',call:{...large,rawArguments:JSON.stringify(large.arguments)}},
    {type:'tool-result',result:{call:large,content:'skipped',isError:true}}, {type:'done',result:{}})));
  send(2,'session/new',{cwd:resolve('.')}); prompt(3,(await next()).result.sessionId);
  const http = [];
  for (let i=0; i<2+failures.length; i++) http.push((await next()).params.update);
  assert.ok(http.every(event => !('rawInput' in event)));
  assert.doesNotMatch(JSON.stringify(http),/private-/);
  assert.equal(http[0].kind,'fetch');
  const output = JSON.parse(http[1].rawOutput);
  assert.equal(output.url,url);
  assert.equal(output.body,responseBody);
  assert.equal(output.headers['x-test'],'preserved');
  assert.equal(http[1].content[0].content.text,http[1].rawOutput);
  const errors = http.slice(2).filter(event=>event.sessionUpdate==='tool_call_update');
  assert.ok(errors.every(event=>event.status==='failed' && event.content[0].content.text===event.rawOutput));
  assert.deepEqual(errors.map(event=>event.rawOutput),[
    'The http_request arguments are not valid JSON. The request was not sent.',
    'Tool “http_request” failed: Invalid HTTP URL.',
    'Tool “http_request” failed: Only HTTP and HTTPS URLs are supported.',
    'Tool “http_request” failed: HTTP URLs must not contain credentials.',
    'Tool “http_request” failed: Invalid HTTP request headers.',
    'The http_request arguments do not match the tool schema. The request was not sent.',
    'The http_request arguments do not match the tool schema. The request was not sent.',
    'Not executed: the run was aborted.',
    'http_request 的参数不是有效的 JSON，未发送请求。',
    '工具「http_request」失败：HTTP URL 无效。',
    '工具「http_request」失败：只支持 HTTP 或 HTTPS URL。',
    '工具「http_request」失败：HTTP URL 不得包含用户名或密码。',
    '工具「http_request」失败：HTTP 请求头无效。',
    'http_request 的参数不符合工具定义，未发送请求。',
    'http_request 的参数不符合工具定义，未发送请求。',
    '运行已取消，未执行工具。',
  ]);
  assert.equal((await next()).params.update.rawInput,`[truncated: ${JSON.stringify(large.arguments).length} characters omitted]`);
  assert.equal((await next()).params.update.status,'failed');
  assert.equal((await next()).result.stopReason,'end_turn');
});

test('unfinished tools close once before cancellation, errors and broken streams settle', {timeout:15000}, async t => {
  const {send,next,prompt,streams} = await fixture(t);
  send(2,'session/new',{cwd:resolve('.')}); const sessionId = (await next()).result.sessionId;
  for (const end of ['cancel','error','incomplete','disconnect']) {
    prompt(3,sessionId); await next();
    const stream = streams.get(sessionId)!;
    const call = {id:'a',name:'bash',arguments:{command:'example'}};
    stream.write(sse({type:'tool-call',call},{type:'tool-call',call},{type:'tool-result',result:{call,content:'ok',isError:false}}));
    const first = (await next()).params.update;
    const second = (await next()).params.update;
    assert.notEqual(first.toolCallId,second.toolCallId);
    const completed = (await next()).params.update;
    assert.equal(completed.toolCallId,first.toolCallId); assert.equal(completed.status,'completed');
    if (end === 'cancel') send(4,'session/cancel',{sessionId});
    else if (end === 'disconnect') stream.destroy();
    else stream.end(end === 'error' ? sse({type:'error',detail:'external failure'}) : '');
    let terminal = await next();
    const acknowledged = terminal.id === 4;
    if (acknowledged) { assert.deepEqual(terminal.result,{}); terminal = await next(); }
    assert.equal(terminal.params.update.toolCallId,second.toolCallId);
    assert.equal(terminal.params.update.status,'failed');
    assert.equal(terminal.params.update._meta.long.outcomeUnknown,true);
    const reply = await next();
    if (end === 'cancel') {
      const other = acknowledged ? undefined : await next();
      const promptResult = reply.id === 3 ? reply : other;
      assert.equal(promptResult.result.stopReason,'cancelled');
      if (!acknowledged) assert.deepEqual((reply.id === 4 ? reply : other).result,{});
    } else {
      assert.equal(reply.error.code,-32603);
      if (end === 'error') assert.match(reply.error.message,/external failure/);
      if (end === 'incomplete') assert.match(reply.error.message,/without completion/);
    }
  }
});

test('ACP negotiates native compaction lifecycle without duplicate tool calls', {timeout:15000}, async t => {
  const outcomes = ['completed','cancelled','failed'];
  let index = 0;
  const {port} = await chatFixture(t,res=>{
    const outcome = outcomes[index++];
    res.end(sse({type:'context-status',status:'start'}, {type:'context-status',status:'start',retry:1,delayMs:2000},
      ...(outcome === 'completed' ? [{type:'context-status',status:'complete'}] : []),
      ...(outcome === 'failed' ? [{type:'error',detail:'summary failed'}] : []),
      {type:'done',result:{aborted:outcome === 'cancelled'}}));
  });
  const {agent,updates} = sdkClient(t,port);
  await agent.request(methods.agent.initialize,{protocolVersion:1,clientCapabilities:{session:{compaction:{}}}});
  const session = methods.agent.session;
  const {sessionId} = await agent.request(session.new,{cwd:resolve('.'),mcpServers:[]});
  const ids = new Set<string>();
  for (const outcome of outcomes) {
    const request = agent.request(session.prompt,{sessionId,prompt:[{type:'text',text:outcome}]});
    if (outcome === 'failed') await assert.rejects(request,/summary failed/);
    else assert.equal((await request).stopReason,outcome === 'cancelled' ? 'cancelled' : 'end_turn');
    const events = updates.splice(0).map(({update})=>update);
    assert.equal(events.length,3);
    assert.ok(events.every(e=>e.sessionUpdate === 'compaction_update'));
    assert.deepEqual(events.map(e=>e.status),['in_progress','in_progress',outcome]);
    assert.deepEqual(events[1]!._meta?.long,{retry:1,delayMs:2000});
    assert.ok(events.every(e=>e.compactionId === events[0]!.compactionId));
    ids.add(events[0]!.compactionId);
    if (outcome === 'failed') assert.equal(events[2]!.error,'summary failed');
  }
  assert.equal(ids.size,3);
});

test('a new model step closes the previous unfinished compaction before starting another', {timeout:15000}, async t => {
  const {port} = await chatFixture(t,res => res.end(sse(
    {type:'step-start',step:2}, {type:'context-status',status:'start'},
    {type:'context-status',status:'start',retry:1}, {type:'step-start',step:3},
    {type:'context-status',status:'start'}, {type:'context-status',status:'complete'}, {type:'done',result:{}},
  )));
  const {agent,updates} = sdkClient(t,port);
  await agent.request(methods.agent.initialize,{protocolVersion:1,clientCapabilities:{session:{compaction:{}}}});
  const session = methods.agent.session;
  const {sessionId} = await agent.request(session.new,{cwd:resolve('.'),mcpServers:[]});
  await agent.request(session.prompt,{sessionId,prompt:[{type:'text',text:'retry'}]});
  const events = updates.map(({update})=>update).filter(e=>e.sessionUpdate === 'compaction_update');
  assert.deepEqual(events.map(e=>e.status),['in_progress','in_progress','failed','in_progress','completed']);
  assert.equal(events[0]!.compactionId,events[1]!.compactionId);
  assert.equal(events[0]!.compactionId,events[2]!.compactionId);
  assert.notEqual(events[2]!.compactionId,events[3]!.compactionId);
  assert.equal(events[3]!.compactionId,events[4]!.compactionId);
});

for (const failed of [false, true]) test(`ACP compaction progress closes on ${failed ? 'failure' : 'completion'} and ignores heartbeats`, {timeout:15000}, async t => {
  const events = [{type:'context-status',status:'start'}, {type:'context-status',status:'start',retry:1},
    ...(failed ? [{type:'error',detail:'summary failed'}] : [{type:'context-status',status:'complete'}]),
    {type:'done',result:{}}];
  const {send,next,prompt} = await fixture(t,res=>res.end(': keepalive\n\n'+events.map(e=>`data: ${JSON.stringify(e)}\n\n`).join('')));
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[]}); prompt(3,(await next()).result.sessionId);
  const start = (await next()).params.update;
  assert.equal(start.sessionUpdate,'tool_call');
  assert.equal(start.kind,'think');
  assert.equal(start.title,'Summarizing history…');
  const retry = (await next()).params.update;
  assert.equal(retry.toolCallId,start.toolCallId);
  assert.equal(retry.sessionUpdate,'tool_call_update');
  const end = (await next()).params.update;
  assert.equal(end.toolCallId,start.toolCallId);
  assert.equal(end.status,failed ? 'failed' : 'completed');
  const result = await next();
  if (failed) assert.match(result.error.message,/summary failed/);
  else assert.equal(result.result.stopReason,'end_turn');
});

test('ACP isolates concurrent compactions, cancellation and successive compaction IDs', {timeout:15000}, async t => {
  const {send,next,prompt,streams} = await fixture(t);
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[]});
  const first = (await next()).result.sessionId;
  send(3,'session/new',{cwd:resolve('.'),mcpServers:[]});
  const second = (await next()).result.sessionId;
  prompt(4,first); await next();
  prompt(5,second); await next();
  const emit = (id: string, event: object) => streams.get(id)!.write(`data: ${JSON.stringify(event)}\n\n`);
  emit(first,{type:'context-status',status:'start'});
  const a = (await next()).params;
  emit(second,{type:'context-status',status:'start'});
  const b = (await next()).params;
  assert.equal(a.sessionId,first); assert.equal(b.sessionId,second);
  assert.notEqual(a.update.toolCallId,b.update.toolCallId);
  send(undefined,'session/cancel',{sessionId:first});
  const cancelled = (await next()).params;
  assert.equal(cancelled.sessionId,first);
  assert.equal(cancelled.update.toolCallId,a.update.toolCallId);
  assert.equal(cancelled.update.status,'failed');
  assert.equal((await next()).result.stopReason,'cancelled');
  assert.equal(streams.get(second)!.writableEnded,false);
  emit(second,{type:'context-status',status:'complete'});
  assert.equal((await next()).params.update.status,'completed');
  emit(second,{type:'context-status',status:'start'});
  const again = (await next()).params.update;
  assert.notEqual(again.toolCallId,b.update.toolCallId);
  emit(second,{type:'context-status',status:'complete'});
  assert.equal((await next()).params.update.toolCallId,again.toolCallId);
  streams.get(second)!.end('data: {"type":"done","result":{}}\n\n');
  assert.equal((await next()).result.stopReason,'end_turn');
});

test('late persistence error overrides done', {timeout: 15000}, async t => {
  const {send,next,prompt} = await fixture(t, res => res.end('data: {"type":"done","result":{}}\n\ndata: {"type":"error","detail":"save failed"}\n\n'));
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[]}); const session = (await next()).result.sessionId;
  prompt(3,session); assert.match((await next()).error.message,/save failed/);
});

test('early cancel racing a finished run preserves the original result', {timeout: 15000}, async t => {
  const {send,next,prompt} = await fixture(t, res => res.end('data: {"type":"run-start","runId":"s1run"}\n\ndata: {"type":"done","result":{"finishReason":"stop"}}\n\n'),409);
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[]}); const session = (await next()).result.sessionId;
  prompt(3,session); send(undefined,'session/cancel',{sessionId:session});
  assert.deepEqual((await next()).result,{stopReason:'end_turn'});
});
