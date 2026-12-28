import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenAICompatibleProvider, type Message } from '@long/ai';
import { compactingProvider } from '../packages/host/src/context-compaction.ts';
import { localizedError } from '../packages/host/src/server-locale.ts';
import { summarize, outputLimit } from '../packages/host/src/compaction-summary.ts';
import { estimateContextBudget } from '../packages/host/src/context-budget.ts';
import { MockProvider, textTurn, type ChatRequest } from '@long/ai';

test('summary budgets clamp explicit caps and otherwise use provider defaults', async () => {
  for (const window of [4096, 60000]) {
    for (const cap of [undefined, 512, 24000]) {
      for (const key of ['max_tokens', 'max_completion_tokens', 'maxOutputTokens']) {
        const provider = new MockProvider([textTurn('summary')]);
        const request: ChatRequest = { model: 'test', messages: [],
          ...(key === 'maxOutputTokens' ? { maxOutputTokens: cap } : { extra: cap === undefined ? {} : { [key]: cap } }) };
        const iterator = summarize(provider, request, window, [{ role: 'user', content: 'old task' }], [], undefined, () => undefined);
        while (!(await iterator.next()).done) { /* consume status events */ }
        const job = provider.requests[0]!;
        const available = window - estimateContextBudget(job.messages, []).estimatedInputTokens - Math.ceil(window * .1);
        assert.equal(outputLimit(job), cap === undefined ? undefined : Math.min(cap, available));
      }
    }
  }
  const provider = new MockProvider([textTurn('summary')]);
  const iterator = summarize(provider, { model: 'test', messages: [], maxOutputTokens: 24000 }, 60000,
    [{ role: 'user', content: 'old task' }], [], undefined, () => undefined, undefined, 1024);
  while (!(await iterator.next()).done) { /* consume status events */ }
  assert.equal(outputLimit(provider.requests[0]!), 1024);
});

const messages: Message[] = [
  { role: 'user', content: 'old task '.repeat(2000) },
  { role: 'assistant', content: 'old result', toolCalls: [] },
  { role: 'user', content: 'continue' },
];

function sseResponse(delta: Record<string, unknown>, reason: string) {
  const chunks = [
    { choices: [{ index: 0, delta, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: reason }] },
    { choices: [], usage: { prompt_tokens: 5000, completion_tokens: 8192, total_tokens: 13192 } },
  ];
  return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function setup(replies: Array<{ delta: Record<string, unknown>; reason: string }>, cap: number | null = 8192) {
  const requests: Record<string, unknown>[] = [];
  const commits: string[] = [];
  const provider = new OpenAICompatibleProvider({
    baseUrl: 'https://example.test/v1', apiKey: '',
    fetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      const reply = replies[Math.min(requests.length - 1, replies.length - 1)]!;
      return sseResponse(reply.delta, reply.reason);
    },
  });
  const wrapped = compactingProvider(provider, {
    contextWindow: 60000, keepRecentTokens: 100,
    manual: { instructions: '' },
    commit: async record => { commits.push(record.summary); },
  });
  const run = async () => {
    const delays: number[] = [];
    for await (const event of wrapped.stream({
      model: 'test', messages,
      extra: { ...(cap ? { max_tokens: cap } : {}), reasoning_effort: 'high' },
    })) {
      if (event.type === 'context-status' && event.retry) delays.push(event.delayMs!);
    }
    return delays;
  };
  return { requests, commits, run };
}

test('uncapped summary retries omit output parameters on the wire and preserve reasoning', async () => {
  const { requests, commits, run } = setup([
    { delta: { content: 'partial' }, reason: 'length' },
    { delta: { content: 'Completed summary.' }, reason: 'stop' },
  ], null);
  await run();
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(Object.hasOwn(request, 'max_tokens'), false);
    assert.equal(Object.hasOwn(request, 'max_completion_tokens'), false);
    assert.equal(request.reasoning_effort, 'high');
  }
  assert.deepEqual(commits, ['Completed summary.']);
});

test('provider requiring an explicit cap fails without guessing or committing', async () => {
  let calls = 0;
  const provider = new OpenAICompatibleProvider({ baseUrl: 'https://example.test/v1', apiKey: '',
    fetch: async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: 'max_tokens is required' } }), { status: 400 });
    },
  });
  const wrapped = compactingProvider(provider, { contextWindow: 60000, keepRecentTokens: 100,
    manual: { instructions: '' }, commit: async () => assert.fail('unexpected commit') });
  await assert.rejects(async () => {
    for await (const event of wrapped.stream({ model: 'test', messages })) void event;
  }, /max_tokens is required/);
  assert.equal(calls, 1);
});

test('summary requests preserve explicit reasoning settings and output caps', async () => {
  const { requests, commits, run } = setup([{ delta: { content: 'Completed summary.' }, reason: 'stop' }]);
  await run();
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.max_tokens, 8192);
  assert.equal(requests[0]!.reasoning_effort, 'high');
  assert.deepEqual(commits, ['Completed summary.']);
});

for (const [name, first] of [
  ['length-truncated', { delta: { content: 'Partial summary' }, reason: 'length' }],
  ['reasoning-only', { delta: { reasoning_content: 'Thinking about the summary.' }, reason: 'stop' }],
] as const) {
  test(`${name} summary retries with a shorter text-only request and commits`, async () => {
    const { requests, commits, run } = setup([
      first,
      { delta: { content: 'Completed summary.' }, reason: 'stop' },
    ]);
    const delays = await run();
    assert.deepEqual(delays, [2000]);
    assert.equal(requests.length, 2);
    assert.match(String((requests[1]!.messages as Array<{ content: string }>)[0]!.content), /Output only the summary\./);
    assert.deepEqual(commits, ['Completed summary.']);
    assert.deepEqual(messages, [
      { role: 'user', content: 'old task '.repeat(2000) },
      { role: 'assistant', content: 'old result', toolCalls: [] },
      { role: 'user', content: 'continue' },
    ]);
  });
}

test('persistent incomplete summaries fail after two retries without repeating the retry instruction', async () => {
  const { requests, commits, run } = setup([{ delta: { content: 'Partial summary' }, reason: 'length' }]);
  await assert.rejects(run, { message: localizedError('server.summaryIncomplete').message });
  assert.equal(requests.length, 3);
  const system = (index: number) => String((requests[index]!.messages as Array<{ content: string }>)[0]!.content);
  assert.equal(system(1).match(/Output only the summary\./g)?.length, 1);
  assert.equal(system(2), system(1));
  assert.deepEqual(commits, []);
  assert.equal(messages[0]!.content, 'old task '.repeat(2000));
});
