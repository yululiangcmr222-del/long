import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createChatServer } from '../packages/host/src/chat-server.ts';

test('HTTP errors honor each request locale, including concurrent requests', async () => {
 const dataDir = await mkdtemp(join(tmpdir(), 'long-locale-http-'));
 const server = createChatServer({ dataDir, mode: 'demo' });
 try {
  await server.ready;
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const results = await Promise.all(['en', 'zh-CN', 'invalid'].map(async locale => {
   const response = await fetch(`${base}/api/workspace-files?workspaceId=missing`, { headers: { 'x-long-locale': locale } });
   assert.equal(response.status, 404);
   return (await response.json()).error;
  }));
  assert.deepEqual(results, ['Workspace does not exist.', '工作区不存在。', '工作区不存在。']);
 } finally {
  await server.shutdown();
  await rm(dataDir, { recursive: true, force: true });
 }
});
