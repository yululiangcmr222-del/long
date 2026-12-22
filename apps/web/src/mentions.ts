export type MentionToken = { start: number; path: string; query: string; quoted: boolean };

/** Resolves an `@file` token immediately before the caret. */
export function mentionAt(text: string, caret: number): MentionToken | null {
  const match = /(?:^|\s)@(?:"([^"\n]*)|([^\s"@]*))$/.exec(text.slice(0, caret));
  if (!match) return null;
  const quoted = match[1] !== undefined;
  const value = match[1] ?? match[2] ?? '';
  const slash = value.lastIndexOf('/');
  return { start: caret - value.length - (quoted ? 2 : 1), path: value.slice(0, slash + 1), query: value.slice(slash + 1), quoted };
}

/** Replacement text and caret offset for a picked file or directory. */
export function mentionText(path: string, directory: boolean, quoted = false): { text: string; caret: number } {
  const value = path + (directory ? '/' : '');
  const quote = quoted || /\s/.test(value);
  const text = `@${quote ? '"' : ''}${value}${quote ? '"' : ''}${directory ? '' : ' '}`;
  return { text, caret: text.length - (directory && quote ? 1 : 0) };
}
