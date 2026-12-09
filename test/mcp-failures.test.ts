import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { connectMcp } from '../examples/mcp.ts';

test('MCP bounds empty pagination and never forwards private stderr in failure diagnostics', async () => {
  const root = await mkdtemp(join(tmpdir(), 'long-mcp-fail-'));
  let mcp: Awaited<ReturnType<typeof connectMcp>> | undefined;
  try {
    const config = join(root, 'mcp.json');
    const args = [resolve('test/fixtures/mcp-server.mjs')];
    await writeFile(config, JSON.stringify({ mcpServers: { endless: { command: process.execPath, args: [...args, '--endless'], timeoutMs: 5000 } } }));
    await assert.rejects(connectMcp(config), /endless.*page\/time limit/);
    await writeFile(config, JSON.stringify({ mcpServers: { crashing: { command: process.execPath, args, env: { LONG_MCP_TEST_SECRET: 'private-credential-123' } } } }));
    mcp = await connectMcp(config);
    const result = await mcp.tools[0]!.execute({ text: 'crash' }, { toolCallId: 'test', signal: new AbortController().signal, messages: [] });
    assert.equal(mcp.tools[0]!.outcomeUnknown!(result), true);
    assert.match(JSON.stringify(result), /Diagnostic:/);
    assert.doesNotMatch(JSON.stringify(result), /private-credential-123|customer-private-record-92837/);
  } finally { await mcp?.close(); await rm(root, { recursive: true, force: true }); }
});
