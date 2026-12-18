import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, symlink, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { loadProjectInstructions as load } from '../packages/host/src/project-instructions.ts';
import { withRequestLocale } from '../packages/host/src/server-locale.ts';
const loadProjectInstructions = (...args: Parameters<typeof load>) => withRequestLocale('en', () => load(...args));

test('root instructions are optional, refreshed, and bounded without silent truncation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'long-instructions-'));
  try {
    assert.equal(await loadProjectInstructions(root), undefined);
    await writeFile(join(root, 'CLAUDE.md'), 'Fallback instructions.');
    const fallback = await loadProjectInstructions(root);
    assert.equal(fallback?.content, 'Fallback instructions.');
    // Windows temporary paths may contain an 8.3 alias; the loader returns a canonical path.
    assert.equal(fallback?.path, await realpath(join(root, 'CLAUDE.md')));
    await assert.rejects(loadProjectInstructions(root, 3), /exceeds/);
    await writeFile(join(root, 'AGENTS.md'), 'Run npm test.');
    assert.equal((await loadProjectInstructions(root))?.content, 'Run npm test.');
    await writeFile(join(root, 'AGENTS.md'), 'Use node:test.');
    assert.equal((await loadProjectInstructions(root))?.content, 'Use node:test.');
    await assert.rejects(loadProjectInstructions(root, 3), /exceeds/);
    await writeFile(join(root, 'AGENTS.md'), '');
    assert.equal((await loadProjectInstructions(root))?.content, '');
    await rm(join(root, 'AGENTS.md'));
    assert.equal((await loadProjectInstructions(root))?.content, 'Fallback instructions.');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects a project instruction symlink outside the workspace', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'long-instructions-'));
  const outside = await mkdtemp(join(tmpdir(), 'long-outside-'));
  try {
    const target = join(outside, 'instructions.md');
    await writeFile(target, 'outside');
    try { await symlink(target, join(root, 'AGENTS.md'), 'file'); }
    catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
        t.skip('File symlink requires Windows developer mode or privilege'); return;
      }
      throw error;
    }
    await writeFile(join(root, 'CLAUDE.md'), 'Valid fallback must not bypass invalid AGENTS.md.');
    await assert.rejects(loadProjectInstructions(root), /inside the workspace/);
    await rm(target);
    await assert.rejects(loadProjectInstructions(root), { code: 'ENOENT' });
    await rm(join(root, 'AGENTS.md'));
    await rm(join(root, 'CLAUDE.md'));
    await writeFile(target, 'outside');
    await symlink(target, join(root, 'CLAUDE.md'), 'file');
    await assert.rejects(loadProjectInstructions(root), /inside the workspace/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
