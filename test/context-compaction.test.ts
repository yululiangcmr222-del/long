import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '@long/agent-core';
import { MockProvider, textTurn, toolCallTurn, OpenAICompatibleProvider, type ChatRequest, type LLMProvider, type Message } from '@long/ai';
import { compactingProvider, cutContext, projectContext } from '../examples/context-compaction.ts';

test('legacy budget notice keeps saved compaction offsets and tool pairs intact', async () => {
  const requests: ChatRequest[] = [];
  const provider: LLMProvider = { name: 'test', async *stream(request) {
    requests.push(request);
    yield { type: 'text-delta', text: 'report' };
    yield { type: 'finish', reason: 'stop' };
  } };
  const old = new Agent({ provider, model: 'test', maxSteps: 1, summarizeAtLimit: true });
  await old.runToCompletion('old task');
  const notice = requests[0]!.messages.at(-1)!;
  requests.length = 0;
  const agent = new Agent({ model: 'test', provider: compactingProvider(provider, {
    record: { firstKept: 2, summary: 'old summary', tokensBefore: 100 },
    commit: async () => { assert.fail('unexpected compaction'); },
  }) });
  agent.push({ role: 'user', content: 'old task' }, notice,
    { role: 'assistant', content: '', toolCalls: [{ id: 'read1', name: 'read', arguments: {}, rawArguments: '{}' }] },
    { role: 'tool', toolCallId: 'read1', toolName: 'read', content: 'evidence', isError: false });
  await agent.runToCompletion('continue');
  assert.equal(requests[0]!.messages[1]!.role, 'assistant');
  assert.equal(requests[0]!.messages[2]!.role, 'tool');
  assert.equal(requests[0]!.messages.some(m => m.content === notice.content), false);
  assert.ok(agent.history.includes(notice));
});

test('a long run continues past step 48 after mid-run compaction', async () => {
  const provider = new MockProvider([
    ...Array.from({ length: 50 }, (_, i) => toolCallTurn([{ id: `read${i}`, name: 'read' }],
      i === 47 ? { usage: { inputTokens: 46000, outputTokens: 10 } } : {})),
    textTurn('done'),
  ]);
  const summary = new MockProvider([textTurn('progress so far')]);
  let commits = 0;
  const agent = new Agent({ model: 'test', summarizeAtLimit: true,
    tools: [{ name: 'read', description: 'read', parameters: { type: 'object' }, execute: () => 'x'.repeat(1800) }],
    provider: compactingProvider({ name: 'test', stream: request =>
      (request.tools ? provider : summary).stream(request) }, {
      contextWindow: 60000, commit: async () => { commits++; },
    }),
  });
  const result = await agent.runToCompletion('go');
  assert.equal(result.steps, 51);
  assert.equal(result.text, 'done');
  assert.equal(commits, 1);
  assert.ok(provider.requests[48]!.messages.some(m => m.content.includes('progress so far')));
});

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

test('large reasoning from a different model or disabled route does not block a small request', async () => {
  const baseUrl = 'https://example.test/v1';
  const source = new OpenAICompatibleProvider({ baseUrl, apiKey: '' }).reasoningReplaySource('original')!;
  for (const [model, replayReasoningContent] of [['other', true], ['original', false]] as const) {
    let calls = 0;
    const provider = new OpenAICompatibleProvider({ baseUrl, apiKey: '', replayReasoningContent, fetch: async (_url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body));
      assert.equal(body.messages[0].reasoning_details, undefined);
      return new Response('data: [DONE]\n\n');
    } });
    const wrapped = compactingProvider(provider, { contextWindow: 8192, commit: async () => assert.fail('unexpected compaction') });
    for await (const event of wrapped.stream({ model, messages: [
      { role: 'assistant', content: 'ok', toolCalls: [], reasoningSource: source, reasoningDetails: [{ type: 'reasoning.encrypted', data: 'x'.repeat(120000) }] },
      { role: 'user', content: 'continue' },
    ] })) assert.notEqual(event.type, 'context-status');
    assert.equal(calls, 1);
  }
});

test('overflow after reasoning details does not compact or replay a partial response', async () => {
  let calls = 0;
  const provider: LLMProvider = { name: 'test', async *stream() {
    calls++;
    yield { type: 'reasoning-details', reasoningSource: 'route', details: [{ type: 'reasoning.summary', summary: 'partial' }] };
    throw new Error('maximum context exceeded');
  } };
  const wrapped = compactingProvider(provider, { commit: async () => assert.fail('unexpected commit') });
  const events: string[] = [];
  await assert.rejects(async () => {
    for await (const event of wrapped.stream({ model: 'test', messages: history })) events.push(event.type);
  }, /maximum context exceeded/);
  assert.deepEqual(events, ['reasoning-details']);
  assert.equal(calls, 1);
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
  let signal!: AbortSignal;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const provider: LLMProvider = { name: 'test', async *stream(request) {
    signal = request.signal!;
    entered();
    await new Promise((_, reject) => request.signal!.addEventListener('abort', () => reject(request.signal!.reason), { once: true }));
    yield { type: 'finish', reason: 'stop' };
  } };
  const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async () => assert.fail('timeout commit') });
  const pending = assert.rejects(async () => {
    for await (const event of wrapped.stream({ model: 'test', messages: history })) void event;
  }, /摘要请求超时/);
  await ready;
  t.mock.timers.tick(149999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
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
