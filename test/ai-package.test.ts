import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MockProvider, textTurn, TurnAssembler, ProviderError, HarnessError } from '@long/ai';

test('ai public package streams and assembles without an Agent', async () => {
  const provider = new MockProvider([textTurn('model-only')]);
  const assembler = new TurnAssembler();
  for await (const event of provider.stream({ model: 'mock', messages: [] })) assembler.push(event);
  assert.equal(assembler.finish().text, 'model-only');
});

test('public provider errors retain their shared error hierarchy', () => {
  assert.ok(new ProviderError('test') instanceof HarnessError);
});
