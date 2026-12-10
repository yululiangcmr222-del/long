import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEditDiff } from '../packages/coding-agent/src/edit-diff.ts';

const span = (source: string, old: string, text: string) => ({ start: source.indexOf(old), end: source.indexOf(old) + old.length, text });
test('edit diff keeps real line numbers and context around an insertion', () => {
  const source = 'one\ntwo\nthree\nfour\n';
  const diff = buildEditDiff(source, [span(source, 'two', 'two\nadded')]);
  assert.equal(diff.truncated, false);
  assert.deepEqual(diff.rows, [
    { oldLine: 1, newLine: 1, oldText: 'one', newText: 'one', kind: 'context' },
    { oldLine: 2, newLine: 2, oldText: 'two', newText: 'two', kind: 'context' },
    { oldLine: null, newLine: 3, oldText: null, newText: 'added', kind: 'change' },
    { oldLine: 3, newLine: 4, oldText: 'three', newText: 'three', kind: 'context' },
    { oldLine: 4, newLine: 5, oldText: 'four', newText: 'four', kind: 'context' },
  ]);
});
test('batch edits merge same-line replacements and preserve offsets across gaps', () => {
  const source = Array.from({ length: 25 }, (_, i) => `line ${i + 1}`).join('\n');
  const diff = buildEditDiff(source, [span(source, 'line 2\n', ''), span(source, 'line 20', 'twenty\nextra')]);
  const changed = diff.rows.filter(row => row.kind === 'change');
  assert.deepEqual(changed.map(row => [row.oldLine, row.newLine, row.oldText, row.newText]), [
    [2, null, 'line 2', null], [20, 19, 'line 20', 'twenty'], [null, 20, null, 'extra'],
  ]);
  assert.ok(diff.rows.some(row => row.kind === 'gap'));
  const inline = buildEditDiff('a b c\r\nlast', [{ start: 0, end: 1, text: 'A' }, { start: 4, end: 5, text: 'C' }]);
  assert.deepEqual(inline.rows[0], { oldLine: 1, newLine: 1, oldText: 'a b c', newText: 'A b C', kind: 'change' });
  assert.equal(inline.rows[1]?.newText, 'last');
});
test('deletion, no-op and CRLF do not invent extra lines', () => {
  assert.deepEqual(buildEditDiff('a', [{ start: 0, end: 1, text: '' }]).rows, [
    { oldLine: 1, newLine: null, oldText: 'a', newText: null, kind: 'change' },
  ]);
  const unchanged = buildEditDiff('a\r\nb\r\n', [{ start: 0, end: 1, text: 'a' }]);
  assert.ok(unchanged.rows.every(row => row.kind === 'context'));
  assert.equal(unchanged.rows.length, 2);
});
test('nearby edits keep unchanged lines between them neutral', () => {
  const source = 'a\nb\nc\nd\ne';
  const diff = buildEditDiff(source, [span(source, 'a', 'A'), span(source, 'e', 'E')]);
  assert.deepEqual(diff.rows.map(row => row.kind), ['change', 'context', 'context', 'context', 'change']);
});

test('long unchanged context cannot hide the actual change', () => {
  const source = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n');
  const diff = buildEditDiff(source, [{ start: 0, end: source.length, text: source.replace('line 300', 'CHANGED') }]);
  assert.equal(diff.truncated, false);
  assert.ok(diff.rows.length < 10);
  assert.ok(diff.rows.some(row => row.newLine === 300 && row.newText === 'CHANGED'));
  const middle = buildEditDiff(source, [{ start: 0, end: source.length, text: source.replace('line 150\n', 'CHANGED\n') }]);
  assert.ok(middle.rows.length < 12);
  assert.ok(middle.rows.some(row => row.newLine === 150 && row.newText === 'CHANGED'));
  const ends = buildEditDiff(source, [{ start: 0, end: source.length, text: source.replace('line 1\n', 'FIRST\n').replace('line 300', 'LAST') }]);
  assert.equal(ends.truncated, false);
  assert.ok(ends.rows.length < 12);
  assert.ok(ends.rows.some(row => row.newText === 'FIRST'));
  assert.ok(ends.rows.some(row => row.newText === 'LAST'));
});

test('EOF newline changes are explicit in both directions', () => {
  for (const [original, text] of [['a', 'a\n'], ['a\n', 'a'], ['a\r\n', 'a']]) {
    const diff = buildEditDiff(original!, [{ start: 0, end: original!.length, text: text! }]);
    assert.deepEqual(diff.eof, { before: original!.endsWith('\n'), after: text!.endsWith('\n') });
  }
});

test('diff is bounded by both rows and serialized UTF-8 bytes', () => {
  for (const text of ['x\n'.repeat(1000), '中'.repeat(20000)]) {
    const diff = buildEditDiff('old', [{ start: 0, end: 3, text }]);
    assert.equal(diff.truncated, true);
    assert.ok(diff.rows.length <= 200);
    assert.ok(Buffer.byteLength(JSON.stringify(diff)) <= 12 * 1024);
  }
});
