/** Offline two-turn loop. Run: npm run demo:agent */
import { MockProvider, textTurn, toolCallTurn } from '@long/ai';
import { Agent, defineTool } from '@long/agent-core';

const add = defineTool<{ a: number; b: number }>({
  name: 'add',
  description: 'Add two numbers.',
  parameters: {
    type: 'object',
    properties: { a: { type: 'number' }, b: { type: 'number' } },
    required: ['a', 'b'],
    additionalProperties: false,
  },
  execute({ a, b }) { return a + b; },
});

const agent = new Agent({
  model: 'mock',
  provider: new MockProvider([
    toolCallTurn([{ id: 'sum-1', name: 'add', arguments: { a: 2, b: 3 } }]),
    textTurn('2 + 3 = 5'),
  ]),
  tools: [add],
});

for await (const event of agent.run('What is 2 + 3?')) {
  switch (event.type) {
    case 'step-start': console.log(`\nModel turn ${event.step}`); break;
    case 'tool-call': console.log('Model requests:', event.call); break;
    case 'tool-result': console.log('JavaScript returns:', event.result.content); break;
    case 'text-delta': process.stdout.write(event.text); break;
    case 'done':
      console.log('\nHistory roles:', event.result.messages.map((m) => m.role));
      break;
  }
}
// Mock responses are scripted, not evidence of real-model arithmetic/reasoning.
