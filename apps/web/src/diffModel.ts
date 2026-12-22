export type EditDiffRow = {
  kind: 'context' | 'change' | 'gap';
  oldLine: number | null;
  newLine: number | null;
  oldText: string | null;
  newText: string | null;
  unchangedLines?: number;
};

export type EditDiffData = {
  rows: EditDiffRow[];
  truncated: boolean;
  eof?: { before: boolean; after: boolean };
};

/** Parses the structured diff payload; returns null for old or malformed output. */
export function parseEditDiff(content: string): EditDiffData | null {
  let diff: unknown;
  try {
    diff = JSON.parse(content).diff;
  } catch {
    return null;
  }
  const value = diff as Partial<EditDiffData> | undefined;
  if (!value || !Array.isArray(value.rows) || value.rows.length > 200 || typeof value.truncated !== 'boolean') return null;
  if (value.eof !== undefined && (!value.eof || typeof value.eof.before !== 'boolean' || typeof value.eof.after !== 'boolean')) return null;
  const line = (field: unknown) => field === null || (Number.isSafeInteger(field) && (field as number) > 0);
  const text = (field: unknown) => field === null || typeof field === 'string';
  const valid = value.rows.every((raw) => {
    const row = raw as Partial<EditDiffRow> & { kind?: string };
    if (!row || !['context', 'change', 'gap'].includes(row.kind ?? '')) return false;
    if (!line(row.oldLine) || !line(row.newLine) || !text(row.oldText) || !text(row.newText)) return false;
    if (row.kind === 'gap') return true;
    return (row.oldLine === null) === (row.oldText === null) && (row.newLine === null) === (row.newText === null);
  });
  return valid ? (value as EditDiffData) : null;
}
