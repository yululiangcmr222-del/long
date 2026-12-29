import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { MockProvider, textTurn } from '@long/ai';
import { createChatServer } from '../packages/host/src/chat-server.ts';

test('server exposes MCP and skills to requests; restricted mode exposes neither', async () => {
  for (const restrictedMode of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), 'long-extension-server-'));
    const skill = join(root, '.long', 'skills', 'fixture');
    await mkdir(skill, { recursive: true });
    await writeFile(join(skill, 'SKILL.md'), '---\nname: fixture\ndescription: fixture workflow\n---\nprivate body');
    await writeFile(join(root, 'mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [resolve('test/fixtures/mcp-server.mjs')] } } }));
    const provider = new MockProvider([textTurn('ok'), textTurn('selected'), textTurn('next'), textTurn('structured')]);
    const server = createChatServer({ workspace: root, dataDir: root, provider, model: 'test', restrictedMode });
    try {
      await server.ready;
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const { workspaces } = await (await fetch(base + '/api/workspaces')).json();
      const post = (path: string, body: unknown) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const skillRoute = base + '/api/skills?scope=project&workspaceId=' + workspaces[0].id;
      const skillsResponse = await fetch(skillRoute);
      const skillsData = await skillsResponse.json();
      assert.equal(skillsData.skills[0].name, 'fixture');
      assert.equal((await fetch(skillRoute, { headers: { origin: 'https://evil.example' } })).status, 403);
      assert.equal((await fetch(skillRoute, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);
      const { session } = await (await post('/api/sessions', { workspaceId: workspaces[0].id })).json();
      const send = (message: string) => post('/api/chat', { sessionId: session.id, message });
      const change = (action: string) => fetch(skillRoute, { method: 'POST', headers: { 'content-type': 'application/json', 'x-long-settings-token': skillsData.token }, body: JSON.stringify({ action, name: 'fixture' }) });
      assert.equal((await change('disable')).status, restrictedMode ? 403 : 200);
      const available = async () => (await (await fetch(skillRoute.replace('scope=project', 'scope=available'))).json()).skills;
      assert.equal((await available()).some((skill: { name: string }) => skill.name === 'fixture'), false);
      if (!restrictedMode) {
        assert.deepEqual((await (await fetch(skillRoute)).json()).disabled, ['fixture']);
        assert.equal((await send('/skill:fixture task')).status, 422);
        assert.equal((await change('enable')).status, 200);
        assert.match((await (await fetch(skillRoute + '&name=fixture')).json()).content, /private body/);
      }
      assert.equal((await send('/skill:../fixture task')).status, restrictedMode ? 403 : 400);
      assert.equal((await send('/skill:fixture! task')).status, restrictedMode ? 403 : 400);
      const response = await post('/api/chat', { sessionId: session.id, message: 'hello' });
      assert.equal(response.status, 200); await response.text();
      const request = provider.requests[0]!;
      assert.equal(request.tools!.some(tool => tool.name === 'load_skill'), !restrictedMode);
      assert.equal(request.tools!.some(tool => tool.name === 'mcp_fixture_echo'), !restrictedMode);
      if (!restrictedMode) assert.match(request.messages[0]!.content, /fixture workflow/);
      assert.doesNotMatch(request.messages[0]!.content, /private body/);
      assert.equal((await send('/skill')).status, restrictedMode ? 403 : 400);
      assert.equal((await send('/skill nonexistent-fixture task')).status, restrictedMode ? 403 : 422);
      const selected = await send('/skill fixture task');
      assert.equal(selected.status, restrictedMode ? 403 : 200);
      await selected.text();
      if (!restrictedMode) {
        assert.deepEqual((await available()).find((skill: { name: string }) => skill.name === 'fixture'), { name: 'fixture', description: 'fixture workflow' });
        const expanded = provider.requests[1]!.messages.at(-1)!;
        assert.equal(expanded.role, 'user');
        assert.match(expanded.content, /^<skill name="fixture" location=.*\nReferences are relative to .*\n\nprivate body\n<\/skill>\n\ntask$/);
        assert.doesNotMatch(provider.requests[1]!.messages[0]!.content, /private body/);
        await (await send('next')).text();
        assert.equal(provider.requests[2]!.messages.at(-1)!.content, 'next');
        const command = '/skill:fixture task\nsecond line';
        await (await send(command)).text();
        const { messages } = await (await fetch(`${base}/api/sessions/${session.id}`)).json();
        assert.equal(messages.at(-2).content, expanded.content + '\nsecond line');
        assert.equal(messages.at(-2).displayContent, command);
        assert.equal(messages.at(-2).skill, undefined);
        const page = `${base}/api/sessions/${session.id}?historyPage=0`;
        const { historyRevision } = await (await fetch(page)).json();
        const find = async (query: string) => (await (await fetch(`${page}&revision=${encodeURIComponent(historyRevision)}&find=${encodeURIComponent(query)}`)).json()).matches;
        assert.equal((await find('')).at(-1).text, command);
        assert.equal((await find('second line'))[0].text, command);
        assert.deepEqual(await find('private body'), []);
      } else {
        const cli = (command: string) => promisify(execFile)(process.execPath, ['apps/cli/src/cli.ts', '--workspace', root, command], {
          env: { ...process.env, PORT: new URL(base).port, LONG_LOCALE: 'en' },
        });
        assert.match((await cli('/skills')).stderr, /Skills are unavailable in restricted mode/);
        await assert.rejects(cli('/skill fixture task'), { stderr: /Skills are unavailable in restricted mode/ });
        assert.equal(provider.requests.length, 1);
      }
    } finally { await server.shutdown(); await rm(root, { recursive: true, force: true }); }
  }
});
