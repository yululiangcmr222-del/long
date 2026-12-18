import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '@long/agent-core';
import { MockProvider, textTurn, toolCallTurn, OpenAICompatibleProvider, type ChatRequest, type LLMProvider, type Message } from '@long/ai';
import { compactingProvider, cutContext, projectContext } from '../packages/host/src/context-compaction.ts';

test('step-limit reports respect small windows and lower configured caps', async () => {
  for (const window of [4096,8192]) for (const key of ['max_tokens','max_completion_tokens']) {
    for (const limit of [512, 3000]) {
      const provider = new MockProvider([textTurn('report')]);
      const agent = new Agent({model:'test',maxSteps:1,summarizeAtLimit:true,extra:{[key]:limit},
        provider:compactingProvider(provider,{contextWindow:window,commit:async()=>assert.fail('unexpected compaction')})});
      assert.equal((await agent.runToCompletion('test')).text,'report');
      assert.equal(provider.requests[0]!.extra?.[key],Math.min(window/4,limit));
    }
  }
});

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
    assert.equal(calls, failSave ? 1 : 3);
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

test('oversized history fails before generation without slicing or committing', async () => {
  const messages: Message[] = [{ role: 'user', content: 'x'.repeat(400000) }, ...history.slice(1)];
  const provider = new MockProvider([]);
  const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async () => assert.fail('unsafe commit') });
  await assert.rejects(async () => {
    for await (const event of wrapped.stream({ model: 'test', messages })) void event;
  }, /摘要输入超过上下文预算/);
  assert.equal(provider.requests.length, 0);
  assert.equal(messages[0]!.content.length, 400000);
});

const splitHistory: Message[] = [...history.slice(0, 4),
  { role: 'user', content: 'current goal' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'b', name: 'edit', arguments: { path: 'src/a.ts' }, rawArguments: '{}' }] },
  { role: 'tool', toolName: 'edit', toolCallId: 'b', content: 'done', isError: false },
  { role: 'assistant', content: 'z'.repeat(60000), toolCalls: [] },
];

test('split turn summarizes independent spans and commits once with confirmed file operations', async () => {
  const provider = new MockProvider([textTurn('prior'), textTurn('current'), textTurn('done')]);
  let commits = 0;
  const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async record => {
    commits++;
    assert.deepEqual(record.details?.modifiedFiles, ['src/a.ts']);
    assert.equal(record.firstKept, 6);
    assert.ok(record.tokensAfter! < record.tokensBefore);
    assert.match(record.summary, /prior[\s\S]*current/);
  } });
  for await (const event of wrapped.stream({ model: 'test', messages: splitHistory })) void event;
  assert.equal(commits, 1);
  assert.equal(provider.requests.length, 3);
  assert.doesNotMatch(provider.requests[0]!.messages[1]!.content, /current goal/);
  assert.match(provider.requests[1]!.messages[1]!.content, /current goal[\s\S]*Tool edit b returned/);
  assert.doesNotMatch(provider.requests[1]!.messages[1]!.content, /old task|prior/);
});

test('prefix failure never commits a partial summary', async () => {
  let calls = 0;
  const provider: LLMProvider = { name: 'test', async *stream() {
    if (++calls === 2) throw new Error('upstream failed');
    yield { type: 'text-delta', text: 'summary' };
    yield { type: 'finish', reason: 'stop' };
  } };
  const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async () => assert.fail('partial commit') });
  await assert.rejects(async () => {
    for await (const event of wrapped.stream({ model: 'test', messages: splitHistory })) void event;
  }, /upstream failed/);
});

test('slow summary with progress continues beyond three minutes', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let saved = '';
  const provider: LLMProvider = { name: 'test', async *stream() {
    if (!saved) {
      t.mock.timers.tick(100_000);
      yield { type: 'reasoning-delta', text: 'thinking' };
      t.mock.timers.tick(100_000);
      yield { type: 'text-delta', text: 'slow ' };
      t.mock.timers.tick(100_000);
      yield { type: 'text-delta', text: 'summary' };
    }
    yield { type: 'finish', reason: 'stop' };
  } };
  const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async record => { saved = record.summary; } });
  for await (const event of wrapped.stream({ model: 'test', messages: history })) void event;
  assert.equal(saved, 'slow summary');
});

test('continuous summary output cannot bypass the overall deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const provider: LLMProvider = { name: 'test', async *stream() {
    for (let i = 0; i < 6; i++) {
      t.mock.timers.tick(100_000);
      yield { type: 'text-delta', text: 'progress' };
    }
    yield { type: 'finish', reason: 'stop' };
  } };
  const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async () => assert.fail('timeout commit') });
  await assert.rejects(async () => {
    for await (const event of wrapped.stream({ model: 'test', messages: history })) void event;
  }, /上下文压缩超过 10 分钟/);
});

test('summary timeout aborts provider without committing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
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
    for await (const event of wrapped.stream({ model: 'test', messages: history, signal: controller.signal })) {
      if (event.type === 'context-status' && event.retry === 1) {
        assert.equal(event.delayMs, 2000);
        controller.abort(new Error('cancel retry'));
      }
    }
  }, /cancel retry/);
  await ready;
  t.mock.timers.tick(149999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
  await pending;
});

test('summary owns the HTTP retry budget, honors Retry-After and never retries authentication', async () => {
  for (const status of [429, 503, 401]) {
    let calls = 0;
    const provider = new OpenAICompatibleProvider({ baseUrl: 'https://example.test/v1', apiKey: '', fetch: async () => {
      calls++;
      return new Response('failure', { status, headers: { 'Retry-After': '0' } });
    } });
    const wrapped = compactingProvider(provider, { contextWindow: 60000, commit: async () => assert.fail('unexpected commit') });
    const delays: (number | undefined)[] = [];
    await assert.rejects(async () => {
      for await (const event of wrapped.stream({ model: 'test', messages: history })) {
        if (event.type === 'context-status' && event.retry) delays.push(event.delayMs);
      }
    }, new RegExp(`HTTP ${status}`));
    assert.equal(calls, status === 401 ? 1 : 3);
    assert.deepEqual(delays, status === 401 ? [] : [0, 0]);
  }
});

test('a smaller but still unsafe projection is neither saved nor sent', async () => {
  const provider = new MockProvider([textTurn('s'.repeat(6000))], { whenExhausted: 'repeat-last' });
  const wrapped = compactingProvider(provider, { contextWindow: 8192, commit: async () => assert.fail('unsafe commit') });
  const messages: Message[] = [...history.slice(0, 4), { role: 'user', content: 'y'.repeat(15000) }];
  await assert.rejects(async () => {
    for await (const event of wrapped.stream({ model: 'test', messages })) void event;
  }, /合并摘要超过上下文预算/);
  assert.equal(provider.requests.length, 2);
  assert.match(provider.requests[1]!.messages[0]!.content, /half the usual length/);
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
