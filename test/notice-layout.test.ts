import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('notices constrain and wrap unbroken supplemental text without hiding it', () => {
  const css = readFileSync(new URL('../apps/web/src/shared/styles.css', import.meta.url), 'utf8');
  const rule = css.match(/\.notice\s*\{([^}]+)\}/)?.[1] ?? '';
  assert.match(rule, /max-width:\s*100%/);
  assert.match(rule, /overflow-wrap:\s*anywhere/);
  assert.match(rule, /white-space:\s*pre-wrap/);
  assert.doesNotMatch(rule, /overflow:\s*hidden/);
});
