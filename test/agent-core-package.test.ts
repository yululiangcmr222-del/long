import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent, defineTool } from '@long/agent-core';
import { MockProvider, textTurn, toolCallTurn } from '@long/ai';

test('agent-core public package executes a tool and feeds its result to the next turn', async () => {
  let executed = 0;
  const provider = new MockProvider([
    toolCallTurn([{ id: 'call-1', name: 'add', arguments: { a: 2, b: 3 } }]),
    (request) => {
      const result = request.messages.at(-1);
      assert.equal(result?.role, 'tool');
      if (result?.role !== 'tool') throw new Error('Missing tool result');
      assert.equal(result.toolCallId, 'call-1');
      assert.equal(result.content, '5');
      return textTurn('The result is 5.');
    },
  ]);
  const agent = new Agent({
    provider, model: 'mock',
    tools: [defineTool<{ a: number; b: number }>({
      name: 'add', description: 'Add numbers',
      parameters: {
        type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } },
        required: ['a', 'b'],
      },
      execute({ a, b }) { executed++; return a + b; },
    })],
  });
  const result = await agent.runToCompletion('Add 2 and 3');
  assert.equal(executed, 1);
  assert.equal(result.steps, 2);
  assert.equal(result.text, 'The result is 5.');
  assert.deepEqual(result.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant']);
});

test('separate Agent instances do not share history', async () => {
  const first = new Agent({ model: 'mock', provider: new MockProvider([textTurn('first')]) });
  const second = new Agent({ model: 'mock', provider: new MockProvider([textTurn('second')]) });
  await first.runToCompletion('hello');
  assert.equal(second.history.length, 0);
  await second.runToCompletion('world');
  assert.equal(first.history[0]?.content, 'hello');
  assert.equal(second.history[0]?.content, 'world');
});
