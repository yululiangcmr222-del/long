import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import zh from '../packages/shared/src/locales/zh-CN.js';
import en from '../packages/shared/src/locales/en.js';

const dialog = readFileSync(new URL('../apps/web/src/SettingsDialog.tsx', import.meta.url), 'utf8');
const appearance = readFileSync(new URL('../apps/web/src/AppearanceSettings.tsx', import.meta.url), 'utf8');

test('language names use explicit translations in both locales', () => {
 for (const [value, key, chinese, english] of [['zh-CN', 'language.chinese', '中文', 'Chinese'], ['en', 'language.english', '英文', 'English']] as const) {
  assert.ok(appearance.includes(`value: '${value}'`) && appearance.includes(`t('${key}')`));
  assert.equal((zh as Record<string, string>)[key], chinese);
  assert.equal((en as Record<string, string>)[key], english);
 }
});

test('settings components translate every referenced key and avoid hardcoded Chinese attributes', () => {
 assert.match(dialog, /id="model-settings-dialog"/);
 const errors: string[] = [];
 const sources: Array<[string, string]> = [['SettingsDialog.tsx', dialog], ['AppearanceSettings.tsx', appearance]];
 for (const [name, source] of sources) {
  for (const match of source.matchAll(/\bt\(\s*'([^']+)'/g)) {
   const key = match[1]!;
   if (!(zh as Record<string, string>)[key] || !(en as Record<string, string>)[key]) errors.push(`${name}: missing locale key ${key}`);
  }
  for (const tag of source.match(/<[a-z][^>\n]*>/gi) ?? []) {
   for (const attr of ['placeholder', 'title', 'aria-label', 'alt']) {
    const literal = tag.match(new RegExp(`\s${attr}="([^"]*)"`))?.[1];
    if (literal && /\p{Script=Han}/u.test(literal)) errors.push(`${name}: hardcoded ${attr}="${literal}"`);
   }
  }
 }
 assert.deepEqual(errors, []);
 assert.ok(!/[＋+]\s*\{t\(/.test(dialog), 'do not prepend a literal plus to localized button text');
});
