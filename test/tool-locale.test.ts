import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocale } from '../examples/web/i18n.js';
import { traceLabel, bindTranslatedText, refreshTranslatedText } from '../examples/web/tool-locale.js';

test('tool trace uses English plural rules and Chinese counts', () => {
  const locale = createLocale(); locale.setLocale('en');
  assert.equal(traceLabel(locale.t, 2, 1, 0, '4.7s'), '2 model calls · 1 tool call · Duration 4.7s');
  locale.setLocale('zh-CN');
  assert.equal(traceLabel(locale.t, 2, 1, 0, '4.7s'), '2 轮调用 · 1 次工具调用 · 耗时 4.7s');
});
test('bound dynamic labels update without replacing content or details state', () => {
  const locale = createLocale();
  const element = { dataset: {} as Record<string,string>, textContent: '', open: true };
  bindTranslatedText(element, 'tools.done', {}, locale.t);
  const root = { querySelectorAll: () => [element] };
  locale.setLocale('en'); refreshTranslatedText(root, locale.t);
  assert.equal(element.textContent, 'Completed'); assert.equal(element.open, true);
});
