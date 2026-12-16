import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compactionOverview } from '../examples/context-compaction.ts';
import { compactionRows, describeContextBudget, summarizeSession } from '../examples/web/session-overview.js';

test('compaction overview limits recent entries, separates total usage and handles legacy checkpoints', () => {
  const legacy = { summary: 'private', firstKept: 1, tokensBefore: 100 };
  const history = Array.from({ length: 70 }, (_, i) => ({ ...legacy, firstKept: i + 1 }));
  const stats = compactionOverview({ ...legacy, history, firstKept: 71, reason: 'overflow', tokensAfter: 25,
    durationMs: 1200, retries: 1, splitTurn: true, lastUsage: { inputTokens: 15, outputTokens: 5, totalTokens: 20 },
    usage: { inputTokens: 900, outputTokens: 100, totalTokens: 1000 } });
  assert.deepEqual(stats?.recent.map(item => item.firstKept), [71,70,69,68,67,66,65,64,63,62]);
  assert.doesNotMatch(JSON.stringify(stats), /private/);
  const rows = compactionRows(stats);
  assert.match(rows[0]![1]!, /1000/);
  assert.deepEqual(rows[1], ['溢出恢复', '约 100 → 25，释放 75.0% · 1.2 秒 · 重试 1 次 · 任务前缀 · 已上报 20 Token']);
  assert.deepEqual(rows[2], ['旧记录', '100 → —']);
  assert.deepEqual(compactionRows(undefined), []);
});

test('overview distinguishes linked tool calls, messages, and cached input', () => {
  const { counts, usage } = summarizeSession([
    { role: 'system' }, { role: 'user' }, { role: 'assistant', toolCalls: [{}, {}] }, { role: 'tool' },
  ], [{ usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, cacheReadTokens: 80 } },
    { usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 } }]);
  assert.deepEqual(counts, { user: 1, assistant: 1, toolCalls: 2, toolResults: 1, total: 3 });
  assert.deepEqual(usage, { input: 120, output: 25, total: 145, cacheRead: 80 });
});

test('threshold uses input plus reserve, and unknown window cannot trigger it', () => {
  const estimate = describeContextBudget({ estimatedInputTokens: 75, contextWindow: 100, reservedOutputTokens: 10 });
  assert.deepEqual(estimate, { inputPercent: 75, budgetPercent: 85, high: true, status: '已达预警阈值' });
  assert.equal(describeContextBudget({ estimatedInputTokens: 75, contextWindow: null, reservedOutputTokens: null })?.status, '窗口未知');
});

test('overview toggle is in the header and controls the collapsed panel', () => {
  const html = readFileSync(new URL('../examples/web/index.html', import.meta.url), 'utf8');
  assert.match(html, /<header class="topbar">(?:(?!<\/header>)[\s\S])*id="context-budget"[^>]*aria-expanded="false"[^>]*aria-controls="session-overview"/);
  assert.match(html, /id="session-overview"[^>]*\bhidden>/);
});
