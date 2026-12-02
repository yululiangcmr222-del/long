import assert from 'node:assert/strict';
import { test } from 'node:test';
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

test('process tools classify timeout and cancellation conservatively, not ordinary exit failure', () => {
  const tools = createAtomicTools({ workspace: process.cwd(), only: ['bash', 'run_js'] });
  assert.equal(tools.length, 2);
  for (const tool of tools) {
    assert.equal(tool.outcomeUnknown!({ timedOut: true }), true);
    assert.equal(tool.outcomeUnknown!({ aborted: true }), true);
    assert.equal(tool.outcomeUnknown!({ exitCode: 1, timedOut: false, aborted: false }), false);
  }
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
