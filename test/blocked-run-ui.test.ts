import { t } from '../examples/web/i18n.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../examples/web/app.js', import.meta.url), 'utf8');
test('unknown outcome requires confirmation; save failure only retries persistence', async () => {
  let click: () => Promise<void>;
  let confirmed = false;
  const requests: any[] = [];
  const notices: string[] = [];
  let buttons = 0;
  const context = vm.createContext({ t, bindTranslatedText(element: { textContent: string }, key: string) { element.textContent = t(key); },
    state: { busy: false, sessionId: 's' },
    appendSystemNotice: () => ({ article: { append() { buttons++; } } }),
    showNotice: (_: unknown, text: () => string) => notices.push(text()),
    document: { createElement: () => ({ addEventListener(_: string, fn: () => Promise<void>) { click = fn; } }) },
    confirm: () => confirmed,
    api: async (path: string, options: any) => requests.push({ path, body: JSON.parse(options.body) }),
    openSession: async () => {}, showStatus() {},
  });
  vm.runInContext(source.slice(source.indexOf('function showBlockedRun('), source.indexOf('// Restore the active run')), context);
  vm.runInContext("showBlockedRun('s', {reason:'save-failed',runId:'r',recoveryAction:'retry-save'})", context);
  assert.equal(buttons, 1);
  confirmed = true;
  await click!();
  assert.equal(requests.pop().path, '/api/runs/retry-save');
  confirmed = false;
  vm.runInContext("showBlockedRun('s', {reason:'outcome-unknown',runId:'r',recoveryAction:'acknowledge',toolHint:'write (effects.txt)'})", context);
  assert.equal(buttons, 2);
  await click!();
  assert.equal(requests.length, 0);
  confirmed = true;
  await click!();
  assert.deepEqual(requests, [{ path: '/api/runs/acknowledge', body: { sessionId: 's', runId: 'r', confirmed: true } }]);
  vm.runInContext("showBlockedRun('s', {reason:'outcome-unknown',runId:'r',recoveryAction:null})", context);
  assert.equal(buttons, 2, 'no button when recovery is unavailable');
  assert.match(notices[0]!, /保存失败/);
  assert.match(notices[1]!, /不要直接重跑/);
  assert.match(notices[1]!, /write \(effects\.txt\)/);
});
