import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { defaultHidden, ignoredFiles } from '../packages/host/src/file-candidates.ts';

test('candidate defaults hide internal files but keep project instructions', () => {
  for (const name of ['.git', 'node_modules', '__pycache__', '.long-upload-abc']) assert.equal(defaultHidden(name), true);
  for (const name of ['.agents', '.claude', '.github', 'package-lock.json']) assert.equal(defaultHidden(name), false);
});
test('candidate filtering uses git ignore rules including negation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'long-candidates-'));
  try {
    execFileSync('git', ['init', dir], { stdio: 'ignore' });
    writeFileSync(join(dir, '.gitignore'), '*.log\n!important.log\n');
    const ignored = await ignoredFiles(dir, ['debug.log', 'important.log', 'main.ts']);
    assert.deepEqual([...ignored], ['debug.log']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
