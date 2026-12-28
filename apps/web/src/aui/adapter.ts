import type { ThreadMessageLike } from '@assistant-ui/react';

type MutableParts = Array<ThreadMessageLike['content'] extends infer C ? (C extends readonly (infer P)[] ? P : never) : never>;
import type { Snapshot } from '../api.ts';
import type { HistoryMessage } from '../history.ts';
import type { ToolCall } from '../stream.ts';
import type { Run } from '../runs.ts';
import { replyGroups } from '../tool-groups.ts';
import { pendingTools } from '../tool-batch.ts';

export type RunStats = NonNullable<Snapshot['runs']>[number];

export type LongToolItem = {
  call?: ToolCall;
  result?: HistoryMessage;
  index: number;
  since?: number;
  live?: boolean;
};

export type LongMessageMeta = {
  kind: 'user' | 'assistant' | 'steering';
  /** Absolute index of the first persisted message in the group. */
  index: number;
  /** Absolute indices of every persisted message in the group. */
  indices: number[];
  page: number;
  sessionId: string;
  revision: string;
  model?: string;
  run?: RunStats;
  content?: string;
  thoughts?: string;
  tools?: LongToolItem[];
  attachmentNames?: string[];
  imageSlots?: number[];
  imageIdentities?: Record<number, string>;
  images?: unknown[];
  steering?: { id: string; applied: boolean };
  error?: string;
  live?: boolean;
  truncated?: boolean;
  startedAt?: number;
  outputUnits?: number;
  progress?: Run['progress'];
  lastActivity?: number;
  feedbacks?: string[];
};

type MetaCarrier = { metadata?: { custom?: LongMessageMeta } };

const textPart = (text: string) => ({ type: 'text' as const, text });

/** Occurrence-scoped key so folds survive live → persisted transitions. */
export function toolFoldKey(tools: readonly LongToolItem[], index: number): string {
  const id = tools[index]?.call?.id ?? 'result';
  let occurrence = 0;
  for (let i = 0; i < index; i++) if ((tools[i]?.call?.id ?? 'result') === id) occurrence++;
  return `${occurrence}:${id}`;
}

function toolPart(item: LongToolItem, key: string): MutableParts[number] {
  const call = item.call;
  // Arguments stay on the Long item: assistant-ui would serialize `args` during
  // conversion, and closed diff cards must not pay for that.
  return {
    type: 'tool-call' as const,
    toolCallId: key,
    toolName: call?.name ?? 'tool',
    ...(item.result ? { result: item.result } : {}),
    ...(item.result?.isError ? { isError: true } : {}),
    artifact: { longTool: item },
  } as unknown as MutableParts[number];
}

function withMeta(message: ThreadMessageLike, meta: LongMessageMeta): ThreadMessageLike {
  return {
    ...message,
    ...(message.role === 'assistant' && meta.error
      ? { status: { type: 'incomplete', reason: 'error', error: meta.error } }
      : {}),
    metadata: { ...(message.metadata ?? {}), custom: meta },
  } as ThreadMessageLike;
}

/** Convert one persisted history page into assistant-ui messages. */
export function pageToMessages(data: Snapshot): ThreadMessageLike[] {
  const runs = new Map<number, RunStats>(data.runs?.map((run) => [run.messageIndex, run] as const));
  const groups = replyGroups(data.messages, data.offset, new Set(runs.keys()));
  const out: ThreadMessageLike[] = [];
  const base = { page: data.page, sessionId: data.session.id, revision: data.historyRevision, model: data.session.model };

  for (const indices of groups) {
    const first = data.messages[indices[0]!]!;
    const index = data.offset + indices[0]!;
    const absolute = indices.map((i) => data.offset + i);

    if (first.role === 'user') {
      const content = typeof first.displayContent === 'string'
        ? first.displayContent
        : typeof first.content === 'string' ? first.content : '';
      const meta: LongMessageMeta = {
        ...base,
        kind: first.steering ? 'steering' : 'user',
        index,
        indices: absolute,
        content,
        attachmentNames: first.attachmentNames,
        imageSlots: first.imageSlots,
        imageIdentities: first.imageIdentities,
        images: first.images,
        steering: first.steering,
      };
      out.push(withMeta({ id: `${first.steering ? 's' : 'u'}:${data.page}:${index}`, role: 'user', content: [textPart(content)] }, meta));

      const run = runs.get(index);
      if (run) {
        out.push(withMeta({ id: `r:${data.page}:${index}`, role: 'assistant', content: [] }, {
          ...base,
          kind: 'assistant',
          index,
          indices: [],
          run,
          error: run.error,
        }));
      }
      continue;
    }

    const texts: string[] = [];
    const thoughts: string[] = [];
    const tools: LongToolItem[] = [];
    const pending = pendingTools();
    let run = runs.get(index);
    for (const i of indices) {
      const part = data.messages[i]!;
      run = runs.get(data.offset + i) ?? run;
      if (part.role === 'assistant') {
        if (typeof part.content === 'string' && part.content.trim()) texts.push(part.content);
        if (part.reasoning) thoughts.push(part.reasoning);
        for (const call of part.toolCalls ?? []) {
          pending.add(call.id, tools.length);
          tools.push({ call, index: data.offset + i });
        }
      } else {
        const slot = pending.take(part.toolCallId);
        if (slot === undefined) tools.push({ result: part, index: data.offset + i });
        else tools[slot] = { ...tools[slot]!, result: part };
      }
    }
    const content = texts.join('\n\n');
    if (!thoughts.length && !content && !run && !tools.length) continue;

    const parts: MutableParts = [];
    if (thoughts.length) parts.push({ type: 'reasoning', text: thoughts.join('\n\n') });
    tools.forEach((item, slot) => parts.push(toolPart(item, toolFoldKey(tools, slot))));
    if (content) parts.push(textPart(content));

    out.push(withMeta({ id: `a:${data.page}:${index}`, role: 'assistant', content: parts }, {
      ...base,
      kind: 'assistant',
      index,
      indices: absolute,
      run,
      content,
      thoughts: thoughts.length ? thoughts.join('\n\n') : undefined,
      tools,
      error: run?.error,
    }));
  }
  return out;
}

/** Convert an in-flight run (local channel state or server preview) into messages. */
export function liveToMessages(run: Run, snapshot: Snapshot, options: { truncated?: boolean; running: boolean }): ThreadMessageLike[] {
  const base = { page: snapshot.page, sessionId: snapshot.session.id, revision: snapshot.historyRevision, model: snapshot.session.model };
  const promptMeta: LongMessageMeta = {
    ...base,
    kind: 'user',
    index: snapshot.offset + snapshot.messages.length,
    indices: [],
    content: run.prompt,
    attachmentNames: run.attachmentNames,
    images: run.images,
    live: true,
  };
  const out: ThreadMessageLike[] = [
    withMeta({ id: `live-user:${run.runId ?? 'pending'}`, role: 'user', content: [textPart(run.prompt)] }, promptMeta),
  ];

  const parts: MutableParts = [];
  if (run.reasoning) parts.push({ type: 'reasoning', text: run.reasoning });
  const liveTools: LongToolItem[] = (run.tools ?? []).map((item: NonNullable<Run['tools']>[number], slot: number) => ({ call: item.call, result: item.result as unknown as HistoryMessage | undefined, index: slot, since: item.since, live: true }));
  liveTools.forEach((item, slot) => parts.push(toolPart(item, toolFoldKey(liveTools, slot))));
  if (run.text) parts.push(textPart(run.text));

  const meta: LongMessageMeta = {
    ...base,
    kind: 'assistant',
    index: snapshot.offset + snapshot.messages.length,
    indices: [],
    content: run.text,
    thoughts: run.reasoning || undefined,
    tools: liveTools,
    error: run.error,
    live: true,
    truncated: options.truncated,
    startedAt: run.startedAt,
    outputUnits: run.outputUnits,
    progress: run.progress,
    lastActivity: run.lastActivity,
    feedbacks: run.feedbacks ?? (run.feedback ? [run.feedback] : []),
  };
  out.push(withMeta({
    id: `live-assistant:${run.runId ?? 'pending'}`,
    role: 'assistant',
    content: parts,
    status: options.running ? { type: 'running' } : { type: 'complete', reason: 'stop' },
  }, meta));
  return out;
}

export function buildThreadMessages(pages: readonly Snapshot[], live?: { run: Run; truncated?: boolean; running: boolean }): ThreadMessageLike[] {
  const messages = pages.flatMap(pageToMessages);
  if (live) messages.push(...liveToMessages(live.run, pages.at(-1)!, live));
  return messages;
}

export function messageMeta(state: { metadata?: { custom?: unknown } }): LongMessageMeta | undefined {
  return (state.metadata?.custom ?? undefined) as LongMessageMeta | undefined;
}

export type { MetaCarrier };
