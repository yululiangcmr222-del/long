import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildThreadMessages,
  liveToMessages,
  messageMeta,
  pageToMessages,
  toolFoldKey,
  type LongMessageMeta,
  type LongToolItem,
} from '../apps/web/src/aui/adapter.ts';
import { folds } from '../apps/web/src/aui/folds.ts';

type AnySnapshot = Parameters<typeof pageToMessages>[0];

function snapshot(messages: unknown[], extra: Record<string, unknown> = {}): AnySnapshot {
  return {
    session: { id: 's1', title: 'T', workspaceId: 'w', model: 'p/m' },
    messages,
    runs: [],
    historyRevision: 'rev1',
    page: 0,
    pages: 1,
    offset: 0,
    ...extra,
  } as unknown as AnySnapshot;
}

const toolCall = { id: 'c1', name: 'read', arguments: { path: 'a.ts' } };

test('history pages convert to one user message and one grouped assistant message', () => {
  const data = snapshot([
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: '', reasoning: 'thinking', toolCalls: [toolCall] },
    { role: 'tool', toolCallId: 'c1', content: 'RESULT' },
    { role: 'assistant', content: 'done' },
  ]);
  const messages = pageToMessages(data);
  assert.equal(messages.length, 2);
  assert.equal(messages[0]!.role, 'user');
  assert.equal(messages[0]!.id, 'u:0:0');
  const assistant = messages[1]!;
  assert.equal(assistant.id, 'a:0:1');
  const parts = assistant.content as unknown as Array<{ type: string; text?: string; toolCallId?: string; result?: unknown }>;
  assert.deepEqual(parts.map((part) => part.type), ['reasoning', 'tool-call', 'text']);
  assert.equal(parts[0]!.text, 'thinking');
  assert.equal(parts[1]!.toolCallId, '0:c1');
  assert.deepEqual(parts[1]!.result, { role: 'tool', toolCallId: 'c1', content: 'RESULT' });
  assert.equal(parts[2]!.text, 'done');
  const meta = messageMeta(assistant) as LongMessageMeta;
  assert.equal(meta.kind, 'assistant');
  assert.equal(meta.index, 1);
  assert.deepEqual(meta.indices, [1, 2, 3]);
  assert.equal(meta.tools?.length, 1);
  assert.equal(meta.tools?.[0]?.result?.content, 'RESULT');
});

test('a failed run renders an assistant message even without visible parts', () => {
  // A run that failed before producing an answer points at the last message.
  const data = snapshot(
    [{ role: 'user', content: 'hi' }],
    { runs: [{ messageIndex: 0, error: 'provider failed', model: 'p/m' }] },
  );
  const messages = pageToMessages(data);
  assert.equal(messages.length, 2);
  assert.equal(messages[1]!.role, 'assistant');
  assert.deepEqual(messages[1]!.content, []);
  assert.deepEqual(messages[1]!.status, { type: 'incomplete', reason: 'error', error: 'provider failed' });
  const meta = messageMeta(messages[1]!) as LongMessageMeta;
  assert.equal(meta.error, 'provider failed');
  assert.equal(meta.run?.model, 'p/m');
});

test('live and persisted failures expose the same native error status without changing error text', () => {
  const error = 'Provider rejected this request\n第三方详情';
  const data = snapshot(
    [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'partial answer' }],
    { runs: [{ messageIndex: 1, error }] },
  );
  const expected = { type: 'incomplete', reason: 'error', error };
  assert.deepEqual(pageToMessages(data)[1]!.status, expected);
  for (const running of [true, false]) {
    const live = liveToMessages({ prompt: 'hi', text: 'partial answer', error } as never, data, { running });
    assert.deepEqual(live[1]!.status, expected);
  }
  const completed = liveToMessages({ prompt: 'hi', text: 'answer' } as never, data, { running: false });
  assert.deepEqual(completed[1]!.status, { type: 'complete', reason: 'stop' });
});

test('runs attach their usage to the answer they produced', () => {
  const data = snapshot(
    [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'answer' }],
    { runs: [{ messageIndex: 1, model: 'p/m', durationMs: 1200, steps: 2, usage: { inputTokens: 3, outputTokens: 4 } }] },
  );
  const messages = pageToMessages(data);
  assert.equal(messages.length, 2);
  const meta = messageMeta(messages[1]!) as LongMessageMeta;
  assert.equal(meta.run?.durationMs, 1200);
  assert.equal(meta.run?.usage?.outputTokens, 4);
  assert.equal(meta.error, undefined);
});

test('steering notes keep their own message kind', () => {
  const data = snapshot([{ role: 'user', content: 'note', steering: { id: 'x', applied: true } }]);
  const messages = pageToMessages(data);
  assert.equal(messages.length, 1);
  const meta = messageMeta(messages[0]!) as LongMessageMeta;
  assert.equal(meta.kind, 'steering');
  assert.deepEqual(meta.steering, { id: 'x', applied: true });
});

test('internal and empty groups are skipped', () => {
  const data = snapshot([
    { role: 'user', content: 'hidden', internal: true },
    { role: 'assistant', content: '', toolCalls: [] },
    { role: 'user', content: 'visible' },
  ]);
  const messages = pageToMessages(data);
  assert.equal(messages.length, 1);
  assert.equal(messages[0]!.role, 'user');
});

test('repeated tool call ids are distinguished by occurrence, not position', () => {
  const tools: LongToolItem[] = [
    { call: { id: 'dup', name: 'read' }, index: 0 },
    { call: { id: 'other', name: 'read' }, index: 1 },
    { call: { id: 'dup', name: 'read' }, index: 2 },
  ];
  assert.deepEqual(tools.map((_, index) => toolFoldKey(tools, index)), ['0:dup', '0:other', '1:dup']);
  assert.equal(toolFoldKey(tools, 2), '1:dup');
  assert.equal(toolFoldKey([{ result: { role: 'tool', content: 'x' }, index: 0 }], 0), '0:result');
});

test('live turns keep the same tool part keys as their persisted form so folds survive', () => {
  const data = snapshot([{ role: 'user', content: 'prompt' }]);
  const liveRun = {
    prompt: 'prompt',
    text: 'answer',
    reasoning: 'why',
    tools: [{ call: toolCall, result: { content: 'RESULT', call: toolCall } }],
    runId: 'run-1',
  };
  const live = liveToMessages(liveRun as never, data, { running: true });
  assert.equal(live.length, 2);
  assert.equal(live[0]!.role, 'user');
  const assistant = live[1]!;
  assert.equal(assistant.role, 'assistant');
  assert.equal((assistant.status as { type: string }).type, 'running');
  const meta = messageMeta(assistant) as LongMessageMeta;
  assert.equal(meta.live, true);
  assert.equal(meta.index, 1);
  assert.equal(meta.tools?.length, 1);
  const liveParts = assistant.content as unknown as Array<{ type: string; toolCallId?: string }>;
  assert.deepEqual(liveParts.map((part) => part.type), ['reasoning', 'tool-call', 'text']);
  assert.equal(liveParts[1]!.toolCallId, '0:c1');

  const persisted = pageToMessages(snapshot([
    { role: 'user', content: 'prompt' },
    { role: 'assistant', content: '', reasoning: 'why', toolCalls: [toolCall] },
    { role: 'tool', toolCallId: 'c1', content: 'RESULT' },
    { role: 'assistant', content: 'answer' },
  ]));
  const persistedParts = persisted[1]!.content as unknown as Array<{ type: string; toolCallId?: string }>;
  assert.equal(persistedParts[1]!.toolCallId, liveParts[1]!.toolCallId);
  assert.equal((persisted[1]!.status as { type: string } | undefined)?.type, undefined);
});

test('buildThreadMessages appends the live turn after loaded pages', () => {
  const data = snapshot([{ role: 'user', content: 'old' }]);
  const liveRun = { prompt: 'new', text: 'streaming', reasoning: '', tools: [], runId: 'r' };
  const messages = buildThreadMessages([data], { run: liveRun as never, truncated: true, running: true });
  assert.equal(messages.length, 3);
  assert.deepEqual(messages.map((message) => message.role), ['user', 'user', 'assistant']);
  const meta = messageMeta(messages.at(-1)!) as LongMessageMeta;
  assert.equal(meta.truncated, true);
  assert.equal(meta.content, 'streaming');
});

test('fold store keeps disclosure state across remounts', () => {
  assert.equal(folds.isOpen('group:1:c1'), false);
  folds.set('group:1:c1', true);
  assert.equal(folds.isOpen('group:1:c1'), true);
  folds.set('group:1:c1', false);
  assert.equal(folds.isOpen('group:1:c1'), false);
});
