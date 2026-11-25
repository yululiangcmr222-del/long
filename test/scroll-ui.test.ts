import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('history scroll requests share one frame and retain forced scrolling', async () => {
  const source = await readFile(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('let scrollFrame = null;'), source.indexOf('function formatDuration('));
  const frames: (() => void)[] = [];
  let reads = 0;
  const messages = { get scrollHeight() { reads++; return 1000; }, scrollTop: 0, clientHeight: 100 };
  const context = { dom: { messages }, requestAnimationFrame: (callback: () => void) => { frames.push(callback); return frames.length; } };
  runInNewContext(`${block}\nscrollToBottom(false); scrollToBottom(true); scrollToBottom(false);`, context);
  assert.equal(frames.length, 1);
  assert.equal(reads, 0);
  frames.shift()!();
  assert.equal(reads, 1);
  assert.equal(messages.scrollTop, 1000);
  messages.scrollTop = 0;
  runInNewContext('scrollToBottom(false);', context);
  frames.shift()!();
  assert.equal(messages.scrollTop, 0);
});
