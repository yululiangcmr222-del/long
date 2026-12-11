import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import zh from '../examples/web/locales/zh-CN.js';
import en from '../examples/web/locales/en.js';

test('all Chinese template attributes have explicit valid translation keys', () => {
 const html = readFileSync(new URL('../examples/web/index.html', import.meta.url), 'utf8');
 const errors: string[] = [];
 for (const tag of html.match(/<[a-z][^>]*>/gi) ?? []) {
  if (tag.includes('id="ui-locale"')) continue; // Intentionally bilingual selector.
  for (const [attr, marker] of [['placeholder','placeholder'], ['title','title'], ['aria-label','label'], ['alt','alt']]) {
   const value = tag.match(new RegExp(`\\s${attr}="([^"]*)"`))?.[1];
   if (!value || !/\p{Script=Han}/u.test(value)) continue;
   const key = tag.match(new RegExp(`data-i18n-${marker}="([^"]+)"`))?.[1];
   if (!key || !(zh as Record<string, string>)[key] || !(en as Record<string, string>)[key]) errors.push(`${attr}=${value}: missing translation marker`);
  }
 }
 assert.deepEqual(errors, []);
});
