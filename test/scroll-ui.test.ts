import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('all legacy scroll callers delegate to the turn-aware controller', async () => {
  const source = await readFile(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function scrollToBottom('), source.indexOf('function formatDuration('));
  const requests: boolean[] = [];
  runInNewContext(`${block}\nscrollToBottom(false); scrollToBottom(true);`, {
    chatScroll: { request: (force: boolean) => requests.push(force) },
  });
  assert.deepEqual(requests, [false, true]);
});
