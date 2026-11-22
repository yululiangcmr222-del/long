import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { TurnAssembler } from '@long/ai';
import type { ProviderEvent } from '@long/ai';
import { textTurn, toolCallTurn } from '@long/ai';

function assemble(events: readonly ProviderEvent[]) {
  const assembler = new TurnAssembler();
  for (const event of events) assembler.push(event);
  return assembler.finish();
}

describe('TurnAssembler', () => {
  test('assembles text, reasoning, usage and finish reason', () => {
    const turn = assemble([
      { type: 'reasoning-delta', text: 'thinking...' },
      ...textTurn('Hello', { usage: { inputTokens: 10, outputTokens: 4 } }),
    ]);
    assert.equal(turn.text, 'Hello');
    assert.equal(turn.reasoning, 'thinking...');
    assert.equal(turn.finishReason, 'stop');
    assert.deepEqual(turn.usage, { inputTokens: 10, outputTokens: 4, totalTokens: 14 });
  });

  test('accumulates a tool call whose id and name arrive on separate deltas', () => {
    const turn = assemble([
      { type: 'tool-call-delta', index: 0 },
      { type: 'tool-call-delta', index: 0, id: 'call_x' },
      { type: 'tool-call-delta', index: 0, name: 'search' },
      { type: 'tool-call-delta', index: 0, argumentsDelta: '{"qu' },
      { type: 'tool-call-delta', index: 0, argumentsDelta: 'ery":"harness"}' },
      { type: 'finish', reason: 'tool-calls' },
    ]);
    assert.equal(turn.toolCalls.length, 1);
    const call = turn.toolCalls[0]!;
    assert.equal(call.id, 'call_x');
    assert.equal(call.name, 'search');
    assert.deepEqual(call.arguments, { query: 'harness' });
    assert.equal(call.rawArguments, '{"query":"harness"}');
    assert.equal(call.argumentError, undefined);
  });

  test('keeps tool calls ordered by their stream index', () => {
    const turn = assemble(
      toolCallTurn([
        { id: 'a', name: 'first', arguments: { n: 1 } },
        { id: 'b', name: 'second', arguments: { n: 2 } },
      ]),
    );
    assert.deepEqual(
      turn.toolCalls.map((call) => call.name),
      ['first', 'second'],
    );
  });

  test('flags invalid JSON arguments instead of throwing', () => {
    const turn = assemble([
      { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'search' },
      { type: 'tool-call-delta', index: 0, argumentsDelta: '{"query":' },
      { type: 'finish', reason: 'tool-calls' },
    ]);
    assert.equal(turn.toolCalls.length, 1);
    assert.match(turn.toolCalls[0]?.argumentError ?? '', /not valid JSON/);
  });

  test('rejects JSON that is not an object', () => {
    const turn = assemble([
      { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'search', argumentsDelta: '[1,2]' },
      { type: 'finish', reason: 'tool-calls' },
    ]);
    assert.match(turn.toolCalls[0]?.argumentError ?? '', /must be a JSON object/);
  });

  test('treats empty arguments as an empty object', () => {
    const turn = assemble([
      { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'ping' },
      { type: 'finish', reason: 'tool-calls' },
    ]);
    assert.deepEqual(turn.toolCalls[0]?.arguments, {});
    assert.equal(turn.toolCalls[0]?.argumentError, undefined);
  });

  test('normalizes stop + tool calls into tool-calls', () => {
    const turn = assemble([
      { type: 'tool-call-delta', index: 0, id: 'c', name: 'ping', argumentsDelta: '{}' },
      { type: 'finish', reason: 'stop' },
    ]);
    assert.equal(turn.finishReason, 'tool-calls');
  });

  test('normalizes tool-calls without any calls back to stop', () => {
    const turn = assemble([
      { type: 'text-delta', text: 'just text' },
      { type: 'finish', reason: 'tool-calls' },
    ]);
    assert.equal(turn.finishReason, 'stop');
  });

  test('defaults to tool-calls when the provider omits a finish reason', () => {
    const withCalls = assemble([{ type: 'tool-call-delta', index: 0, id: 'c', name: 'ping' }]);
    assert.equal(withCalls.finishReason, 'tool-calls');

    const withoutCalls = assemble([{ type: 'text-delta', text: 'hi' }]);
    assert.equal(withoutCalls.finishReason, 'stop');
  });

  test('flags a tool call without a name', () => {
    const turn = assemble([{ type: 'tool-call-delta', index: 0, id: 'c', argumentsDelta: '{}' }]);
    assert.match(turn.toolCalls[0]?.argumentError ?? '', /did not provide a tool name/);
  });
});
