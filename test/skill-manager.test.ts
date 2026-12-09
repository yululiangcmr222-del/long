import './fixtures/isolated-home.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SkillManager } from '../examples/skill-manager.ts';
import { loadSkills, skillSettings, skillTool } from '../examples/skills.ts';
import { ToolRegistry } from '@long/agent-core';

test('managed package discovery, preview and serialized toggles preserve installation metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'long-manager-'));
  try {
    const path = join(root, '.packages', 'abc-123', 'skills', 'sample');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, 'SKILL.md'), '---\nname: sample\ndescription: Test workflow\n---\nInstructions');
    const pkg = { source: 'owner/repo', revision: 'a'.repeat(40), directory: 'abc-123', names: ['sample'] };
    await writeFile(join(root, '.packages.json'), JSON.stringify({ packages: [pkg], disabled: [] }));
    const manager = new SkillManager();
    assert.equal((await manager.list(root)).skills.length, 1);
    assert.match((await manager.content(root, 'sample')).content, /Instructions/);
    await manager.mutate(root, 'disable', '', 'sample');
    assert.equal((await loadSkills(root, join(root, 'absent'))).length, 0);
    assert.equal((await manager.list(root)).skills.length, 1);
    await Promise.all([manager.mutate(root, 'enable', '', 'sample'), manager.mutate(root, 'disable', '', 'other')]);
    assert.deepEqual((await skillSettings(root)).disabled, ['other']);
    assert.deepEqual((await skillSettings(root)).packages, [pkg]);
    await assert.rejects(manager.mutate(root, 'install', '../bad'), /owner\/repository/);
    await assert.rejects(manager.mutate(root, 'update', 'owner/missing'), /not installed/);
    await assert.rejects(manager.mutate(root, 'disable', '', '../bad'), /Invalid skill/);
    const skills = await loadSkills(root, join(root, 'absent'));
    await writeFile(skills[0]!.path, '---\nname: sample\ndescription: Test\n---\n' + '\\'.repeat(39000));
    const registry = new ToolRegistry([skillTool(skills)]);
    const result = await registry.execute({ id: 'load', name: 'load_skill', arguments: { name: 'sample' }, rawArguments: '{"name":"sample"}' }, { toolCallId: 'load', signal: new AbortController().signal, messages: [] });
    assert.equal(result.isError, false);
    assert.doesNotMatch(result.content, /\[truncated:/);
    await writeFile(join(root, '.packages.json'), JSON.stringify({ packages: [{ ...pkg, directory: '../outside' }], disabled: [] }));
    await assert.rejects(skillSettings(root), /Invalid skill package/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
