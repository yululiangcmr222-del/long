import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
test('usage labels show compact input output and cache counters', () => {
  const start = source.indexOf('function compactTokens(');
  const end = source.indexOf('\nconst FINISH_LABELS', start);
  const labels = runInNewContext(`${source.slice(start, end)}\ndescribeRun(stats).join(' · ');`, {
    getLocale: () => 'en', FINISH_LABELS: {}, stats: { usage: { inputTokens: 551700, outputTokens: 215, cacheReadTokens: 267800 } },
  });
  assert.equal(labels, '↑ 551.7K · ↓ 215 · R 267.8K');
});

test('compact token counts keep small values and abbreviate large ones', () => {
  const start = source.indexOf('function compactTokens(');
  const end = source.indexOf('\n}', start) + 2;
  const compact = (value: unknown) => runInNewContext(`${source.slice(start, end)}\ncompactTokens(value);`, { value, getLocale: () => 'en' });
  assert.equal(compact(144), '144');
  assert.equal(compact(108000), '108K');
  assert.equal(compact(2254367), '2.3M');
  assert.equal(compact(0), '0');
  assert.equal(compact(undefined), '—');
});
