import test from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryMessage } from '../apps/web/src/history.ts';
import { parseEditDiff } from '../apps/web/src/diffModel.ts';
import { artifactName, collectArtifacts, collectLinks, toWorkbenchDiff } from '../apps/web/src/workbenchModel.ts';

test('workbench converts structured edit rows into assistant-ui diff lines', () => {
  const parsed = parseEditDiff(JSON.stringify({
    diff: {
      truncated: false,
      rows: [
        { kind: 'context', oldLine: 1, newLine: 1, oldText: 'const a = 1;', newText: 'const a = 1;' },
        { kind: 'change', oldLine: 2, newLine: 2, oldText: 'const b = 2;', newText: 'const b = 3;' },
        { kind: 'change', oldLine: 3, newLine: null, oldText: 'removed', newText: null },
        { kind: 'change', oldLine: null, newLine: 4, oldText: null, newText: 'added' },
        { kind: 'gap', oldLine: null, newLine: null, oldText: null, newText: null, unchangedLines: 10 },
      ],
    },
  }));
  assert.ok(parsed);
  const diff = toWorkbenchDiff(parsed);
  assert.equal(diff.additions, 2);
  assert.equal(diff.deletions, 2);
  assert.equal(diff.truncated, false);
  assert.deepEqual(diff.lines, [
    { kind: 'context', text: 'const a = 1;' },
    { kind: 'removed', text: 'const b = 2;' },
    { kind: 'added', text: 'const b = 3;' },
    { kind: 'removed', text: 'removed' },
    { kind: 'added', text: 'added' },
    { kind: 'context', text: '…' },
  ]);
});

test('workbench artifacts come from successful write and edit calls, newest first', () => {
  const firstDiff = {
    truncated: false,
    rows: [{ kind: 'change', oldLine: 2, newLine: 2, oldText: 'const b = 2;', newText: 'const b = 3;' }],
  };
  const latestDiff = {
    truncated: true,
    rows: [{ kind: 'change', oldLine: 2, newLine: 2, oldText: 'const b = 3;', newText: 'const b = 4;' }],
  };
  const messages: HistoryMessage[] = [
    { role: 'assistant', content: '', toolCalls: [{ id: 'edit-1', name: 'edit', arguments: { path: 'src\\app.ts' } }] },
    { role: 'tool', toolCallId: 'edit-1', content: JSON.stringify({ path: 'src/app.ts', diff: firstDiff }) },
    { role: 'assistant', content: '', toolCalls: [{ id: 'write-1', name: 'write', arguments: JSON.stringify({ path: 'docs/notes.md', content: 'hello' }) }] },
    { role: 'tool', toolCallId: 'write-1', content: JSON.stringify({ path: 'docs/notes.md', mode: 'overwrite', bytesWritten: 5, size: 5 }) },
    { role: 'assistant', content: '', toolCalls: [{ id: 'failed-1', name: 'edit', arguments: { path: 'failed.ts' } }] },
    { role: 'tool', toolCallId: 'failed-1', content: 'failed', isError: true },
    { role: 'assistant', content: '', toolCalls: [{ id: 'edit-2', name: 'edit', arguments: { path: 'src/app.ts' } }] },
    { role: 'tool', toolCallId: 'edit-2', content: JSON.stringify({ path: 'src/app.ts', diff: latestDiff }) },
    { role: 'assistant', content: '', toolCalls: [{ id: 'read-1', name: 'read', arguments: { path: 'README.md' } }] },
    { role: 'tool', toolCallId: 'read-1', content: JSON.stringify({ path: 'README.md', content: 'read only' }) },
    { role: 'assistant', content: '', toolCalls: [{ id: 'pending-1', name: 'edit', arguments: { path: 'pending.ts' } }] },
  ];
  const artifacts = collectArtifacts(messages);
  assert.deepEqual(artifacts.map(artifact => artifact.path), ['src/app.ts', 'docs/notes.md']);
  const edited = artifacts[0]!;
  assert.equal(edited.name, 'app.ts');
  assert.equal(edited.count, 2);
  assert.equal(edited.lastKind, 'edit');
  assert.deepEqual(edited.diff?.lines, [
    { kind: 'removed', text: 'const b = 3;' },
    { kind: 'added', text: 'const b = 4;' },
  ]);
  assert.equal(edited.diff?.truncated, true);
  assert.equal(edited.diff?.additions, 1);
  assert.equal(edited.diff?.deletions, 1);
  const written = artifacts[1]!;
  assert.equal(written.name, 'notes.md');
  assert.equal(written.count, 1);
  assert.equal(written.lastKind, 'write');
  assert.equal(written.diff, undefined);
  assert.equal(written.bytesWritten, 5);
  assert.equal(artifactName('src\\app.ts'), 'app.ts');
});

test('workbench links come from prose, keep markdown titles, trim punctuation and skip tool output', () => {
  const messages: HistoryMessage[] = [
    { role: 'user', content: 'See https://example.com/docs.' },
    { role: 'assistant', content: 'Read [React guide](https://react.dev/learn) and https://example.com/docs.\nRepeated https://react.dev/learn' },
    { role: 'tool', content: 'https://ignored.example/only-in-tool-output' },
  ];
  const links = collectLinks(messages);
  assert.deepEqual(links, [
    { url: 'https://example.com/docs', host: 'example.com', title: 'example.com', description: '/docs' },
    { url: 'https://react.dev/learn', host: 'react.dev', title: 'React guide', description: '/learn' },
  ]);
  assert.deepEqual(collectLinks([]), []);
});
