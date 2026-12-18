import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToolRegistry } from '@long/agent-core';
import { createAtomicTools } from '@long/coding-agent';
import { buildSystemPrompt } from '../packages/host/src/system-prompt.ts';

test('prompt follows selected tools and keeps host guidance out of tool schemas', () => {
  const tools = createAtomicTools({ only: ['read', 'edit'], allowShell: false });
  const prompt = buildSystemPrompt({ tools, workspace: '/project', restrictedMode: true });
  assert.match(prompt, /当前可用工具：read, edit/);
  assert.match(prompt, /用 read 检查文件/);
  assert.match(prompt, /局部修改用 edit/);
  assert.doesNotMatch(prompt, /用 bash 列目录|write 用于新文件|关联任务 ID|音频/);
  assert.match(prompt, /受限工作区模式已开启/);
  for (const spec of new ToolRegistry(tools).specs()) {
    assert.ok(!('promptGuidelines' in spec));
  }
});

test('tool guidance is deduplicated and empty selections do not advertise default tools', () => {
  const prompt = buildSystemPrompt({
    tools: [{ name: 'one', promptGuidelines: ['Shared rule.'] }, { name: 'two', promptGuidelines: ['Shared rule.'] }],
    workspace: '/project', restrictedMode: false,
  });
  assert.equal(prompt.split('Shared rule.').length - 1, 1);
  const empty = buildSystemPrompt({ tools: [], workspace: '/project', restrictedMode: false });
  assert.match(empty, /当前可用工具：无/);
  assert.doesNotMatch(empty, /当前可用工具：read/);
});

test('custom prompt replaces default guidance but not execution boundaries', () => {
  for (const customPrompt of ['', 'Custom rules.']) {
    const prompt = buildSystemPrompt({ tools: [{ name: 'read', promptGuidelines: ['Read rule.'] }],
      workspace: '/project', restrictedMode: true, customPrompt });
    assert.ok(prompt.startsWith(customPrompt + '\n\n工作区根目录：/project'));
    assert.doesNotMatch(prompt, /<rules>|Read rule\./);
    assert.match(prompt, /受限工作区模式已开启/);
  }
});
