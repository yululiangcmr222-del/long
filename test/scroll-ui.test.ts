import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('history refresh preserves paused position and follow state', async () => {
  const source = await readFile(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function renderHistory('), source.indexOf('function paintProgress('));
  const messages = { scrollTop: 120, children: [], replaceChildren() { this.scrollTop = 0; } };
  const resets: boolean[] = [];
  runInNewContext(`${block}\nrenderHistory([], [], '', true);`, {
    dom: { messages }, chatScroll: { following: false, reset: (follow: boolean) => resets.push(follow) },
    showEmpty() {}, hideEmpty() {}, scrollToBottom() {},
  });
  assert.equal(messages.scrollTop, 120);
  assert.deepEqual(resets, [false, false]);
  assert.match(source, /renderHistory\(data\.messages \?\? \[\], data\.runs \?\? \[\], data\.session\.model \?\? state\.defaultModel, true\)/);
});

test('all legacy scroll callers delegate to the turn-aware controller', async () => {
  const source = await readFile(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function scrollToBottom('), source.indexOf('function formatDuration('));
  const requests: boolean[] = [];
  runInNewContext(`${block}\nscrollToBottom(false); scrollToBottom(true);`, {
    chatScroll: { request: (force: boolean) => requests.push(force) },
  });
  assert.deepEqual(requests, [false, true]);
});
