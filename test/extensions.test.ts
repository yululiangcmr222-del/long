import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSkills, skillTool } from '../examples/skills.ts';
import { connectMcp } from '../examples/mcp.ts';
const context = { toolCallId: 'test', signal: new AbortController().signal, messages: [] };

test('skills discover lazily, project overrides user, body refreshes and unknown names fail', async () => {
  const root = await mkdtemp(join(tmpdir(), 'long-skills-'));
  try {
    const user = join(root, 'user');
    const project = join(root, '.long', 'skills');
    for (const directory of [user, project]) {
      await mkdir(join(directory, 'example'), { recursive: true });
      await writeFile(join(directory, 'example', 'SKILL.md'), `---\nname: example\ndescription: >\n  helpful workflow\n---\nBody from ${directory}`);
    }
    const skills = await loadSkills(user, root);
    assert.equal(skills.length, 1);
    assert.equal(skills[0]!.path, await import('node:fs/promises').then(fs => fs.realpath(join(project, 'example', 'SKILL.md'))));
    const tool = skillTool(skills);
    assert.ok(!tool.promptGuidelines!.join('\n').includes('Body from'));
    await writeFile(skills[0]!.path, 'updated body');
    assert.match(JSON.stringify(await tool.execute({ name: 'example' }, context)), /updated body/);
    await assert.rejects(async () => tool.execute({ name: 'missing' }, context), /Unknown skill/);
    await assert.rejects(loadSkills(user, root), /frontmatter/);
    assert.deepEqual(await loadSkills(join(root, 'absent'), join(root, 'absent')), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('MCP stdio initializes, paginates, calls, reports errors and marks cancellation unknown', async () => {
  const root = await mkdtemp(join(tmpdir(), 'long-mcp-'));
  let mcp: Awaited<ReturnType<typeof connectMcp>> | undefined;
  try {
    const path = join(root, 'mcp.json');
    await writeFile(path, JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [resolve('test/fixtures/mcp-server.mjs')], env: { LONG_FIXTURE_ALLOWED: 'explicit' } } } }));
    const previous = process.env.LONG_FIXTURE_PRIVATE;
    process.env.LONG_FIXTURE_PRIVATE = 'not-for-child';
    try { mcp = await connectMcp(path); } finally {
      if (previous === undefined) delete process.env.LONG_FIXTURE_PRIVATE; else process.env.LONG_FIXTURE_PRIVATE = previous;
    }
    assert.equal(mcp.tools.length, 3);
    const echo = mcp.tools.find(tool => tool.name === 'mcp_fixture_echo')!;
    assert.match(JSON.stringify(await echo.execute({ text: 'hello' }, context)), /hello/);
    assert.match(JSON.stringify(await echo.execute({ text: 'environment' }, context)), /explicit:false/);
    const rejected = await echo.execute({ text: 'invalid' }, context);
    assert.equal(echo.isError!(rejected), true);
    assert.equal(echo.outcomeUnknown!(rejected), false);
    const fail = mcp.tools.find(tool => tool.name === 'mcp_fixture_fail')!;
    assert.equal(fail.isError!(await fail.execute({}, context)), true);
    const wait = mcp.tools.find(tool => tool.name === 'mcp_fixture_wait')!;
    const controller = new AbortController();
    const pending = wait.execute({}, { ...context, signal: controller.signal });
    controller.abort();
    assert.equal(wait.outcomeUnknown!(await pending), true);
    await assert.rejects(connectMcp(await badConfig(path, { mcpServers: { bad: { url: 'file:///tmp/server' } } })), /URL/);
    await assert.rejects(connectMcp(await badConfig(path, { mcpServers: { bad: { command: 'node', url: 'http://localhost' } } })), /configuration/);
    await assert.rejects(connectMcp(await badConfig(path, { mcpServers: { bad: { url: 'http://localhost', headers: { Authorization: '${LONG_TEST_MISSING_MCP_SECRET_2398}' } } } })), /Missing MCP environment/);
    await assert.rejects(connectMcp(await badConfig(path, { mcpServers: [] })), /mcpServers/);
    assert.equal((await connectMcp(join(root, 'absent'))).tools.length, 0);
  } finally { await mcp?.close(); await rm(root, { recursive: true, force: true }); }
});
async function badConfig(path: string, value: unknown) { await writeFile(path, JSON.stringify(value)); return path; }
