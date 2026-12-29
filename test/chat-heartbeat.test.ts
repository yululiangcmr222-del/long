import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent, type Dispatcher } from 'undici';
import { MockProvider, textTurn } from '@long/ai';
import { createChatServer } from '../packages/host/src/chat-server.ts';

// Keep the production 15s heartbeat interval. An idle provider emits nothing
// for 36s: fetch must survive its 25s body timeout via the actual /api/chat route.
test('chat route heartbeats keep native fetch alive during a silent provider', {timeout:60000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'long-chat-heartbeat-'));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const provider = new MockProvider([async () => { await gate; return textTurn('finished'); }]);
  const server = createChatServer({dataDir:dir,provider,mode:'demo'});
  const agent = new Agent();
  t.after(async () => {
    release();
    await agent.destroy();
    await server.shutdown();
    await rm(dir,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api`;
  const {workspaces} = await (await fetch(`${base}/workspaces`)).json();
  const {session} = await (await fetch(`${base}/sessions`,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({workspaceId:workspaces[0].id}),
  })).json();
  assert.ok(session?.id);
  const dispatcher = {
    dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) {
      return agent.dispatch({...options,bodyTimeout:25_000},handler);
    },
  };
  const response = await fetch(`${base}/chat`,{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({sessionId:session.id,message:'wait',cancelOnDisconnect:true}),
    dispatcher,
  } as RequestInit & {dispatcher: typeof dispatcher});
  assert.equal(response.status,200);
  const timer = setTimeout(release,36_000);
  t.after(() => clearTimeout(timer));
  const stream = await response.text();
  assert.ok((stream.match(/: keepalive/g) ?? []).length >= 2);
  const events = stream.split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6)));
  assert.ok(events.some(e=>e.type==='text-delta' && e.text==='finished'));
  const done = events.find(e=>e.type==='done');
  assert.ok(done); assert.ok(!done.result.aborted);
  const saved = await (await fetch(`${base}/sessions/${session.id}`)).json();
  assert.ok(!JSON.stringify(saved).includes(': keepalive'));
});
