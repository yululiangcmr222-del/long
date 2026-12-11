import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { t } from '../examples/web/i18n.js';
import { runInNewContext as evaluate } from 'node:vm';
const runInNewContext = (code: string, context: object) => evaluate(code, { ...context, t });

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');

test('failed model change restores the session model and ignores a departed view', async () => {
  const start = source.indexOf('let modelRequest = 0;');
  const end = source.indexOf('\n/*', start);
  for (const navigate of [false, true]) {
    const state = { sessionId: 'a', sessionRequest: 1, defaultModel: 'default', busy: false, sessions: [{ id: 'a', model: 'original' }] };
    const dom = { modelSelect: { value: 'requested', disabled: false } };
    let reject!: (error: Error) => void;
    const pending = new Promise((_resolve, fail) => { reject = fail; });
    const notices: string[] = [];
    const change = runInNewContext(`${source.slice(start, end)}; changeModel;`, { state, dom, api: () => pending, showStatus: (text: string) => notices.push(text) });
    const done = change('requested');
    if (navigate) { state.sessionRequest++; state.sessionId = 'b'; dom.modelSelect.value = 'other'; }
    reject(new Error('offline'));
    await done;
    assert.equal(dom.modelSelect.value, navigate ? 'other' : 'original');
    assert.equal(notices.length, navigate ? 0 : 1);
    if (!navigate) assert.equal(dom.modelSelect.disabled, false);
  }
});

test('settings loads guard success and failure against stale dialog requests', () => {
  const settings = readFileSync(new URL('../examples/web/model-settings.js', import.meta.url), 'utf8');
  assert.match(settings, /const request = \+\+loadRequest/);
  assert.match(settings, /if \(!dialog.open \|\| request !== loadRequest\) return/);
  assert.match(settings, /if \(dialog.open && request === loadRequest\) bindRenderedText\(error/);
  assert.match(settings, /'close', \(\) => \{ loadRequest\+\+/);
});

test('title write rechecks protection after async reads and never renames a blocked session', async () => {
  const server = readFileSync(new URL('../examples/chat-server.ts', import.meta.url), 'utf8');
  const start = server.indexOf('const updated = await withSessionWrite(id, async () => {');
  const end = server.indexOf('\n        });', start);
  assert.ok(start >= 0 && end > start);
  const block = server.slice(start, end + '\n        });'.length);
  let blocked = false;
  await assert.rejects(runInNewContext(`(async () => { ${block} })()`, {
    serverText: (key: string) => t(key), localizedError: (key: string) => new Error(t(key)),
    id: 's', record: { title: 'old' }, title: 'new',
    withSessionWrite: async (_id: string, action: () => Promise<unknown>) => action(),
    store: {
      get: async () => { blocked = true; return { title: 'old' }; },
      rename: () => assert.fail('blocked title must not be written'),
    },
    activeSessions: { getBlocked: () => blocked }, generatedTitles: new Map(),
  }), /核查副作用/);
});

test('only interrupted, accepted streams reload saved history', () => {
  const condition = source.match(/if \((accepted && !receivedDone && !view.aborted && !rejected)\) renderHistory/)?.[1];
  assert.ok(condition);
  const shouldReload = new Function('receivedDone', 'view', 'rejected', 'accepted', `return ${condition};`);
  assert.equal(shouldReload(false, { aborted: false }, false, true), true);
  assert.equal(shouldReload(false, { aborted: false }, false, false), false);
  assert.equal(shouldReload(true, { aborted: false }, false, true), false);
  assert.equal(shouldReload(false, { aborted: true }, false, true), false);
  assert.equal(shouldReload(false, { aborted: false }, true, true), false);
});
