type Span = { start: number; end: number; text: string };
type Row = { unchangedLines?: number; oldLine: number | null; newLine: number | null; oldText: string | null; newText: string | null; kind: 'context' | 'change' | 'gap' };

/** Use validated edit offsets, not a quadratic whole-file comparison. */
export function buildEditDiff(original: string, spans: readonly Span[]) {
  const starts = [0];
  for (let i = 0; i < original.length; i++) if (original[i] === '\n') starts.push(i + 1);
  const lineAt = (offset: number) => {
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) { const mid = (lo + hi) >>> 1; if (starts[mid]! <= offset) lo = mid; else hi = mid; }
    return lo;
  };
  const groups: { first: number; last: number; spans: Span[] }[] = [];
  for (const span of spans) {
    const first = Math.max(0, lineAt(span.start) - 3);
    const last = Math.min(starts.length, lineAt(span.end) + 4);
    const previous = groups.at(-1);
    if (previous && first <= previous.last) { previous.last = Math.max(previous.last, last); previous.spans.push(span); }
    else groups.push({ first, last, spans: [span] });
  }
  let tail = '', cursor = original.length;
  for (const span of [...spans].reverse()) {
    tail = original.slice(span.end, cursor) || span.text;
    if (tail) break;
    cursor = span.start;
  }
  if (!tail) tail = original.slice(0, cursor);
  const before = original.endsWith('\n'), after = tail.endsWith('\n');
  const eof = before === after ? undefined : { before, after };
  const rows: Row[] = [];
  let truncated = false, bytes = 96, delta = 0, previousEnd = 0;
  const add = (row: Row) => {
    const size = Buffer.byteLength(JSON.stringify(row), 'utf8') + 1;
    if (rows.length >= 200 || bytes + size > 12 * 1024) { truncated = true; return false; }
    rows.push(row); bytes += size; return true;
  };
  const lines = (text: string) => {
    if (!text) return [];
    const result = text.replace(/\r\n/g, '\n').split('\n');
    if (text.endsWith('\n')) result.pop();
    return result;
  };
  for (const group of groups) {
    if (group.first > previousEnd && !add({ oldLine: null, newLine: null, oldText: null, unchangedLines: group.first - previousEnd, newText: null, kind: 'gap' })) break;
    const start = starts[group.first]!, end = starts[group.last] ?? original.length;
    const before = original.slice(start, end);
    let after = before;
    for (const span of [...group.spans].reverse()) after = after.slice(0, span.start - start) + span.text + after.slice(span.end - start);
    const oldLines = lines(before), newLines = lines(after);
    let prefix = 0, suffix = 0;
    while (prefix < Math.min(oldLines.length, newLines.length) && oldLines[prefix] === newLines[prefix]) prefix++;
    while (suffix < Math.min(oldLines.length, newLines.length) - prefix && oldLines[oldLines.length - suffix - 1] === newLines[newLines.length - suffix - 1]) suffix++;
    const emit = (oldIndex: number | null, newIndex: number | null, kind: Row['kind']) => add({
      oldLine: oldIndex === null ? null : group.first + oldIndex + 1,
      newLine: newIndex === null ? null : group.first + delta + newIndex + 1,
      oldText: oldIndex === null ? null : oldLines[oldIndex]!,
      newText: newIndex === null ? null : newLines[newIndex]!, kind,
    });
    const gap = (count: number) => add({ oldLine: null, newLine: null, oldText: null, unchangedLines: count, newText: null, kind: 'gap' });
    if (prefix > 3) gap(prefix - 3);
    for (let i = Math.max(0, prefix - 3); i < prefix && !truncated; i++) emit(i, i, 'context');
    const oldCount = oldLines.length - prefix - suffix, newCount = newLines.length - prefix - suffix;
    // Bound alignment work to the display budget, never the whole file size.
    if (oldCount <= 200 && newCount <= 200) {
      const matches = Array.from({ length: oldCount + 1 }, () => new Uint16Array(newCount + 1));
      for (let i = oldCount - 1; i >= 0; i--) for (let j = newCount - 1; j >= 0; j--) {
        matches[i]![j] = oldLines[prefix + i] === newLines[prefix + j]
          ? 1 + matches[i + 1]![j + 1]! : Math.max(matches[i + 1]![j]!, matches[i]![j + 1]!);
      }
      let i = 0, j = 0;
      while ((i < oldCount || j < newCount) && !truncated) {
        if (i < oldCount && j < newCount && oldLines[prefix + i] === newLines[prefix + j]) {
          const startI = i, startJ = j;
          while (i < oldCount && j < newCount && oldLines[prefix + i] === newLines[prefix + j]) { i++; j++; }
          const count = i - startI;
          for (let k = 0; k < count && !truncated; k++) {
            if (count > 6 && k === 3) { gap(count - 6); k = count - 3; }
            emit(prefix + startI + k, prefix + startJ + k, 'context');
          }
          continue;
        }
        const deleted: number[] = [], added: number[] = [];
        while ((i < oldCount || j < newCount) && !(i < oldCount && j < newCount && oldLines[prefix + i] === newLines[prefix + j])) {
          if (i < oldCount && (j === newCount || matches[i + 1]![j]! >= matches[i]![j + 1]!)) deleted.push(prefix + i++);
          else added.push(prefix + j++);
        }
        for (let k = 0; k < Math.max(deleted.length, added.length) && !truncated; k++) emit(deleted[k] ?? null, added[k] ?? null, 'change');
      }
    } else {
      // shortcut: oversized changed blocks use positional alignment; upgrade if large-diff browsing is added.
      for (let i = 0; i < Math.max(oldCount, newCount) && !truncated; i++) {
        if (i < oldCount && i < newCount && oldLines[prefix + i] === newLines[prefix + i]) {
          const start = i;
          while (i < oldCount && i < newCount && oldLines[prefix + i] === newLines[prefix + i]) i++;
          const count = i - start;
          for (let k = 0; k < count && !truncated; k++) {
            if (count > 6 && k === 3) { gap(count - 6); k = count - 3; }
            emit(prefix + start + k, prefix + start + k, 'context');
          }
          i--;
        } else emit(i < oldCount ? prefix + i : null, i < newCount ? prefix + i : null, 'change');
      }
    }
    for (let i = 0; i < Math.min(3, suffix) && !truncated; i++) emit(oldLines.length - suffix + i, newLines.length - suffix + i, 'context');
    if (suffix > 3 && !truncated) gap(suffix - 3);
    if (truncated) break;
    delta += newLines.length - oldLines.length;
    previousEnd = group.last;
  }
  return { rows, truncated, ...(eof ? { eof } : {}) };
}
