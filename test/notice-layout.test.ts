import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('notices constrain and wrap unbroken supplemental text without hiding it', () => {
  const source = readFileSync(new URL('../apps/web/src/Composer.tsx', import.meta.url), 'utf8');
  const rule = source.match(/className="composer-notice([^"]*)"/)?.[1] ?? '';
  assert.match(rule, /overflow-wrap:anywhere/);
  assert.doesNotMatch(rule, /overflow-hidden/);
});
