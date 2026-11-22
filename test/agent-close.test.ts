import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent, defineTool } from '@long/agent-core';
import { MockProvider, toolCallTurn, textTurn } from '@long/ai';

function setup(maxSteps = 24) {
  let executions = 0;
  const agent = new Agent({
    model: 'mock', maxSteps,
    provider: new MockProvider([
      toolCallTurn([{ id: 'a', name: 'count', arguments: {} }, { id: 'b', name: 'count', arguments: {} }]),
      textTurn('continued'),
    ]),
    tools: [defineTool({ name: 'count', description: 'counter', parameters: { type: 'object' }, execute() { executions++; return 'real result'; } })],
  });
  return { agent, executions: () => executions };
}

for (const point of ['tool-call', 'tool-result'] as const) {
  test(`early close at ${point} preserves paired history and settled results`, async () => {
    const { agent, executions } = setup();
    for await (const event of agent.run('start')) {
      if (event.type === point) break;
    }
    const results = agent.history.filter((m) => m.role === 'tool');
    assert.equal(results.length, 2);
    assert.deepEqual(results.map((m) => m.toolCallId), ['a', 'b']);
    if (point === 'tool-call') {
      assert.equal(executions(), 0);
      assert.ok(results.every((m) => m.isError));
    } else {
      assert.equal(executions(), 2);
      assert.ok(results.every((m) => m.content === 'real result' && !m.isError));
    }
    assert.equal((await agent.runToCompletion('continue')).text, 'continued');
  });
}

test('step-limit skipped batch is committed before the first result event', async () => {
  const { agent, executions } = setup(1);
  for await (const event of agent.run('start')) if (event.type === 'tool-result') break;
  const results = agent.history.filter((m) => m.role === 'tool');
  assert.equal(results.length, 2);
  assert.ok(results.every((m) => m.content.includes('step limit')));
  assert.equal(executions(), 0);
});

test('same Agent rejects concurrent run and mutation, then unlocks after close', async () => {
  const { agent } = setup();
  const first = agent.run('first');
  await first.next();
  await assert.rejects(agent.runToCompletion('second'), /already running/);
  assert.throws(() => agent.reset(), /running/);
  assert.throws(() => agent.push({ role: 'user', content: 'injected' }), /running/);
  assert.equal(agent.history.filter((m) => m.role === 'user').length, 1);
  await first.return();
  agent.reset();
  assert.equal(agent.history.length, 0);
});

test('pre-aborted run executes no tools and releases its guard', async () => {
  const { agent, executions } = setup();
  const result = await agent.runToCompletion('cancelled', { signal: AbortSignal.abort() });
  assert.equal(result.aborted, true);
  assert.equal(result.steps, 0);
  assert.equal(executions(), 0);
  agent.reset();
});
