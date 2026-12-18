import './fixtures/isolated-home.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import child from 'node:child_process';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function skill(path: string, name: string) {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'SKILL.md'), `---\nname: ${name}\ndescription: Test\n---\nBody`);
}
test('skill installation transactions', async t => {
  const root = await mkdtemp(join(tmpdir(), 'long-install-'));
  const original = child.execFile;
  const originalRename = fs.rename;
  let commitFailed = false;
  let mode = 'normal';
  fs.rename = async (source, destination) => {
    if (mode === 'commit-failure' && String(source).endsWith('.tmp')) { commitFailed = true; throw new Error('injected registry commit failure'); }
    return originalRename(source, destination);
  };
  const fake = async (_command: string, args: string[]) => {
    if (args.includes('clone')) {
      const stage = args.at(-1)!;
      if (mode === 'escape') {
        await mkdir(join(stage, 'skills'), { recursive: true });
        await symlink(join(root, 'outside'), join(stage, 'skills', 'new-skill'), 'junction');
      } else await skill(join(stage, 'skills', 'new-skill'), 'new-skill');
      if (mode === 'unrelated-broken') {
        await mkdir(join(stage, 'skills', 'unrelated'), { recursive: true });
        await writeFile(join(stage, 'skills', 'unrelated', 'SKILL.md'), 'invalid');
      }
      return { stdout: '', stderr: '' };
    }
    return { stdout: 'a'.repeat(40) + '\n', stderr: '' };
  };
  const replacement = Object.assign(() => {}, { [promisify.custom]: fake });
  child.execFile = replacement as unknown as typeof child.execFile;
  syncBuiltinESMExports();
  try {
    const { SkillManager } = await import('../packages/host/src/skill-manager.ts');
    const { skillSettings, loadSkills } = await import('../packages/host/src/skills.ts');
    const manager = new SkillManager();
    await t.test('rejects a candidate exceeding the root limit without activating it', async () => {
      const limited = join(root, 'limited');
      for (let i = 0; i < 100; i++) await skill(join(limited, `skill-${i}`), `skill-${i}`);
      await assert.rejects(manager.mutate(limited, 'install', 'owner/repo'), /技能过多/);
      assert.deepEqual((await skillSettings(limited)).packages, []);
      assert.deepEqual(await readdir(join(limited, '.packages')), []);
    });
    await t.test('updating a disabled package preserves its switch and individual choices', async () => {
      const directory = join(root, 'disabled-update');
      const workspace = join(root, 'empty-project');
      await manager.mutate(directory, 'install', 'owner/repo');
      await manager.mutate(directory, 'disable', '', 'new-skill');
      await manager.mutate(directory, 'disable-package', 'owner/repo');
      const previous = await skillSettings(directory);
      await manager.mutate(directory, 'update', 'owner/repo');
      const updated = await skillSettings(directory);
      assert.notEqual(updated.packages[0]!.directory, previous.packages[0]!.directory);
      assert.equal(updated.packages[0]!.disabled, true);
      assert.deepEqual(updated.disabled, previous.disabled);
      assert.equal((await manager.list(directory)).skills.length, 1);
      assert.deepEqual(await loadSkills(directory, workspace), []);
      // Enable the individual skill to prove the package switch itself still blocks discovery.
      await manager.mutate(directory, 'enable', '', 'new-skill');
      assert.deepEqual(await loadSkills(directory, workspace), []);
      await manager.mutate(directory, 'enable-package', 'owner/repo');
      assert.deepEqual((await loadSkills(directory, workspace)).map(skill => skill.name), ['new-skill']);
    });
    const installed = join(root, 'installed');
    await manager.mutate(installed, 'install', 'owner/repo');
    const first = await skillSettings(installed);
    await manager.mutate(installed, 'update', 'owner/repo');
    const before = await skillSettings(installed);
    assert.notEqual(first.packages[0]!.directory, before.packages[0]!.directory);
    assert.ok((await readdir(join(installed, '.packages'))).includes(first.packages[0]!.directory));
    await t.test('rolls back an actual registry commit failure and retains old resources', async () => {
      mode = 'commit-failure';
      await assert.rejects(manager.mutate(installed, 'update', 'owner/repo'), /injected registry commit failure/);
      assert.equal(commitFailed, true);
      assert.deepEqual(await skillSettings(installed), before);
      assert.equal((await readdir(join(installed, '.packages'))).length, 2);
    });
    await t.test('single installation ignores unrelated malformed skills', async () => {
      mode = 'unrelated-broken';
      const single = join(root, 'single');
      await manager.mutate(single, 'install', 'owner/repo', 'new-skill');
      assert.equal((await manager.list(single)).skills.length, 1);
      assert.equal((await manager.list(single)).issues.length, 0);
    });
    await t.test('rejects repository escapes without changing the installed version', async () => {
      await skill(join(root, 'outside'), 'new-skill');
      mode = 'escape';
      await assert.rejects(manager.mutate(installed, 'update', 'owner/repo'), /越出仓库边界/);
      assert.deepEqual(await skillSettings(installed), before);
      assert.equal((await manager.list(installed)).skills.length, 1);
    });
    await t.test('independent writers preserve both changes', async () => {
      await Promise.all([new SkillManager().mutate(installed, 'disable', '', 'alpha'), new SkillManager().mutate(installed, 'disable', '', 'beta')]);
      assert.deepEqual((await skillSettings(installed)).disabled.sort(), ['alpha', 'beta']);
    });
    await t.test('unregisters a broken package without deleting active resources', async () => {
      await writeFile(join(installed, '.packages', before.packages[0]!.directory, 'skills', 'new-skill', 'SKILL.md'), 'broken');
      assert.ok((await manager.list(installed)).issues.length);
      await manager.mutate(installed, 'remove', 'owner/repo');
      assert.equal((await manager.list(installed)).issues.length, 0);
      assert.equal((await readdir(join(installed, '.packages'))).length, 2);
    });
  } finally {
    child.execFile = original; fs.rename = originalRename; syncBuiltinESMExports();
    await rm(root, { recursive: true, force: true });
  }
});
