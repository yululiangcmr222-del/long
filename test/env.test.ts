import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { loadEnvFile } from '../packages/host/src/env.ts';

const directory = mkdtempSync(join(tmpdir(), 'harness-env-'));
const touched = ['HARNESS_TEST_A', 'HARNESS_TEST_B', 'HARNESS_TEST_C', 'HARNESS_TEST_D', 'HARNESS_TEST_E'];
const shellOnly = 'HARNESS_TEST_SHELL';
const previousShellValue = process.env[shellOnly];

after(() => {
  for (const key of [...touched, shellOnly]) delete process.env[key];
  if (previousShellValue !== undefined) process.env[shellOnly] = previousShellValue;
  rmSync(directory, { recursive: true, force: true });
});

describe('loadEnvFile', () => {
  test('parses pairs, comments, quotes and an export prefix', () => {
    const file = join(directory, '.env');
    writeFileSync(
      file,
      [
        '# a comment',
        '',
        'HARNESS_TEST_A=one',
        'export HARNESS_TEST_B=two',
        'HARNESS_TEST_C="three # kept"',
        "HARNESS_TEST_D='four'",
        'HARNESS_TEST_E=five # trailing comment',
        'THIS LINE IS INVALID',
      ].join('\n'),
      'utf8',
    );

    const loaded = loadEnvFile(file);
    assert.equal(loaded['HARNESS_TEST_A'], 'one');
    assert.equal(loaded['HARNESS_TEST_B'], 'two');
    assert.equal(loaded['HARNESS_TEST_C'], 'three # kept');
    assert.equal(loaded['HARNESS_TEST_D'], 'four');
    assert.equal(loaded['HARNESS_TEST_E'], 'five');
    assert.equal(loaded['THIS LINE IS INVALID'], undefined);

    assert.equal(process.env['HARNESS_TEST_A'], 'one');
  });

  test('keeps existing environment variables unless override is requested', () => {
    process.env[shellOnly] = 'from-shell';
    const file = join(directory, 'override.env');
    writeFileSync(file, `${shellOnly}=from-file\n`, 'utf8');

    const loaded = loadEnvFile(file);
    assert.equal(loaded[shellOnly], 'from-file');
    assert.equal(process.env[shellOnly], 'from-shell');

    loadEnvFile(file, { override: true });
    assert.equal(process.env[shellOnly], 'from-file');
  });

  test('a missing file is not an error', () => {
    assert.deepEqual(loadEnvFile(join(directory, 'missing.env')), {});
  });

  test('resolves a relative path against baseDir', () => {
    const file = join(directory, 'nested.env');
    writeFileSync(file, 'HARNESS_TEST_A=nested\n', 'utf8');
    delete process.env['HARNESS_TEST_A'];
    const loaded = loadEnvFile('nested.env', { baseDir: directory });
    assert.equal(loaded['HARNESS_TEST_A'], 'nested');
  });
});
