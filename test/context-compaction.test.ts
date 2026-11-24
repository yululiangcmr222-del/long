import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatRequest, LLMProvider, Message } from '@long/ai';
import { compactingProvider, cutContext, projectContext } from '../examples/context-compaction.ts';

const history: Message[] = [
  { role: 'system', content: 'rules' },
  { role: 'user', content: 'old task' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'read', arguments: {}, rawArguments: '{}' }] },
  { role: 'tool', toolCallId: 'a', toolName: 'read', content: 'x'.repeat(150000), isError: false },
  { role: 'user', content: 'y'.repeat(60000) },
  { role: 'user', content: 'continue' },
];

test('compaction preserves originals and tool boundaries, persists before continuation', async () => {
  const requests: ChatRequest[] = [];
  let committed = false;
  const provider: LLMProvider = { name: 'test', async *stream(request) {
    requests.push(request);
    if (requests.length === 2) assert.equal(committed, true);
    yield { type: 'text-delta', text: 'summary' };
    yield { type: 'finish', reason: 'stop' };
  } };
  let saved: any;
  const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async record => { saved = record; committed = true; } });
  const events = [];
  for await (const event of wrapped.stream({ model: 'test', messages: history, extra: { max_completion_tokens: 2048 } })) events.push(event);
  assert.equal(requests[0]?.extra?.['max_completion_tokens'], 2048);
  assert.equal(requests[0]?.maxOutputTokens, undefined);
  assert.equal(requests.length, 2);
  assert.equal(events[0]?.type, 'context-status');
  assert.ok(JSON.stringify(requests[0]).length < 5000, 'summary tool output is bounded');
  assert.equal(history[3]!.content.length, 150000);
  assert.notEqual(history.filter(m => m.role !== 'system')[saved.firstKept]?.role, 'tool');
  assert.equal(projectContext(history, saved)[0]?.content, 'rules');
  assert.equal(projectContext(history, saved).at(-1)?.content, 'continue');
});

test('failed summary or save prevents continuation without replacing history', async () => {
  for (const failSave of [false, true]) {
    let calls = 0;
    const provider: LLMProvider = { name: 'test', async *stream() {
      calls++;
      yield { type: 'text-delta', text: failSave ? 'summary' : '' };
      yield { type: 'finish', reason: 'stop' };
    } };
    const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async () => { throw new Error('disk failed'); } });
    await assert.rejects(async () => { for await (const event of wrapped.stream({ model: 'test', messages: history })) void event; });
    assert.equal(calls, 1);
    assert.equal(history[3]!.content.length, 150000);
  }
});

test('overflow retries once after a committed summary and cancellation does not call provider', async () => {
  let calls = 0;
  let saved = false;
  const provider: LLMProvider = { name: 'test', async *stream() {
    calls++;
    if (calls === 1) throw new Error('maximum context exceeded');
    yield { type: 'text-delta', text: 'summary' };
    yield { type: 'finish', reason: 'stop' };
  } };
  const wrapped = compactingProvider(provider, { commit: async () => { saved = true; } });
  for await (const event of wrapped.stream({ model: 'test', messages: history })) void event;
  assert.equal(calls, 3);
  assert.equal(saved, true);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(async () => {
    for await (const event of wrapped.stream({ model: 'test', messages: history, signal: controller.signal })) void event;
  });
  assert.equal(calls, 3);
});

test('oversized history is summarized in bounded batches before a single commit', async () => {
  const messages: Message[] = [{ role: 'user', content: 'x'.repeat(400000) }, ...history.slice(1)];
  let summaries = 0;
  let commits = 0;
  const provider: LLMProvider = { name: 'test', async *stream(request) {
    if (!commits) {
      summaries++;
      assert.ok(JSON.stringify(request.messages).length < 150000);
      if (summaries > 1) assert.match(request.messages[1]!.content, /previous batch/);
    }
    yield { type: 'text-delta', text: 'previous batch summary' };
    yield { type: 'finish', reason: 'stop' };
  } };
  const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async () => { commits++; } });
  const batches = [];
  for await (const event of wrapped.stream({ model: 'test', messages })) {
    if (event.type === 'context-status' && event.batch) batches.push(event);
  }
  assert.equal(batches.length, summaries);
  assert.equal(batches.at(-1)?.totalBatches, summaries);
  assert.equal(batches.at(-1)?.estimated, false);
  assert.equal(batches[0]?.estimated, true);
  assert.ok(summaries > 1 && summaries <= 4, 'pack the budget rather than many small batches');
  assert.equal(commits, 1);
  assert.equal(messages[0]!.content.length, 400000);
});

test('later batch failure never commits a partial summary', async () => {
  let calls = 0;
  const provider: LLMProvider = { name: 'test', async *stream() {
    if (++calls === 2) throw new Error('upstream failed');
    yield { type: 'text-delta', text: 'summary' };
    yield { type: 'finish', reason: 'stop' };
  } };
  const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async () => assert.fail('partial commit') });
  await assert.rejects(async () => {
    for await (const event of wrapped.stream({ model: 'test', messages: [{ role: 'user', content: 'x'.repeat(400000) }, ...history] })) void event;
  }, /upstream failed/);
});

test('summary timeout aborts provider without committing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const provider: LLMProvider = { name: 'test', async *stream(request) {
    entered();
    await new Promise((_, reject) => request.signal!.addEventListener('abort', () => reject(request.signal!.reason), { once: true }));
    yield { type: 'finish', reason: 'stop' };
  } };
  const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async () => assert.fail('timeout commit') });
  const pending = assert.rejects(async () => {
    for await (const event of wrapped.stream({ model: 'test', messages: history })) void event;
  }, /摘要请求超时/);
  await ready;
  t.mock.timers.tick(90000);
  await pending;
});

test('small context skips summary and invalid checkpoints are rejected', async () => {
  let calls = 0;
  const provider: LLMProvider = { name: 'test', async *stream() { calls++; yield { type: 'finish', reason: 'stop' }; } };
  const wrapped = compactingProvider(provider, { commit: async () => assert.fail('should not compact') });
  for await (const event of wrapped.stream({ model: 'test', messages: [{ role: 'user', content: 'hi' }] })) void event;
  assert.equal(calls, 1);
  assert.equal(cutContext(history.slice(1), 1), 4);
  assert.throws(() => projectContext(history, { summary: 'bad', firstKept: 999, tokensBefore: 1 }));
});
