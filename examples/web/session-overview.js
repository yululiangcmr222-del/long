import { t } from './i18n.js';
export function summarizeSession(messages, runs) {
  const counts = { user: 0, assistant: 0, toolCalls: 0, toolResults: 0, total: 0 };
  for (const message of messages) {
    if (message.role === 'system') continue;
    counts.total++;
    if (message.role === 'user') counts.user++;
    if (message.role === 'assistant') {
      counts.assistant++;
      counts.toolCalls += message.toolCalls?.length ?? 0;
    }
    if (message.role === 'tool') counts.toolResults++;
  }
  const usage = { input: 0, output: 0, total: 0, cacheRead: null };
  for (const { usage: run } of runs) {
    usage.input += run.inputTokens;
    usage.output += run.outputTokens;
    usage.total += run.totalTokens;
    if (typeof run.cacheReadTokens === 'number') {
      usage.cacheRead = (usage.cacheRead ?? 0) + run.cacheReadTokens;
    }
  }
  return { counts, usage };
}

export function describeContextBudget(budget) {
  if (!budget) return null;
  const { estimatedInputTokens: input, contextWindow: window, reservedOutputTokens: reserve } = budget;
  const budgetPercent = window ? 100 * (input + (reserve ?? 0)) / window : null;
  return {
    inputPercent: window ? 100 * input / window : null,
    budgetPercent,
    status: t(budgetPercent === null ? 'overview.unknown' : budgetPercent >= 85 ? 'overview.high' : 'overview.normal'),
    high: budgetPercent !== null && budgetPercent >= 85,
  };
}
