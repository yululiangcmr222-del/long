import test from 'node:test';
import assert from 'node:assert/strict';
import { serverText, withRequestLocale } from '../packages/host/src/server-locale.ts';
test('server error language is request-local across concurrent async work', async () => {
 const results = await Promise.all(['en', 'zh-CN'].map(language => withRequestLocale(language, async () => {
  await new Promise(resolve => setTimeout(resolve, 5));
  return serverText('server.closing');
 })));
 assert.deepEqual(results, ['The server is shutting down.', '服务正在退出。']);
 assert.equal(serverText('server.closing'), '服务正在退出。');
});
