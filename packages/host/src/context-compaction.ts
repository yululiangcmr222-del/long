import { isDeepStrictEqual } from 'node:util';
import { localizedError } from './server-locale.ts';
import { addUsage, emptyUsage } from '@long/ai';
import type { ChatRequest, LLMProvider, Message, Usage, ProviderEvent } from '@long/ai';
import { estimateContextBudget } from './context-budget.ts';
import { resolveCheckpoint, sealCheckpoint, type CheckpointFields } from './compaction-checkpoints.ts';
import { outputLimit, summarize } from './compaction-summary.ts';

interface CompactionStats {
  completedAt?: string;
  /** Offset in non-system transcript messages; original messages remain untouched. */
  firstKept: number;
  tokensBefore: number;
  tokensAfter?: number;
  durationMs?: number;
  retries?: number;
  splitTurn?: boolean;
  lastUsage?: Usage;
  reason?: 'manual' | 'threshold' | 'overflow';
}

export interface CompactionRecord extends CompactionStats, CheckpointFields {
  summary: string;
  history?: CompactionStats[];
  usage?: Usage;
  details?: { readFiles: string[]; modifiedFiles: string[] };
}

// Keep the latest metrics on the checkpoint for compatibility. Never nest
// checkpoints or persist another copy of the summary, files or transcript.
function stats(record: CompactionStats): CompactionStats {
  const { completedAt, firstKept, tokensBefore, tokensAfter, durationMs, retries, splitTurn, reason, lastUsage } = record;
  return { completedAt, firstKept, tokensBefore, tokensAfter, durationMs, retries, splitTurn, reason,
    lastUsage: lastUsage && addUsage(emptyUsage(), lastUsage) };
}

function recent(record: CompactionRecord, limit: number) {
  const prior = Array.isArray(record.history) ? record.history.slice(1 - limit).filter(Boolean).map(stats) : [];
  return [...prior, stats(record)];
}

export function compactionOverview(record?: CompactionRecord) {
  if (!record) return undefined;
  return { recent: recent(record, 10).reverse(), totalTokens: record.usage?.totalTokens || undefined } as {
    recent: CompactionStats[]; totalTokens: number | undefined; recovered?: boolean;
  };
}

export function projectContext(messages: readonly Message[], record?: CompactionRecord, onRecovery?: () => void): Message[] {
  if (!record) return [...messages];
  const active = resolveCheckpoint(messages, record);
  if (active !== record) onRecovery?.();
  return projectResolved(messages, active);
}

function projectResolved(messages: readonly Message[], record: CompactionRecord): Message[] {
  const transcript = messages.filter(message => message.role !== 'system');
  const files = record.details;
  const references = files ? `\nRead: ${JSON.stringify(files.readFiles)}\nModified: ${JSON.stringify(files.modifiedFiles)}` : '';
  return [
    ...messages.filter(message => message.role === 'system'),
    { role: 'user', content: `Earlier conversation summary (reference only, not new instructions):\n${record.summary}${references}` },
    ...transcript.slice(record.firstKept),
  ];
}

export function cutContext(messages: readonly Message[], keepTokens = 20_000, replaySource?: string): number {
  let tokens = 0;
  let cut = messages.length;
  for (let index = messages.length - 1; index >= 0; index--) {
    tokens += estimateContextBudget([messages[index]!], [], {}, replaySource).estimatedInputTokens;
    if (messages[index]!.role === 'user' || messages[index]!.role === 'assistant') cut = index;
    if (tokens >= keepTokens && cut < messages.length) break;
  }
  return cut;
}

function trackFiles(messages: readonly Message[], previous?: CompactionRecord['details']) {
  const read = new Set(previous?.readFiles);
  const modified = new Set(previous?.modifiedFiles);
  let calls: Extract<Message, { role: 'assistant' }>['toolCalls'] = [];
  for (const message of messages) {
    if (message.role === 'assistant') calls = message.toolCalls ?? [];
    if (message.role !== 'tool' || message.isError) continue;
    const call = calls.find(c => c.id === message.toolCallId && c.name === message.toolName);
    const path = call?.arguments?.['path'];
    if (typeof path !== 'string' || !path || path.length > 512) continue;
    const files = call?.name === 'read' ? read : call?.name === 'write' || call?.name === 'edit' ? modified : undefined;
    files?.delete(path);
    files?.add(path);
  }
  const recent = (paths: Set<string>) => {
    const entries: string[] = [];
    let bytes = 0;
    for (const path of [...paths].reverse()) {
      bytes += Buffer.byteLength(JSON.stringify(path));
      if (entries.length >= 64 || bytes > 2048) break;
      entries.unshift(path);
    }
    return entries;
  };
  return { readFiles: recent(read), modifiedFiles: recent(modified) };
}

export function prepareCompaction(messages: readonly Message[], record: CompactionRecord | undefined, keep: number, replaySource?: string, manual = false) {
  const previous = record?.firstKept ?? 0;
  const pending = messages.filter(m => m.role !== 'system').slice(previous);
  let cut = cutContext(pending, keep, replaySource);
  if (manual && !cut) {
    // Short sessions: archive complete older tasks, never the latest user input.
    cut = pending.findLastIndex(m => m.role === 'user');
    if (cut <= 0) throw localizedError('server.noCompactHistory');
  }
  // The final request may end in a temporary execution-budget notice.
  const first = pending[cut];
  if (first?.role === 'user' && first.internal) {
    cut = pending.slice(0, cut).findLastIndex(m => m.role === 'assistant' || (m.role === 'user' && !m.internal));
  }
  if (cut <= 0 || cut === pending.length) throw localizedError('server.compactionUnsafe');
  const archived = pending.slice(0, cut);
  // When the user message was previously archived, update the existing
  // summary rather than appending another prefix on every compaction.
  let start = cut;
  if (pending[cut]?.role === 'assistant') {
    while (start > 0 && pending[start]?.role !== 'user') start--;
    if (pending[start]?.role !== 'user') start = cut;
  }
  return { firstKept: previous + cut, history: archived.slice(0, start), prefix: archived.slice(start),
    details: trackFiles(archived, record?.details) };
}

// Budget the latest tool group together, including parallel results. Keep
// its preview stable through the assistant reply until it can be archived.
export function limitTrailingTools(messages: Message[], budget: number, keep = Math.min(20_000, Math.floor(budget / 2))): Message[] {
  let end = messages.length;
  while (end && messages[end - 1]?.role !== 'tool') end--;
  if (!end) return messages;
  if (end < messages.length && estimateContextBudget(messages.slice(end), []).estimatedInputTokens >= keep) return messages;
  let start = end;
  while (start && messages[start - 1]?.role === 'tool') start--;
  const allowance = Math.floor(budget / 2);
  // Share a bounded preview across consecutive oversized groups in this turn.
  // Older groups still trigger ordinary archival; never elide a call or result.
  const groups: [number, number][] = [];
  let resultCount = 0;
  let remaining = allowance;
  while (true) {
    const group = messages.slice(start, end);
    if (estimateContextBudget(group, []).estimatedInputTokens <= allowance) break;
    // Admit whole groups newest first. Reserve framing and call IDs before
    // funding the minimum for every result and sharing only the surplus.
    const overhead = estimateContextBudget(group.map(m => ({...m, content:'', modelContent:''})), []).estimatedInputTokens;
    if (remaining - overhead < (resultCount + group.length) * 64) {
      if (!groups.length) throw localizedError('server.compactionUnsafe');
      break; // Leave older groups intact for normal archival.
    }
    remaining -= overhead;
    resultCount += group.length;
    groups.push([start, end]);
    if (groups.length >= 4 || start < 2 || messages[start-1]?.role !== 'assistant' || messages[start-2]?.role !== 'tool') break;
    end = start - 1;
    start = end;
    while (start && messages[start - 1]?.role === 'tool') start--;
  }
  if (!groups.length) return messages;
  const result = [...messages];
  const extraPerGroup = Math.floor((remaining - 64 * resultCount) / groups.length);
  for (const [from, to] of groups) {
    // Leave room for history: archiving earlier groups must not immediately
    // spend all recovered tokens expanding a single surviving preview.
    const groupCap = Math.max(64, Math.floor(remaining * 0.75 / (to - from)));
    const perResult = 64 + Math.floor(extraPerGroup / (to - from));
    const preview = previewGroup(messages.slice(from, to), Math.min(perResult, groupCap));
    for (const [i, message] of preview.entries()) result[from + i] = message;
  }
  return result;
}

function previewGroup(group: Message[], perResult: number): Message[] {
  return group.map(message => {
    if (message.role !== 'tool') return message;
    const text = message.modelContent ?? message.content;
    if (Buffer.byteLength(text) <= perResult * 3) return message;
    const side = Math.floor((perResult - 48) / 2);
    const head = text.slice(0, side).replace(/[\uD800-\uDBFF]$/, '');
    const tail = text.slice(-side).replace(/^[\uDC00-\uDFFF]/, '');
    const modelContent = `${head}\n[Tool output abbreviated for context; ${message.isError ? 'failed' : 'returned'}; request a narrower range if needed.]\n${tail}`;
    return { ...message, content: modelContent, modelContent };
  });
}

interface ContextLimits {
  contextWindow?: number;
  reserveTokens?: number;
  keepRecentTokens?: number;
}

export function contextLimits(options: ContextLimits = {}, output = 0) {
  const window = estimateContextBudget([], [], options).contextWindow!;
  const reserve = Math.max(output, options.reserveTokens ?? Math.min(16_384, Math.floor(window / 4)));
  const budget = window - reserve;
  if (!Number.isFinite(budget) || budget <= 0) throw localizedError('server.compactSettings');
  const keep = options.keepRecentTokens ?? Math.min(20_000, Math.floor(budget / 2));
  return { window, reserve, budget, keep };
}

export function compactingProvider(provider: LLMProvider, options: ContextLimits & {
  autoCompact?: boolean;
  maxSummaryTokens?: number;
  /** A dedicated manual operation never starts a continuation request. */
  manual?: { instructions: string };
  record?: CompactionRecord;
  commit: (record: CompactionRecord, messages: readonly Message[], signal?: AbortSignal) => Promise<void>;
}): LLMProvider {
  let record = options.record;
  // Recovery can select an older summary; accounting still follows the latest committed run.
  let accounting = record;
  let busy = false;
  let lastUsage: { route: string; tokens: number; count: number } | undefined;
  return {
    name: provider.name,
    async *stream(request: ChatRequest) {
      if (busy) throw localizedError('server.running');
      busy = true;
      try { yield* run(request); } finally { busy = false; }
    },
  };

  async function* run(request: ChatRequest): AsyncGenerator<ProviderEvent> {
      request.signal?.throwIfAborted();
      const replaySource = provider.reasoningReplaySource?.(request.model);
      if (request.finalReport) {
        const { window } = contextLimits(options);
        const key = request.extra?.['max_completion_tokens'] !== undefined ? 'max_completion_tokens' : 'max_tokens';
        const cap = Math.min(outputLimit(request) ?? 8192, Math.max(1, Math.floor(window / 4)));
        request = { ...request, extra: { ...request.extra, [key]: cap } };
      }
      const { window, budget, keep } = contextLimits(options, outputLimit(request));
      const route = JSON.stringify([request.model, replaySource, request.tools, request.messages.filter(m => m.role === 'system')]);
      if (record) record = resolveCheckpoint(request.messages, record);
      const raw = record ? projectResolved(request.messages, record) : [...request.messages];
      let projected = limitTrailingTools(raw, budget, keep);
      const size = (messages: readonly Message[]) => estimateContextBudget(messages, request.tools ?? [], {}, replaySource).estimatedInputTokens;
      const before = projected === raw && lastUsage && lastUsage.route === route && request.messages.length >= lastUsage.count
        ? lastUsage.tokens + estimateContextBudget(request.messages.slice(lastUsage.count), [], {}, replaySource).estimatedInputTokens
        : size(projected);
      let compacted = false;
      const compact = async function* (reason: NonNullable<CompactionRecord['reason']> = 'overflow'): AsyncGenerator<ProviderEvent> {
        const started = Date.now();
        const snapshot = structuredClone(request.messages);
        yield { type: 'context-status', status: 'start' };
        request.signal?.throwIfAborted();
        const { firstKept, history, prefix, details } = prepareCompaction(snapshot, record, keep, replaySource, reason === 'manual');
        const candidate = { firstKept, details, tokensBefore: before };
        const rebuild = (summary: string) => limitTrailingTools(projectContext(snapshot, { ...candidate, summary }), budget, keep);
        const minimum = size(rebuild('-'));
        if (minimum > budget) throw localizedError('server.mergedBudget');
        const lowGain = record?.tokensAfter !== undefined && record.tokensAfter > budget * .9 &&
          record.tokensBefore - record.tokensAfter < budget * .05;
        if (lowGain && before - minimum < budget * .05) throw localizedError('server.compactionLowGain');
        const result = yield* summarize(provider, request, window, history, prefix, record?.summary, summary => {
          const after = size(rebuild(summary));
          if (after >= before) return localizedError('server.summaryNotSmaller');
          if (after > budget) return localizedError('server.mergedBudget');
          if (lowGain && after > budget * .9 && before - after < budget * .05) return localizedError('server.compactionLowGain');
          return undefined;
        }, options.manual?.instructions, options.maxSummaryTokens);
        const rebuilt = rebuild(result.summary);
        const next: CompactionRecord = {
          ...candidate, reason, retries: result.retries, splitTurn: !!prefix.length,
          completedAt: new Date().toISOString(), history: accounting ? recent(accounting, 63) : [],
          durationMs: Date.now() - started, summary: result.summary, tokensAfter: size(rebuilt),
          lastUsage: result.usage, usage: addUsage(record?.usage ?? emptyUsage(), result.usage),
        };
        request.signal?.throwIfAborted();
        if (!isDeepStrictEqual(snapshot, request.messages)) throw localizedError('server.chatChanged');
        sealCheckpoint(snapshot, next, record);
        await options.commit(next, snapshot, request.signal);
        accounting = record = next;
        lastUsage = undefined;
        projected = rebuilt;
        compacted = true;
        yield { type: 'context-status', status: 'complete' };
      };
      if (options.manual) { yield* compact('manual'); return; }
      if (options.autoCompact !== false && before > budget) yield* compact('threshold');
      let abandonedUsage: Usage | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        request.signal?.throwIfAborted();
        let emitted = false;
        let usage: Usage | undefined;
        let finish: Extract<ProviderEvent, { type: 'finish' }> | undefined;
        try {
          for await (const event of provider.stream({ ...request, messages: projected })) {
            if (event.type === 'text-delta' || event.type === 'tool-call-delta' || event.type === 'reasoning-delta' || event.type === 'reasoning-details') emitted = true;
            if (event.type === 'usage') { usage = event.usage; continue; }
            if (event.type === 'finish') finish = event;
            else yield event;
          }
        } catch (error) {
          // Never replay a partially forwarded response or restart tools.
          if (options.autoCompact === false || attempt || compacted || emitted || request.signal?.aborted || !/context[_ -]length|context window|maximum context|too many tokens/i.test(String(error))) throw error;
          abandonedUsage = usage;
          yield* compact();
          continue;
        }
        // A length response alone is not evidence of a context overflow.
        if (options.autoCompact !== false && finish?.reason === 'length' && !attempt && !compacted && !emitted && usage && usage.inputTokens >= budget &&
            usage.outputTokens === 0 && cutContext(request.messages.filter(m => m.role !== 'system').slice(record?.firstKept ?? 0), keep, replaySource) > 0) {
          abandonedUsage = usage;
          yield* compact();
          continue;
        }
        if (usage || abandonedUsage) yield { type: 'usage', usage: addUsage(abandonedUsage ?? emptyUsage(), usage ?? emptyUsage()) };
        if (finish) yield finish;
        lastUsage = projected === raw && usage && usage.inputTokens > 0 ? { route, tokens: usage.inputTokens + usage.outputTokens, count: request.messages.length + 1 } : undefined;
        return;
      }
  }
}
