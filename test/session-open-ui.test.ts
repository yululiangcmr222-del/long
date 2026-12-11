import { t } from '../examples/web/i18n.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
test('session selection responds before fetching and ignores stale responses', async () => {
  const pending: Array<(value: unknown) => void> = [];
  const rendered: string[] = [];
  const state = { sessionSyncFailed: false, creatingSession: false, sessionRequest: 0, workspaceId: 'w', sessionId: 'old',
    sessions: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], models: ['m'], defaultModel: 'm' };
  const dom = { messages: { replaceChildren() {} }, sessionTitle: { textContent: '' },
    modelSelect: { value: '' }, thinkingSelect: { value: '' } };
  let cached: { revision: string; messages: string[]; runs: never[]; model: string } | null = null;
  let saved = 0;
  let observed = 0;
  const context = vm.createContext({ t, setStatusKey() {}, state, dom,
    leaveCurrentView() { state.sessionRequest++; },
    refreshWorkspaceContext() {},
    setBusy() {}, clearAttachments() {}, renderSessionOverview() {}, hideEmpty() {},
    restoreComposerDraft() {}, setSidebarOpen() {}, showStatus() {}, setArchivedView() {},
    showBlockedRun() {}, storage: { set() {} },
    api: () => new Promise(resolve => pending.push(resolve)),
    getSessionView: () => cached, saveSessionView() { saved++; }, deleteSessionView() {},
    observeRunningSession() { observed++; },
    renderHistory(messages: string[]) { rendered.push(...messages); },
  });
  vm.runInContext(source.slice(source.indexOf('async function openSession('), source.indexOf('function showBlockedRun(')), context);
  const first = vm.runInContext("openSession('a')", context);
  assert.equal(state.sessionId, 'a');
  assert.equal(dom.sessionTitle.textContent, 'A');
  const second = vm.runInContext("openSession('b')", context);
  assert.equal(state.sessionId, 'b');
  assert.equal(dom.sessionTitle.textContent, 'B');
  pending[1]!({ session: { title: 'B', model: 'm' }, messages: ['B history'] });
  await second;
  pending[0]!({ session: { title: 'A', model: 'm' }, messages: ['A history'] });
  await first;
  assert.deepEqual(rendered, ['B history']);
  assert.equal(state.sessionId, 'b');
  assert.equal(saved, 1, 'stale response must not enter cache');
  await vm.runInContext("openSession('b')", context);
  assert.equal(pending.length, 2, 'clicking the selected session must not reload');

  cached = { revision: 'v1', messages: ['cached'], runs: [], model: 'm' };
  const warm = vm.runInContext("openSession('a')", context);
  assert.equal(rendered.at(-1), 'cached', 'cache renders before network returns');
  const renderCount = rendered.length;
  pending[2]!({ session: { title: 'A', model: 'm' }, messages: ['cached'], historyRevision: 'v1' });
  await warm;
  assert.equal(rendered.length, renderCount, 'unchanged history must not render twice');

  const changed = vm.runInContext("openSession('b')", context);
  pending[3]!({ session: { title: 'B', model: 'm' }, messages: ['new'], historyRevision: 'v2' });
  await changed;
  assert.equal(rendered.at(-1), 'new');
  const running = vm.runInContext("openSession('a')", context);
  pending[4]!({ session: { title: 'A', model: 'm' }, historyRevision: 'v1', activeRun: { runId: 'run' } });
  await running;
  assert.equal(observed, 1, 'cached history must not suppress live observation');
  state.sessionSyncFailed = true;
  const retry = vm.runInContext("openSession('a')", context);
  assert.equal(pending.length, 6, 'failed synchronization must allow reopening the same session');
  pending[5]!({ session: { title: 'A', model: 'm' }, messages: ['recovered'], historyRevision: 'v3' });
  await retry;
  assert.equal(state.sessionSyncFailed, false);
  assert.equal(rendered.at(-1), 'recovered');
});
