import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer, get, type ServerResponse } from 'node:http';
import { startSseHeartbeat } from '../packages/host/src/sse-heartbeat.ts';

// Real sockets, with an accelerated idle timeout: the control must time out,
// while transport comments keep the otherwise identical stream alive.
for (const heartbeat of [false, true]) test(`HTTP idle timeout with heartbeat=${heartbeat}`, {timeout:10000}, async t => {
  const server = createServer((_req, res) => {
    res.writeHead(200, {'content-type':'text/event-stream'});
    res.write('data: start\n\n');
    if (heartbeat) startSseHeartbeat(res, 30);
    const end = setTimeout(() => res.end('data: done\n\n'), 1500);
    res.once('close', () => clearTimeout(end));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const result = await new Promise<string>((resolve, reject) => {
    const req = get(`http://127.0.0.1:${address.port}`, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve(text));
      res.on('error', reject);
    });
    req.setTimeout(600, () => { resolve('idle-timeout'); req.destroy(); });
    req.on('error', reject);
  });
  if (heartbeat) {
    assert.match(result, /: keepalive/);
    assert.match(result, /data: done/);
  } else assert.equal(result,'idle-timeout');
});

for (const terminal of ['close', 'finish']) test(`SSE heartbeat stops on ${terminal} and respects backpressure`, t => {
  t.mock.timers.enable({apis:['setInterval']});
  const chunks: string[] = [];
  const response = Object.assign(new EventEmitter(), {
    destroyed:false, writableEnded:false, writableNeedDrain:false,
    write(chunk: string) { chunks.push(chunk); return true; },
  });
  startSseHeartbeat(response as unknown as ServerResponse, 100);
  t.mock.timers.tick(100);
  assert.deepEqual(chunks,[': keepalive\n\n']);
  response.writableNeedDrain = true;
  t.mock.timers.tick(100);
  assert.equal(chunks.length,1);
  response.writableNeedDrain = false;
  t.mock.timers.tick(100);
  assert.equal(chunks.length,2);
  response.emit(terminal);
  t.mock.timers.tick(1000);
  assert.equal(chunks.length,2);
  assert.equal(response.listenerCount('close'),0);
  assert.equal(response.listenerCount('finish'),0);
});
