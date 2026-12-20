import assert from 'node:assert/strict';
import test from 'node:test';
import { parseEditDiff } from '../apps/web/src/diffModel.ts';

const payload = JSON.stringify({ diff: { truncated: true, rows: [
  { kind: 'change', oldLine: 4, newLine: 4, oldText: '<script>old</script>', newText: '<img onerror=bad>' },
  { kind: 'change', oldLine: null, newLine: 5, oldText: null, newText: 'added' },
  { kind: 'gap', oldLine: null, newLine: null, oldText: '20 行未改动', newText: null },
] } });

test('structured diffs keep text-only rows, line numbers, gaps and truncation', () => {
  const diff = parseEditDiff(payload)!;
  assert.ok(diff);
  assert.equal(diff.truncated, true);
  assert.equal(diff.rows.length, 3);
  assert.deepEqual(diff.rows[0], { kind: 'change', oldLine: 4, newLine: 4, oldText: '<script>old</script>', newText: '<img onerror=bad>' });
  assert.deepEqual(diff.rows[1], { kind: 'change', oldLine: null, newLine: 5, oldText: null, newText: 'added' });
  assert.equal(diff.rows[2]!.kind, 'gap');
});

test('EOF newline changes are preserved even without changed text lines', () => {
  for (const before of [true, false]) {
    const diff = parseEditDiff(JSON.stringify({ diff: { rows: [], truncated: false, eof: { before, after: !before } } }))!;
    assert.ok(diff);
    assert.deepEqual(diff.eof, { before, after: !before });
    assert.equal(diff.rows.length, 0);
  }
});

test('old, malformed and untrusted diff structures fall back to original output', () => {
  for (const content of ['old output', '{}', '{"diff":{}}', JSON.stringify({ diff: { rows: [{ kind: 'change', oldLine: -1 }], truncated: false } })]) {
    assert.equal(parseEditDiff(content), null);
  }
});
