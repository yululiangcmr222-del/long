import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('message time preserves saved timestamp and ignores missing or invalid dates', () => {
  const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('function renderMessageTime('), source.indexOf('function renderStats('));
  let time: any;
  const view = { head: { querySelector: (selector: string) => selector === '.who' ? { after(value: any) { time = value; } } : time } };
  const context = { getLocale: () => 'zh-CN', t: () => '回复时间', view, document: { createElement: () => ({}) } };
  runInNewContext(code + '\nrenderMessageTime(view, null); renderMessageTime(view, "bad");', context);
  assert.equal(time, undefined);
  runInNewContext('renderMessageTime(view, "2025-06-01T12:34:00.000Z");', context);
  assert.equal((time as any).dateTime, '2025-06-01T12:34:00.000Z');
  assert.match((time as any).textContent, /2025/);
  assert.match((time as any).title, /回复时间/);
});
