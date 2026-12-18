import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectMcp } from '../packages/host/src/mcp.ts';

for (const cancelled of [false, true]) test(`MCP ${cancelled ? 'cancellation' : 'timeout'} closes hanging calls and refuses reuse`, { timeout: 15000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'long-mcp-cleanup-'));
  let calls = 0, open = 0;
  let received!: () => void, closed!: () => void;
  const bothReceived = new Promise<void>(resolve => { received = resolve; });
  const bothClosed = new Promise<void>(resolve => { closed = resolve; });
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    let text = ''; for await (const chunk of req) text += chunk;
    const message = JSON.parse(text);
    if (message.method === 'tools/call') {
      calls++; open++;
      res.on('close', () => { if (--open === 0) closed(); });
      if (calls === 2) received();
      return;
    }
    if (message.id === undefined) { res.writeHead(202).end(); return; }
    const result = message.method === 'initialize'
      ? { protocolVersion: message.params.protocolVersion, serverInfo: { name: 'fixture', version: '1' }, capabilities: { tools: {} } }
      : { tools: [{ name: 'hang', inputSchema: { type: 'object' } }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  let mcp: Awaited<ReturnType<typeof connectMcp>> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const file = join(root, 'mcp.json');
    await writeFile(file, JSON.stringify({ mcpServers: { fixture: { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, timeoutMs: 1500 } } }));
    mcp = await connectMcp(file);
    const tool = mcp.tools[0]!;
    const controller = new AbortController();
    const context = { toolCallId: 'one', messages: [], signal: controller.signal };
    await Promise.race([
      (async () => {
        const first = tool.execute({}, context);
        const second = tool.execute({}, { ...context, signal: new AbortController().signal });
        await bothReceived;
        if (cancelled) controller.abort();
        for (const result of await Promise.all([first, second])) assert.equal(tool.outcomeUnknown!(result), true);
        await bothClosed;
        const rejected = await tool.execute({}, { ...context, signal: new AbortController().signal });
        assert.equal(tool.isError!(rejected), true);
        assert.equal(tool.outcomeUnknown!(rejected), false);
        assert.equal(calls, 2, 'closed client must never resend a call');
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`requests still open: ${open}`)), 8000); }),
    ]);
  } finally {
    clearTimeout(timer);
    await mcp?.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
