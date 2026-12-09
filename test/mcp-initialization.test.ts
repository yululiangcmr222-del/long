import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectMcp } from '../examples/mcp.ts';

test('initialization deadline aborts an unanswered initialized notification', async () => {
  const root = await mkdtemp(join(tmpdir(), 'long-init-'));
  let notified = false;
  let closed!: () => void;
  const disconnected = new Promise<void>(resolve => { closed = resolve; });
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    let text = ''; for await (const chunk of req) text += chunk;
    const message = JSON.parse(text);
    if (message.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, serverInfo: { name: 'fixture', version: '1' }, capabilities: { tools: {} } } }));
    } else if (message.method === 'notifications/initialized') {
      notified = true; res.on('close', closed);
    } else res.writeHead(500).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const config = join(root, 'mcp.json');
    await writeFile(config, JSON.stringify({ mcpServers: { hanging: { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, timeoutMs: 1500 } } }));
    await Promise.race([
      (async () => {
        await assert.rejects(connectMcp(config), /hanging initialization failed/);
        assert.equal(notified, true);
        await disconnected;
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Initialization failed to abort its request')), 10000); }),
    ]);
  } finally {
    clearTimeout(timer); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
