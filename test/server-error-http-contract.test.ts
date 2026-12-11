import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatServer } from '../examples/chat-server.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

test('HTTP error bodies carry rendered text plus retranslation metadata', async () => {
 const dataDir = await mkdtemp(join(tmpdir(), 'long-error-contract-'));
 const server = createChatServer({ dataDir, mode: 'demo' });
 try {
  await server.ready;
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (locale: string) => fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-long-locale': locale }, body: JSON.stringify({ sessionId: 'missing', message: 'x' }) });
  const english = await (await request('en')).json();
  assert.equal(english.error, 'session not found.');
  assert.equal(english.errorKey, 'server.sessionNotFound');
  assert.deepEqual(english.errorOptions, {});
  const chinese = await (await request('zh-CN')).json();
  assert.equal(chinese.error, '找不到会话。');
  assert.equal(chinese.errorKey, 'server.sessionNotFound');
 } finally {
  await server.shutdown();
  await rm(dataDir, { recursive: true, force: true });
 }
});
