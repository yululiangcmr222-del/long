import test from 'node:test';
import assert from 'node:assert/strict';
import zh from '../packages/shared/src/locales/zh-CN.js';
import en from '../packages/shared/src/locales/en.js';
import { checkLocales } from '../scripts/check-locales.mjs';

test('shipped locale resources match', () => assert.deepEqual(checkLocales({ 'zh-CN': zh, en }), []));
test('missing keys, variants and interpolation names identify the language and key', () => {
  const zh = { msg_other: '{{count}} 个', hello: '{{name}}', missing: '在' };
  const en = { msg_other: '{{count}} items', hello: '{{user}}' };
  const errors = checkLocales({ 'zh-CN': zh, en });
  for (const key of ['msg_one', 'hello', 'missing']) assert.ok(errors.some(e => e.includes('en') && e.includes(key)));
  assert.deepEqual(checkLocales({ 'zh-CN': zh, en: { ...en, msg_one: '{{count}} item', hello: '{{name}}', missing: 'Here' } }), []);
});
