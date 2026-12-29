import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { MockProvider, textTurn } from '@long/ai';
import { createChatServer } from '../packages/host/src/chat-server.ts';
import test, { type TestContext } from 'node:test';

async function fixture(t: TestContext, onChat?: (res: ServerResponse) => void, cancelStatus = 200, model = 'm-default') {
  let count = 0;
  const roots: string[] = [];
  const sessionRoots = new Map<string, string>();
  const sessionModels = new Map<string, string>();
  const streams = new Map<string, ServerResponse>();
  const chatBodies: Record<string, any>[] = [];
  const models = model ? ['m-default', 'm-other'] : [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    switch (req.url) {
      case '/api/info': res.end(JSON.stringify({ model, models })); break;
      case '/api/workspaces': roots.push(body.path); res.end(JSON.stringify({workspace:{id:body.path}})); break;
      case '/api/sessions': {
        const id = `s${++count}`;
        sessionRoots.set(id, body.workspaceId);
        sessionModels.set(id, model);
        res.end(JSON.stringify({session:{id,model}}));
        break;
      }
      case '/api/chat': {
        chatBodies.push(body);
        streams.set(body.sessionId, res);
        if (onChat) { onChat(res); break; }
        res.writeHead(200, {'content-type':'text/event-stream'});
        res.write(`data: ${JSON.stringify({type:'run-start',runId:body.sessionId+'run'})}\n\n`);
        res.write(`data: ${JSON.stringify({type:'text-delta',text:body.message})}\n\n`);
        break;
      }
      case '/api/runs/cancel':
        assert.equal(body.runId, body.sessionId+'run');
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
  return { ...await client(t, address.port), roots, streams, port: address.port, sessionModels, chatBodies };
}

const availableModels = [{modelId:'m-default',name:'m-default'},{modelId:'m-other',name:'m-other'}];
const modelConfigOptions = (currentValue: string) => [{
  id: 'model', name: 'Model', category: 'model', type: 'select', currentValue,
  options: [{value:'m-default',name:'m-default'},{value:'m-other',name:'m-other'}],
}];

async function client(t: TestContext, port: number) {
  const proc = spawn(process.execPath,['apps/cli/src/cli.ts','acp'],{env:{...process.env,PORT:String(port),LONG_LOCALE:'en'}});
  t.after(()=>{proc.kill();});
  const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value!);
  const send = (id: number | undefined, method: string, params: object) => proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  send(1,'initialize',{protocolVersion:1,clientCapabilities:{}});
  const initialized = await next();
  assert.equal(initialized.result.protocolVersion,1);
  const prompt = (id:number, sessionId:string) => send(id,'session/prompt',{sessionId,prompt:[{type:'text',text:sessionId}]});
  return { proc, next, send, prompt, capabilities: initialized.result.agentCapabilities };
}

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
  for (const params of [{configId:'missing',value:'m-other'}, {configId:'model',value:false}, {configId:'model',value:'m-missing'}]) {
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
  first.streams.get(sessionId)!.end('data: {"type":"done","result":{}}\n\n');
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
  assert.equal((await next()).result.stopReason,'end_turn');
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
