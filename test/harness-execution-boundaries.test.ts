import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent, ToolRegistry, defineTool } from '@long/agent-core';
import { MockProvider, textTurn, toolCallTurn } from '@long/ai';
import { createAtomicTools } from '@long/coding-agent';

for (const parallelToolCalls of [false, 'read-only'] as const) {
  test(`tool-reported uncertainty blocks later writes (${parallelToolCalls})`, async () => {
    let writes = 0;
    const tools = [
      defineTool({ name: 'command', description: '', parameters: { type: 'object' }, execute: () => ({ timedOut: true }), outcomeUnknown: () => true }),
      defineTool({ name: 'write', description: '', parameters: { type: 'object' }, execute() { writes++; return 'saved'; } }),
    ];
    const agent = new Agent({ provider: new MockProvider([toolCallTurn([{ name: 'command' }, { name: 'write' }])]), model: 'mock', tools, parallelToolCalls });
    const result = await agent.runToCompletion('go');
    assert.equal(writes, 0);
    assert.equal(agent.outcomeUnknown, true);
    assert.equal(result.finishReason, 'error');
    assert.equal(agent.history.filter(message => message.role === 'tool').length, 2);
  });
}

test('shell cleanup uncertainty and run_js interruption propagate to the agent', () => {
  const tools = createAtomicTools({ workspace: process.cwd(), only: ['bash', 'run_js'] });
  assert.equal(tools.length, 2);
  const bash = tools.find(tool => tool.name === 'bash')!;
  assert.equal(bash.outcomeUnknown!({ outcomeUnknown: true }), true);
  for (const tool of tools.filter(tool => tool.name !== 'bash')) {
    assert.equal(tool.outcomeUnknown!({ timedOut: true }), true);
    assert.equal(tool.outcomeUnknown!({ aborted: true }), true);
    assert.equal(tool.outcomeUnknown!({ exitCode: 1, timedOut: false, aborted: false }), false);
  }
});

test('a cleaned-up shell timeout is returned to the model and the run continues', { skip: process.platform !== 'win32' }, async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'long-shell-effects-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const provider = new MockProvider([
    toolCallTurn([{ name: 'bash', arguments: { command: `node -e "require('node:fs').appendFileSync('effects', 'first\\n'); setTimeout(() => {}, 30000)"`, timeoutMs: 4000 } },
      { name: 'bash', arguments: { command: 'echo second >> effects' } }]),
    textTurn('Inspect partial results before retrying.'),
  ]);
  const agent = new Agent({ provider, model: 'mock', toolTimeoutMs: 0, parallelToolCalls: 'read-only',
    tools: createAtomicTools({ workspace, only: ['bash'] }) });
  const result = await agent.runToCompletion('run tests');
  assert.equal(result.finishReason, 'stop');
  assert.equal(provider.callCount, 2);
  assert.equal(agent.outcomeUnknown, false);
  assert.equal((await readFile(join(workspace, 'effects'), 'utf8')).trim(), 'first\nsecond');
  const toolMessages = result.messages.filter(message => message.role === 'tool');
  assert.equal(toolMessages.length, 2);
  assert.equal(toolMessages[0]!.isError, true);
  assert.match(toolMessages[0]!.content, /"timedOut": true/);
  assert.match(toolMessages[0]!.content, /"cleanupConfirmed": true/);
  assert.doesNotMatch(toolMessages[0]!.content, /"outcomeUnknown": true/);
  assert.equal(toolMessages[1]!.isError, false);
});

for (const parallelToolCalls of [false, 'read-only'] as const) {
  test(`cancel skips later tools (${parallelToolCalls})`, async () => {
    const controller = new AbortController();
    let writes = 0;
    const tools = [
      defineTool({ name: 'first', description: '', parameters: { type: 'object' }, execute() { controller.abort(); return 'finished'; } }),
      defineTool({ name: 'write', description: '', parameters: { type: 'object' }, execute() { writes++; return 'written'; } }),
    ];
    const agent = new Agent({ provider: new MockProvider([toolCallTurn([{ name: 'first' }, { name: 'write' }])]), model: 'mock', tools, parallelToolCalls });
    const result = await agent.runToCompletion('go', { signal: controller.signal });
    assert.equal(writes, 0);
    assert.equal(result.finishReason, 'aborted');
    assert.equal(agent.history.filter(message => message.role === 'tool').length, 2);
  });
}

for (const reason of ['length', 'error'] as const) {
  test(`${reason} skips syntactically complete tool calls`, async () => {
    let writes = 0;
    const tool = defineTool({ name: 'write', description: '', parameters: { type: 'object' }, execute() { writes++; return 'written'; } });
    const events = toolCallTurn([{ name: 'write' }]).map(event => event.type === 'finish' ? { ...event, reason } : event);
    const agent = new Agent({ provider: new MockProvider([events, textTurn('done')]), model: 'mock', tools: [tool] });
    const result = await agent.runToCompletion('go');
    assert.equal(writes, 0);
    assert.equal(result.finishReason, reason);
    assert.equal(agent.history.filter(message => message.role === 'tool').length, 1);
  });
}

test('formatting failure does not turn a completed operation into execution failure', async () => {
  let calls = 0;
  const registry = new ToolRegistry([defineTool({ name: 'write', description: '', parameters: { type: 'object' }, execute() { calls++; return 'saved'; }, renderForModel() { throw new Error('broken renderer'); } })]);
  const result = await registry.execute({ id: 'one', name: 'write', arguments: {}, rawArguments: '{}' }, { toolCallId: 'one', messages: [], signal: new AbortController().signal });
  assert.equal(calls, 1);
  assert.equal(result.isError, false);
  assert.equal(result.content, 'saved');
});
