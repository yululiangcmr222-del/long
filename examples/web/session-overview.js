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

/** @returns {string[][]} */
export function compactionRows(stats, translate = t) {
  if (!stats?.recent?.length) return [];
  const usage = tokens => tokens > 0 ? translate('overview.compactUsage', { tokens }) : '—';
  const rows = [[translate('overview.compactTotal'), usage(stats.totalTokens)]];
  if (stats.recovered) rows.unshift([translate('overview.compactStatus'), translate('overview.compactRecovered')]);
  for (const item of stats.recent) {
    const { tokensBefore: before, tokensAfter: after, durationMs, retries, reason } = item;
    const label = ['manual', 'threshold', 'overflow'].includes(reason) ? reason : 'legacy';
    const parts = [before > 0 && Number.isFinite(after)
      ? translate('overview.compactGain', { before, after, percent: (100 * (before - after) / before).toFixed(1) })
      : `${before} → —`];
    if (Number.isFinite(durationMs)) parts.push(translate('overview.compactDuration', { seconds: (durationMs / 1000).toFixed(1) }));
    if (retries) parts.push(translate('overview.compactRetries', { count: retries }));
    if (item.splitTurn) parts.push(translate('overview.compactSplit'));
    if (item.lastUsage?.totalTokens) parts.push(usage(item.lastUsage.totalTokens));
    if (item.completedAt) parts.push(item.completedAt);
    rows.push([translate(`overview.${label}`), parts.join(' · ')]);
  }
  return rows;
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
