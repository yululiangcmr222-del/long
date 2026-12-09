import './fixtures/isolated-home.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SkillManager } from '../examples/skill-manager.ts';
import { skillSettings, loadSkills } from '../examples/skills.ts';
test('combined workspace limits reject enable without changing registry; damaged registry remains inspectable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'long-context-'));
  const user = join(root, 'user'), workspace = join(root, 'project'), project = join(workspace, '.long', 'skills');
  const manager = new SkillManager();
  try {
    for (const [directory, count, prefix] of [[user, 60, 'u'], [project, 41, 'p']] as const) {
      for (let i = 0; i < count; i++) {
        const path = join(directory, prefix + i); await mkdir(path, { recursive: true });
        await writeFile(join(path, 'SKILL.md'), `---\nname: ${prefix}${i}\ndescription: Test\n---\nbody`);
      }
    }
    const missing = join(root, 'deleted-project');
    const blocked = join(root, 'blocked');
    await mkdir(blocked); await writeFile(join(blocked, '.long'), 'not a directory');
    await manager.mutate(user, 'disable', '', 'absent', [{ user, workspace: missing }, { user, workspace: blocked }]);
    await assert.rejects(access(missing), { code: 'ENOENT' });
    await manager.mutate(project, 'disable', '', 'p0');
    const before = await skillSettings(project);
    await assert.rejects(manager.mutate(project, 'enable', '', 'p0', [{ user, workspace }]), /Workspace.*Too many skills/);
    assert.deepEqual(await skillSettings(project), before);
    const packagePath = join(project, '.packages', 'abc-123', 'skills', 'extra');
    await mkdir(packagePath, { recursive: true });
    await writeFile(join(packagePath, 'SKILL.md'), '---\nname: extra\ndescription: Test\n---\nbody');
    await writeFile(join(project, '.packages.json'), JSON.stringify({ ...before, packages: [{
      source: 'owner/repo', revision: 'a'.repeat(40), directory: 'abc-123', names: ['extra'], disabled: true,
    }] }));
    const registryBefore = await readFile(join(project, '.packages.json'), 'utf8');
    assert.equal((await loadSkills(user, workspace)).length, 100);
    await assert.rejects(manager.mutate(project, 'enable-package', 'owner/repo', undefined, [{ user, workspace }]), /Workspace.*Too many skills/);
    assert.equal(await readFile(join(project, '.packages.json'), 'utf8'), registryBefore);
    assert.equal((await skillSettings(project)).packages[0]!.disabled, true);
    assert.equal((await loadSkills(user, workspace)).length, 100);
    await manager.mutate(project, 'disable', '', 'p1');
    await manager.mutate(project, 'enable-package', 'owner/repo', undefined, [{ user, workspace }]);
    assert.equal((await loadSkills(user, workspace)).length, 100);
    assert.ok((await loadSkills(user, workspace)).some(skill => skill.name === 'extra'));
    await writeFile(join(project, '.packages.json'), '{broken');
    const list = await manager.list(project);
    assert.equal(list.registryError, true);
    assert.equal(list.skills.length, 41);
    assert.match(list.issues[0]!.message, /back up and repair/);
    await assert.rejects(manager.mutate(project, 'disable', '', 'p0'));
  } finally { await rm(root, { recursive: true, force: true }); }
});
