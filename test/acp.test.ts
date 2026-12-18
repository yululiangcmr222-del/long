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

async function fixture(t: TestContext, onChat?: (res: ServerResponse) => void, cancelStatus = 200) {
  let count = 0;
  const roots: string[] = [];
  const streams = new Map<string, ServerResponse>();
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    switch (req.url) {
      case '/api/workspaces': roots.push(body.path); res.end(JSON.stringify({workspace:{id:body.path}})); break;
      case '/api/sessions': res.end(JSON.stringify({session:{id:`s${++count}`}})); break;
      case '/api/chat': {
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
      default: res.writeHead(404); res.end('{}');
    }
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  t.after(()=>{server.closeAllConnections(); server.close();});
  return { ...await client(t, address.port), roots, streams };
}

async function client(t: TestContext, port: number) {
  const proc = spawn(process.execPath,['apps/cli/src/cli.ts','acp'],{env:{...process.env,PORT:String(port)}});
  t.after(()=>{proc.kill();});
  const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value!);
  const send = (id: number | undefined, method: string, params: object) => proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  send(1,'initialize',{protocolVersion:1,clientCapabilities:{}}); assert.equal((await next()).result.protocolVersion,1);
  const prompt = (id:number, sessionId:string) => send(id,'session/prompt',{sessionId,prompt:[{type:'text',text:sessionId}]});
  return { proc, next, send, prompt };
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
  assert.deepEqual(await next(), {jsonrpc:'2.0',id:'valid',result:{sessionId:'s1'}});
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

test('client-provided MCP servers are diagnosed without breaking session creation', {timeout: 15000}, async t => {
  const {proc, send, next} = await fixture(t);
  let diagnostics = ''; proc.stderr.on('data', chunk => { diagnostics += chunk; });
  send(2,'session/new',{cwd:resolve('.'),mcpServers:[{name:'client-tool',command:'example',args:[],env:[]}]});
  assert.ok((await next()).result.sessionId);
  proc.stdin.end(); await once(proc,'close');
  assert.match(diagnostics,/MCP.*not.*forwarded/i);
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
