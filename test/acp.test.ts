import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import test from 'node:test';

test('ACP stdio routes simultaneous turns and cancels only the selected session', { timeout: 15000 }, async t => {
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
        res.writeHead(200, {'content-type':'text/event-stream'});
        res.write(`data: ${JSON.stringify({type:'run-start',runId:body.sessionId+'run'})}\n\n`);
        res.write(`data: ${JSON.stringify({type:'text-delta',text:body.message})}\n\n`);
        break;
      }
      case '/api/runs/cancel': assert.equal(body.runId, body.sessionId+'run'); streams.get(body.sessionId)!.end('data: {"type":"done","result":{"aborted":true}}\n\n'); res.end('{}'); break;
      default: res.writeHead(404); res.end('{}');
    }
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const proc = spawn(process.execPath,['examples/cli.ts','acp'],{env:{...process.env,PORT:String(address.port)}});
  t.after(()=>{proc.kill(); server.closeAllConnections(); server.close();});
  const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value!);
  const send = (id: number | undefined, method: string, params: object) => proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  send(1,'initialize',{protocolVersion:1,clientCapabilities:{}}); assert.equal((await next()).result.protocolVersion,1);
  proc.stdin.write('{\n'); assert.equal((await next()).error.code,-32700);
  for(const [id,cwd] of [[2,resolve('.')],[3,resolve('test')]] as const){send(id,'session/new',{cwd,mcpServers:[]}); assert.equal((await next()).result.sessionId,`s${id-1}`);}
  assert.deepEqual(roots,[resolve('.'),resolve('test')]);
  const prompt = (id:number, sessionId:string) => send(id,'session/prompt',{sessionId,prompt:[{type:'text',text:sessionId}]});
  prompt(4,'foreign'); assert.ok((await next()).error);
  prompt(5,'s1'); prompt(6,'s2'); send(undefined,'session/cancel',{sessionId:'s1'});
  const texts = new Map(); let cancelled = false;
  while(texts.size<2 || !cancelled){const msg=await next(); if(msg.id===5){assert.equal(msg.result.stopReason,'cancelled'); cancelled=true;} else {assert.equal(msg.method,'session/update');texts.set(msg.params.sessionId,msg.params.update.content.text);} }
  assert.deepEqual(Object.fromEntries(texts),{s1:'s1',s2:'s2'});
  prompt(7,'s2'); assert.ok((await next()).error);
  streams.get('s2')!.end('data: {"type":"done","result":{}}\n\n'); assert.equal((await next()).result.stopReason,'end_turn');
  proc.stdin.end(); assert.equal((await once(proc,'exit'))[0],0);
});
