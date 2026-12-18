import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatServer } from '../packages/host/src/chat-server.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

test('HTTP errors render in request language without retranslation metadata', async () => {
 const dataDir = await mkdtemp(join(tmpdir(), 'long-error-contract-'));
 const server = createChatServer({ dataDir, mode: 'demo' });
 try {
  await server.ready;
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (locale: string) => fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-long-locale': locale }, body: JSON.stringify({ sessionId: 'missing', message: 'x' }) });
  const english = await (await request('en')).json();
  assert.equal(english.error, 'session not found.');
  assert.equal(english.errorKey, undefined);
  assert.equal(english.errorOptions, undefined);
  const chinese = await (await request('zh-CN')).json();
  assert.equal(chinese.error, '找不到会话。');
  assert.equal(chinese.errorKey, undefined);
 } finally {
  await server.shutdown();
  await rm(dataDir, { recursive: true, force: true });
 }
});
