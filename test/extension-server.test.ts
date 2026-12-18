import assert from 'node:assert/strict';
import { test } from 'node:test';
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
    const provider = new MockProvider([textTurn('ok')]);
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
      const change = (action: string) => fetch(skillRoute, { method: 'POST', headers: { 'content-type': 'application/json', 'x-long-settings-token': skillsData.token }, body: JSON.stringify({ action, name: 'fixture' }) });
      assert.equal((await change('disable')).status, restrictedMode ? 403 : 200);
      if (!restrictedMode) {
        assert.deepEqual((await (await fetch(skillRoute)).json()).disabled, ['fixture']);
        assert.equal((await change('enable')).status, 200);
        assert.match((await (await fetch(skillRoute + '&name=fixture')).json()).content, /private body/);
      }
      const { session } = await (await post('/api/sessions', { workspaceId: workspaces[0].id })).json();
      const response = await post('/api/chat', { sessionId: session.id, message: 'hello' });
      assert.equal(response.status, 200); await response.text();
      const request = provider.requests[0]!;
      assert.equal(request.tools!.some(tool => tool.name === 'load_skill'), !restrictedMode);
      assert.equal(request.tools!.some(tool => tool.name === 'mcp_fixture_echo'), !restrictedMode);
      if (!restrictedMode) assert.match(request.messages[0]!.content, /fixture workflow/);
      assert.doesNotMatch(request.messages[0]!.content, /private body/);
    } finally { await server.shutdown(); await rm(root, { recursive: true, force: true }); }
  }
});
