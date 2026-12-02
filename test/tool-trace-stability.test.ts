import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('preparing another tool preserves the existing trace summary', () => {
  const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const update = source.match(/if \(view\.toolCards\.size === 0\) view\.traceSummary\.textContent = '准备工具调用';/)?.[0];
  assert.ok(update);
  const apply = new Function('view', update);
  const view = { toolCards: new Map(), traceSummary: { textContent: '' } };
  apply(view);
  assert.equal(view.traceSummary.textContent, '准备工具调用');
  view.toolCards.set('first', {});
  view.traceSummary.textContent = '1 次工具调用';
  apply(view);
  assert.equal(view.traceSummary.textContent, '1 次工具调用');
});
