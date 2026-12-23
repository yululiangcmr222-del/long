import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('notices constrain and wrap unbroken supplemental text without hiding it', () => {
  const source = readFileSync(new URL('../apps/web/src/Composer.tsx', import.meta.url), 'utf8');
  const rule = source.match(/className="composer-notice([^"]*)"/)?.[1] ?? '';
  assert.match(rule, /overflow-wrap:anywhere/);
  assert.doesNotMatch(rule, /overflow-hidden/);
});

test('aborted turns are labelled once by the message foot, not again in the composer notice', () => {
  const source = readFileSync(new URL('../apps/web/src/runs.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /if \(event\.result\?\.aborted\) run\.notice/);
});

test('composer notices stay centered in the reading column instead of the footer edge', () => {
  const source = readFileSync(new URL('../apps/web/src/Composer.tsx', import.meta.url), 'utf8');
  for (const name of ['composer-notice', '']) {
    const pattern = name
      ? /className="composer-notice([^"]*)"/
      : /\{error && <p role="alert" className="([^"]*)"/;
    const rule = source.match(pattern)?.[1] ?? '';
    assert.match(rule, /\bmx-auto\b/, `${name || 'error'} is centered`);
    assert.match(rule, /\bw-full\b/, `${name || 'error'} spans the reading column`);
    assert.match(rule, /max-w-\[var\(--max-width\)\]/, `${name || 'error'} is capped at the composer width`);
  }
});
