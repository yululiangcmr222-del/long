import type { EditDiffData } from './diffModel.ts';
import { parseEditDiff } from './diffModel.ts';
import type { HistoryMessage } from './history.ts';

/** A line in the shape expected by assistant-ui's CodeDiff element. */
export type WorkbenchDiffLine = {
  kind: 'context' | 'added' | 'removed';
  text: string;
};

export type WorkbenchDiff = {
  additions: number;
  deletions: number;
  lines: WorkbenchDiffLine[];
  truncated: boolean;
};

export type WorkbenchArtifact = {
  /** Workspace-relative path as reported by the coding tools, using `/` separators. */
  path: string;
  name: string;
  /** Successful write/edit calls for this path in the loaded conversation. */
  count: number;
  lastKind: 'edit' | 'write';
  /** Structured diff from the latest edit result, when the tool returned one. */
  diff?: WorkbenchDiff;
  bytesWritten?: number;
};

export type WorkbenchLink = {
  url: string;
  host: string;
  title: string;
  description?: string;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function normalizePath(value: string): string {
  let path = value.trim().replace(/\\/g, '/');
  while (path.startsWith('./')) path = path.slice(2);
  return path;
}

export function artifactName(path: string): string {
  const normalized = normalizePath(path);
  return normalized.split('/').filter(Boolean).at(-1) ?? normalized;
}

/** Turn Long's structured edit diff into the flat unified lines CodeDiff renders. */
export function toWorkbenchDiff(diff: EditDiffData): WorkbenchDiff {
  const lines: WorkbenchDiffLine[] = [];
  let additions = 0;
  let deletions = 0;
  for (const row of diff.rows) {
    if (row.kind === 'gap') {
      lines.push({ kind: 'context', text: '…' });
      continue;
    }
    if (row.kind === 'context') {
      if (row.newText !== null) lines.push({ kind: 'context', text: row.newText });
      continue;
    }
    if (row.oldText !== null) {
      lines.push({ kind: 'removed', text: row.oldText });
      deletions++;
    }
    if (row.newText !== null) {
      lines.push({ kind: 'added', text: row.newText });
      additions++;
    }
  }
  return { additions, deletions, lines, truncated: diff.truncated };
}

/**
 * Collect files created or changed by the conversation's write/edit tools.
 * The most recently changed file comes first. Pending and failed calls are
 * deliberately excluded: they did not produce a file artifact.
 */
export function collectArtifacts(messages: readonly HistoryMessage[]): WorkbenchArtifact[] {
  const results = new Map<string, HistoryMessage>();
  for (const message of messages) {
    if (message.toolCallId) results.set(message.toolCallId, message);
  }
  const byPath = new Map<string, WorkbenchArtifact>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.name !== 'edit' && call.name !== 'write') continue;
      const result = results.get(call.id);
      if (!result || result.isError) continue;
      const args = asRecord(call.arguments);
      const response = asRecord(result.displayContent ?? result.content);
      const rawPath = typeof args?.path === 'string' ? args.path
        : typeof response?.path === 'string' ? response.path : undefined;
      if (!rawPath) continue;
      const path = normalizePath(rawPath);
      if (!path) continue;
      let diff: WorkbenchDiff | undefined;
      if (call.name === 'edit') {
        const parsed = parseEditDiff(result.displayContent ?? result.content ?? '');
        if (parsed) diff = toWorkbenchDiff(parsed);
      }
      const previous = byPath.get(path);
      const next: WorkbenchArtifact = {
        path,
        name: artifactName(path),
        count: (previous?.count ?? 0) + 1,
        lastKind: call.name,
      };
      if (diff) next.diff = diff;
      if (typeof response?.bytesWritten === 'number') next.bytesWritten = response.bytesWritten;
      // Re-insert so Map order always reflects the latest change to the file.
      byPath.delete(path);
      byPath.set(path, next);
    }
  }
  return [...byPath.values()].reverse();
}

const MARKDOWN_LINK = /\[([^\]\n]{1,160})\]\((https?:\/\/[^\s)]+)(?:\s+"[^"]*")?\)/g;
const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;
const TRAILING_URL_PUNCTUATION = /[.,;:!?，。；：！？、)\]}》」』]+$/;

function cleanUrl(raw: string): string {
  return raw.replace(TRAILING_URL_PUNCTUATION, '');
}

/** Extract HTTP(S) links from the loaded user and assistant prose, newest last. */
export function collectLinks(messages: readonly HistoryMessage[]): WorkbenchLink[] {
  const found = new Map<string, WorkbenchLink>();
  for (const message of messages) {
    if (message.role !== 'assistant' && message.role !== 'user') continue;
    const text = message.displayContent ?? message.content;
    if (typeof text !== 'string' || !text.includes('http')) continue;
    const titles = new Map<string, string>();
    for (const match of text.matchAll(MARKDOWN_LINK)) {
      const cleaned = cleanUrl(match[2]!);
      try {
        titles.set(new URL(cleaned).href, match[1]!.replace(/\s+/g, ' ').trim());
      } catch {
        /* Ignore a malformed markdown destination. */
      }
    }
    for (const match of text.matchAll(URL_PATTERN)) {
      const cleaned = cleanUrl(match[0]);
      let parsed: URL;
      try {
        parsed = new URL(cleaned);
      } catch {
        continue;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      const url = parsed.href;
      if (found.has(url)) continue;
      const host = parsed.host.replace(/^www\./, '');
      const rest = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      const description = rest && rest !== '/' ? rest : undefined;
      found.set(url, {
        url,
        host,
        title: titles.get(url) || host,
        ...(description ? { description } : {}),
      });
      if (found.size >= 50) return [...found.values()];
    }
  }
  return [...found.values()];
}
