import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateContextBudget } from '../packages/host/src/context-budget.ts';

test('counts the structured replay payload without double counting display reasoning', () => {
  const msg = { role: 'assistant', content: '', toolCalls: [] } as const;
  const base = { ...msg, reasoningSource: 'route', toolCalls: [] };
  const details = [{ type: 'reasoning.encrypted', data: 'x'.repeat(120000) }];
  const tokens = estimateContextBudget([base], []).estimatedInputTokens;
  assert.equal(estimateContextBudget([{ ...base, reasoningDetails: details, reasoning: 'display' }], [], {}, 'route').estimatedInputTokens,
    tokens + Math.ceil(Buffer.byteLength(JSON.stringify(details)) / 3));
  assert.equal(estimateContextBudget([{ ...base, reasoning: 'display', replayReasoning: 'abc' }], [], {}, 'route').estimatedInputTokens, tokens + 1);
});

test('estimates saved context separately from configured output reserve', () => {
  const base = estimateContextBudget([{ role: 'system', content: '项目约定' }], []);
  const budget = estimateContextBudget([
    { role: 'system', content: '项目约定' },
    { role: 'user', content: '看看这个截图', images: ['data:image/png;base64,' + 'A'.repeat(12_000)] },
    { role: 'tool', content: 'file contents', toolCallId: 'call-1', toolName: 'read', isError: false },
  ], [{ name: 'read', description: 'Read file', parameters: {} }], { contextWindow: 8192, maxOutputTokens: 1024 });
  assert.equal(base.contextWindow, 131_072);
  assert.equal(base.contextWindowSource, 'default');
  for (const contextWindow of [0, -1, NaN, Infinity]) {
    assert.equal(estimateContextBudget([], [], { contextWindow }).contextWindow, 131_072);
  }
  assert.equal(base.reservedOutputTokens, null);
  assert.equal(budget.contextWindow, 8192);
  assert.equal(budget.contextWindowSource, 'model');
  assert.equal(budget.reservedOutputTokens, 1024);
  assert.equal(budget.imageCount, 1);
  assert.ok(budget.estimatedInputTokens > base.estimatedInputTokens + 1024);
  assert.ok(budget.estimatedInputTokens < 2048, 'base64 should not count as text');
});
