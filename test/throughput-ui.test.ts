import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
const start = source.indexOf('function paintThroughput(');
const end = source.indexOf('\n}', start) + 2;
test('throughput distinguishes estimates from reported usage and avoids zero-time division', () => {
  const view = { outputTokens: null as number | null, outputUnits: 100, outputDuration: null as number | null, startedAt: 1000, throughput: { hidden: false, textContent: '', title: '' } };
  const paint = () => runInNewContext(`${source.slice(start, end)}\npaintThroughput(view);`, {
    view, performance: { now: () => 3000 }, formatTokens: String,
  });
  paint();
  assert.equal(view.throughput.textContent, '↓ ≈100 · ≈50.0 t/s');
  view.outputTokens = 80;
  view.outputDuration = 4000;
  paint();
  assert.equal(view.throughput.textContent, '↓ 80 · 20.0 t/s');
  view.outputDuration = 0;
  paint();
  assert.equal(view.throughput.textContent, '↓ 80');
});
