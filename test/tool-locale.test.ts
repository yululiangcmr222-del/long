import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocale } from '@long/shared/i18n';
import { traceLabel, bindTranslatedText, bindTranslatedAttribute, bindRenderedText, bindRenderedAttribute, refreshTranslatedText } from '../apps/web/src/shared/tool-locale.js';

test('rendered closures refresh in place unless externally overwritten', () => {
  const locale = createLocale();
  const attrs = new Map<string, string>();
  const element = { dataset: {} as Record<string,string>, textContent: '', getAttribute: (key: string) => attrs.get(key), setAttribute: (key: string, value: string) => attrs.set(key, value) };
  bindRenderedText(element, () => locale.t('feedback.failed', { action: locale.t('feedback.remove'), error: '外部原文' }));
  bindRenderedAttribute(element, 'aria-label', () => locale.t('feedback.selectNamed', { name: 'main' }));
  const root = { querySelectorAll: (selector: string) => selector.includes('attribute') || selector.includes('render') ? [element] : [] };
  const chinese = element.textContent;
  locale.setLocale('en'); refreshTranslatedText(root, locale.t);
  assert.notEqual(element.textContent, chinese);
  assert.match(element.textContent, /外部原文/);
  assert.match(attrs.get('aria-label') ?? '', /^Select main$/);
  element.textContent = 'external edit';
  attrs.set('aria-label', 'external');
  locale.setLocale('zh-CN'); refreshTranslatedText(root, locale.t);
  assert.equal(element.textContent, 'external edit');
  assert.equal(attrs.get('aria-label'), 'external');
});

test('bound attributes switch without touching drafts or external updates', () => {
  const locale = createLocale();
  const attrs = new Map<string, string>();
  const element = { dataset: {}, value: 'unsaved secret', getAttribute: (key: string) => attrs.get(key), setAttribute: (key: string, value: string) => attrs.set(key, value) };
  bindTranslatedAttribute(element, 'placeholder', 'settings.storedKey', {}, locale.t);
  locale.setLocale('en');
  refreshTranslatedText({ querySelectorAll: (selector: string) => selector.includes('attribute') ? [element] : [] }, locale.t);
  assert.equal(attrs.get('placeholder'), locale.t('settings.storedKey'));
  assert.equal(element.value, 'unsaved secret');
  attrs.set('placeholder', 'external');
  locale.setLocale('zh-CN');
  refreshTranslatedText({ querySelectorAll: (selector: string) => selector.includes('attribute') ? [element] : [] }, locale.t);
  assert.equal(attrs.get('placeholder'), 'external');
});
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
