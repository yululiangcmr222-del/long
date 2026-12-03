import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getSessionView, saveSessionView, deleteSessionView } from '../examples/web/session-view-cache.js';

const data = { historyRevision: 'v1', messages: ['history'], runs: [], session: { model: 'm' } };
test('history cache is bounded and never restores execution or safety state', () => {
  for (let i = 0; i < 9; i++) saveSessionView(`s${i}`, data);
  assert.equal(getSessionView('s0'), null);
  assert.deepEqual(getSessionView('s8')?.messages, ['history']);
  getSessionView('s1');
  saveSessionView('s9', data);
  assert.equal(getSessionView('s2'), null);
  assert.ok(getSessionView('s1'));
  saveSessionView('s1', { ...data, activeRun: { runId: 'run' } });
  assert.equal(getSessionView('s1'), null);
  saveSessionView('blocked', { ...data, blockedRun: { reason: 'outcome-unknown' } });
  assert.equal(getSessionView('blocked'), null);
  saveSessionView('large', { ...data, messages: ['x'.repeat(9 * 1024 * 1024)] });
  assert.equal(getSessionView('large'), null);
  deleteSessionView('s8');
  assert.equal(getSessionView('s8'), null);
});

test('expired history is discarded', () => {
  saveSessionView('expired', data);
  const now = Date.now;
  Date.now = () => now() + 11 * 60_000;
  try { assert.equal(getSessionView('expired'), null); }
  finally { Date.now = now; }
});
