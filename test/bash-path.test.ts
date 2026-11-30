import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveBash } from '../packages/coding-agent/src/bash-path.ts';

test('resolves installed Bash and rejects a missing explicit executable without CMD fallback', () => {
  const previous = process.env['LONG_BASH_PATH'];
  try {
    delete process.env['LONG_BASH_PATH'];
    const installed = resolveBash();
    assert.match(installed, /bash(?:\.exe)?$/i);
    process.env['LONG_BASH_PATH'] = installed;
    assert.equal(resolveBash(), installed);
    process.env['LONG_BASH_PATH'] = '/nonexistent-long-test/bash';
    assert.throws(() => resolveBash(), /Bash not found.*CMD fallback is disabled/);
  } finally {
    if (previous === undefined) delete process.env['LONG_BASH_PATH'];
    else process.env['LONG_BASH_PATH'] = previous;
  }
});
