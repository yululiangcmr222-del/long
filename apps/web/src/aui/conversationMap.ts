import type { ThreadMessage } from '@assistant-ui/react';
import { t } from '@long/shared/i18n';
import { outlineLabel } from '../outline.ts';

export const TITLE_LENGTH = 72;
export const PREVIEW_LENGTH = 240;

export interface ConversationMapEntry {
  id: string;
  title: string;
  preview?: string;
}

type SummaryLabel =
  | { kind: 'tool'; name: string }
  | { kind: 'tools'; count: number }
  | {
      kind:
        | 'reasoning'
        | 'image'
        | 'file'
        | 'attachment'
        | 'message'
        | 'response';
    };

type MessageSummary = {
  hasText: boolean;
  title: string;
  answerPreview: string;
  questionPreview: string;
  label: SummaryLabel;
};

const labelText = (label: SummaryLabel): string => {
  switch (label.kind) {
    case 'tool':
      return label.name;
    case 'tools':
      return t('tools.calls', { count: label.count });
    case 'reasoning':
      return t('reader.reasoning');
    case 'image':
      return t('activity.outlineImage');
    case 'file':
      return t('activity.outlineFile');
    case 'attachment':
      return t('activity.outlineAttachment');
    case 'message':
      return t('activity.outlineMessage');
    case 'response':
      return t('activity.outlineResponse');
  }
};

/** Cuts on a word boundary so a title never splits a word. */
const cutAtWord = (text: string, limit: number) => {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const boundary = head.lastIndexOf(' ');
  return boundary > limit / 2 ? head.slice(0, boundary) : head;
};

const summarizeMessage = (message: ThreadMessage): MessageSummary => {
  const content = message.content;
  const textParts: string[] = [];
  const tools: string[] = [];
  let hasReasoning = false;
  let hasImage = false;
  let hasFile = false;

  for (const part of content) {
    switch (part.type) {
      case 'text':
        textParts.push(part.text);
        break;
      case 'tool-call':
        tools.push(part.toolName);
        break;
      case 'reasoning':
        hasReasoning = true;
        break;
      case 'image':
        hasImage = true;
        break;
      case 'file':
        hasFile = true;
        break;
    }
  }

  // A composer submission carries its files in `attachments` and leaves
  // `content` empty, so both places decide an attachment-only turn's label.
  const attachments = message.attachments ?? [];
  for (const attachment of attachments) {
    if (attachment.type === 'image') hasImage = true;
    if (attachment.type === 'file') hasFile = true;
  }
  // Long keeps deferred images and uploaded file names in its message
  // metadata; the assistant-ui conversion currently exposes an empty text
  // part rather than image/file parts for those messages.
  const custom = message.metadata?.custom as {
    images?: unknown[];
    imageSlots?: number[];
    attachmentNames?: string[];
  } | undefined;
  if ((custom?.images?.length ?? 0) > 0 || (custom?.imageSlots?.length ?? 0) > 0) hasImage = true;
  if ((custom?.attachmentNames?.length ?? 0) > 0) hasFile = true;

  const text = textParts.join('\n').trim();
  const lines = text
    .split('\n')
    .map((line) => plainInline(line.replace(/^[\s#>*`-]+/, '').trim()))
    .filter(Boolean);

  let label: SummaryLabel;
  if (tools.length === 1) label = { kind: 'tool', name: tools[0]! };
  else if (tools.length > 1) label = { kind: 'tools', count: tools.length };
  else if (hasReasoning) label = { kind: 'reasoning' };
  else if (hasImage) label = { kind: 'image' };
  else if (hasFile) label = { kind: 'file' };
  else if (content.length + attachments.length > 0)
    label = { kind: 'attachment' };
  else label = { kind: message.role === 'user' ? 'message' : 'response' };

  const first = lines[0] ?? '';
  return {
    hasText: text.length > 0,
    // Redaction and truncation happen in `describe` so a long secret is never
    // cut below the identifier threshold before it can be hidden.
    title: first,
    answerPreview: lines.join(' ').trim(),
    questionPreview: [first.slice(cutAtWord(first, TITLE_LENGTH).length), ...lines.slice(1)]
      .join(' ')
      .trim(),
    label,
  };
};

const summaries = new WeakMap<ThreadMessage, MessageSummary>();

/**
 * Turns inline markdown into the plain prose an outline preview can show
 * without exposing its syntax (`**`, backticks, link targets). The message
 * itself keeps its full Markdown; only the short summary is flattened.
 */
const plainInline = (line: string) =>
  line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
    .replace(/(^|[\s(])\*(?=\S)([^*\n]*?\S)\*(?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/(^|[\s(])_(?=\S)([^_\n]*?\S)_(?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/`+([^`]*?)`+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

const summaryOf = (message: ThreadMessage) => {
  let summary = summaries.get(message);
  if (!summary) {
    summary = summarizeMessage(message);
    summaries.set(message, summary);
  }
  return summary;
};

/** A user message and the assistant messages answering it. */
export type Turn = {
  head: ThreadMessage;
  members: ThreadMessage[];
  endIndex: number;
};

export type ConversationProjection = {
  locale: string;
  messages: readonly ThreadMessage[];
  turns: readonly Turn[];
  entries: readonly ConversationMapEntry[];
  turnOf: ReadonlyMap<string, string>;
  turnKey: string;
};

const isSteeringNote = (message: ThreadMessage) =>
  (message.metadata?.custom as { kind?: unknown } | undefined)?.kind ===
  'steering';

const hasSameStructure = (
  previous: ConversationProjection,
  turns: readonly Turn[],
  reusableTurns: number,
) => {
  if (previous.turns.length !== turns.length) return false;

  for (let index = reusableTurns; index < turns.length; index++) {
    const before = previous.turns[index]!;
    const after = turns[index]!;
    if (before.head.id !== after.head.id) return false;
    if (before.members.length !== after.members.length) return false;
    for (
      let memberIndex = 0;
      memberIndex < after.members.length;
      memberIndex++
    ) {
      if (before.members[memberIndex]!.id !== after.members[memberIndex]!.id) {
        return false;
      }
    }
  }

  return true;
};

const describe = ({ head, members }: Turn): ConversationMapEntry => {
  const headSummary = summaryOf(head);

  // What the turn asked names it; what it answered is the useful preview, and
  // a turn still being answered falls back to the rest of its own text.
  const answer = members.find(
    (member) => member !== head && summaryOf(member).hasText,
  );
  const preview = answer
    ? summaryOf(answer).answerPreview
    : headSummary.questionPreview;

  return {
    id: head.id,
    title: outlineLabel(
      headSummary.title || labelText(headSummary.label),
      TITLE_LENGTH,
    ),
    ...(preview ? { preview: outlineLabel(preview, PREVIEW_LENGTH) } : {}),
  };
};

export const projectConversation = (
  messages: readonly ThreadMessage[],
  previous: ConversationProjection | undefined,
  locale: string,
): ConversationProjection => {
  let firstChanged = 0;
  if (previous) {
    const sharedLength = Math.min(previous.messages.length, messages.length);
    while (
      firstChanged < sharedLength &&
      previous.messages[firstChanged] === messages[firstChanged]
    ) {
      firstChanged++;
    }

    if (
      firstChanged === messages.length &&
      messages.length === previous.messages.length &&
      previous.locale === locale
    ) {
      return { ...previous, messages };
    }
  }

  let reusableTurns = 0;
  if (previous) {
    while (
      reusableTurns < previous.turns.length &&
      previous.turns[reusableTurns]!.endIndex < firstChanged
    ) {
      reusableTurns++;
    }

    const boundary =
      reusableTurns > 0 ? previous.turns[reusableTurns - 1]!.endIndex + 1 : 0;
    for (let index = boundary; index < messages.length; index++) {
      const role = messages[index]!.role;
      if (role !== 'user' && role !== 'assistant') continue;
      if (role === 'assistant' && reusableTurns > 0) reusableTurns--;
      break;
    }
  }

  const startIndex =
    previous && reusableTurns > 0
      ? previous.turns[reusableTurns - 1]!.endIndex + 1
      : 0;
  const turns = previous
    ? previous.turns.slice(0, reusableTurns)
    : ([] as Turn[]);

  for (let index = startIndex; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    if (isSteeringNote(message)) continue;
    const current = turns.at(-1);
    if (message.role === 'user' || !current) {
      turns.push({ head: message, members: [message], endIndex: index });
    } else {
      current.members.push(message);
      current.endIndex = index;
    }
  }

  const localeReusable = previous?.locale === locale;
  const entries =
    previous && localeReusable
      ? previous.entries.slice(0, reusableTurns)
      : ([] as ConversationMapEntry[]);
  for (
    let index = localeReusable ? reusableTurns : 0;
    index < turns.length;
    index++
  ) {
    entries.push(describe(turns[index]!));
  }

  if (previous && hasSameStructure(previous, turns, reusableTurns)) {
    return {
      locale,
      messages,
      turns,
      entries,
      turnOf: previous.turnOf,
      turnKey: previous.turnKey,
    };
  }

  const turnOf = new Map<string, string>();
  for (const turn of turns) {
    for (const member of turn.members) turnOf.set(member.id, turn.head.id);
  }

  return {
    locale,
    messages,
    turns,
    entries,
    turnOf,
    turnKey: turns.map((turn) => turn.head.id).join(' '),
  };
};
