import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('history refresh preserves paused position and follow state', async () => {
  const source = await readFile(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function renderHistory('), source.indexOf('function paintProgress('));
  const messages = { scrollTop: 120, children: [], replaceChildren() { this.scrollTop = 0; } };
  const resets: boolean[] = [];
  const reading = { top: 120 };
  runInNewContext(`${block}\nrenderHistory([], [], '', true);`, {
    dom: { messages }, chatScroll: {
      following: false, reset: (follow: boolean) => resets.push(follow),
      captureReading: () => reading,
      restoreReading: (snapshot: typeof reading) => { assert.equal(snapshot, reading); messages.scrollTop = snapshot.top; },
    },
    showEmpty() {}, hideEmpty() {}, scrollToBottom() {},
  });
  assert.equal(messages.scrollTop, 120);
  assert.deepEqual(resets, [false]);
  assert.match(source, /renderHistory\(data\.messages \?\? \[\], data\.runs \?\? \[\], data\.session\.model \?\? state\.defaultModel, true\)/);
});

test('following history refresh retains expansion without restoring the old position', async () => {
  const source = await readFile(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function renderHistory('), source.indexOf('function paintProgress('));
  const snapshot = { top: 120 };
  let restored = false;
  runInNewContext(`${block}\nrenderHistory([], [], '', true);`, {
    dom: { messages: { children: [], replaceChildren() {} } },
    chatScroll: {
      following: true, reset() {}, captureReading: () => snapshot,
      restoreReading: (reading: unknown, following: boolean) => {
        assert.equal(reading, snapshot);
        assert.equal(following, true);
        restored = true;
      },
    },
    showEmpty() {}, hideEmpty() {}, scrollToBottom() {},
  });
  assert.equal(restored, true);
});

test('finishing a run preserves the reader’s open or collapsed trace', async () => {
  const source = await readFile(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function settleToolCards('), source.indexOf('function applyResult('));
  for (const open of [true, false]) {
    const view = { trace: { open }, toolCards: new Map() };
    runInNewContext(`${block}\nsettleToolCards(view);`, { view, paintToolTrace() {} });
    assert.equal(view.trace.open, open);
  }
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
