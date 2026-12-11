import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocale } from '../examples/web/i18n.js';

test('locale defaults, persists, restores and falls back', () => {
  let saved = 'invalid';
  const storage = { getItem: () => saved, setItem: (_: string, v: string) => { saved = v; } };
  const api = createLocale(storage, { 'zh-CN': { missing: '中文' }, en: {} });
  assert.equal(api.getLocale(), 'zh-CN');
  api.setLocale('en');
  assert.equal(api.t('missing'), '中文');
  assert.equal(createLocale(storage).t('chat.send'), 'Send ↑');
  assert.throws(() => api.setLocale('fr'), RangeError);
});

test('listeners see interpolated plural forms synchronously', () => {
  const api = createLocale(undefined, { 'zh-CN': { chat_other: '{{count}} 个会话' }, en: { chat_one: '{{count}} chat', chat_other: '{{count}} chats' } });
  let seen = '';
  api.onLocaleChange(() => { seen = api.t('chat', { count: 1 }); });
  api.setLocale('en');
  assert.equal(seen, '1 chat');
  assert.equal(api.t('chat', { count: 2 }), '2 chats');
});

test('blocked storage does not prevent switching', () => {
  const blocked = () => { throw Error('denied'); };
  const api = createLocale({ getItem: blocked, setItem: blocked });
  api.setLocale('en');
  assert.equal(api.getLocale(), 'en');
});
