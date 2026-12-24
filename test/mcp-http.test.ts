import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { connectMcp, connectAcpMcp } from '../packages/host/src/mcp.ts';

test('MCP Streamable HTTP initializes and calls tools with configured headers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'long-mcp-http-'));
  const protocol = new Server({ name: 'http-fixture', version: '1' }, { capabilities: { tools: {} } });
  protocol.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'ping', inputSchema: { type: 'object' } }] }));
  protocol.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: 'text', text: 'pong' }] }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID });
  await protocol.connect(transport);
  let authorized = 0;
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer fixture') { res.writeHead(401).end(); return; }
    authorized++;
    void transport.handleRequest(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  let mcp: Awaited<ReturnType<typeof connectMcp>> | undefined;
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const path = join(root, 'mcp.json');
    await writeFile(path, JSON.stringify({ mcpServers: { remote: { url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: 'Bearer fixture' } } } }));
    mcp = await connectMcp(path);
    const result = await mcp.tools[0]!.execute({}, { toolCallId: 'test', signal: new AbortController().signal, messages: [] });
    assert.match(JSON.stringify(result), /pong/);
    assert.ok(authorized >= 3);
  } finally {
    await mcp?.close(); await protocol.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('ACP HTTP MCP server config accepts literal header pairs and executes tools', async () => {
  const protocol = new Server({ name: 'acp-http-fixture', version: '1' }, { capabilities: { tools: {} } });
  protocol.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'ping', inputSchema: { type: 'object' } }] }));
  protocol.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: 'text', text: 'acp-pong' }] }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID });
  await protocol.connect(transport);
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer ${literal-acp-secret}') { res.writeHead(401).end(); return; }
    void transport.handleRequest(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  let mcp: Awaited<ReturnType<typeof connectAcpMcp>> | undefined;
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as { port: number }).port;
    mcp = await connectAcpMcp([{
      name: 'paseo', type: 'http', url: `http://127.0.0.1:${port}/mcp`,
      headers: [{ name: 'Authorization', value: 'Bearer ${literal-acp-secret}' }],
    }]);
    assert.equal(mcp.tools[0]!.name, 'mcp_paseo_ping');
    const result = await mcp.tools[0]!.execute({}, { toolCallId: 'test', signal: new AbortController().signal, messages: [] });
    assert.match(JSON.stringify(result), /acp-pong/);
  } finally {
    await mcp?.close(); await protocol.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
