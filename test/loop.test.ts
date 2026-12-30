import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Agent } from '@long/agent-core';
import type { AgentEvent } from '@long/agent-core';
import type { LLMProvider } from '@long/ai';
import { MockProvider, textTurn, toolCallTurn } from '@long/ai';
import { ToolRegistry, defineTool } from '@long/agent-core';
import type { AssistantMessage, Message, ToolMessage } from '@long/ai';

const searchTool = defineTool({
  name: 'search',
  description: 'Search the knowledge base',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
    additionalProperties: false,
  },
  execute: (args: { query: string }) => `results for ${args.query}`,
});

function roles(messages: readonly Message[]): string[] {
  return messages.map((message) => message.role);
}

function asAssistant(message: Message | undefined): AssistantMessage {
  assert.equal(message?.role, 'assistant');
  return message as AssistantMessage;
}

function asTool(message: Message | undefined): ToolMessage {
  assert.equal(message?.role, 'tool');
  return message as ToolMessage;
}

describe('Agent: read-only scheduling', () => {
  test('overlaps reads but serializes writes as barriers', async () => {
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const names = ['read', 'stat', 'write', 'shell', 'list'];
    const tools = names.map((name) => defineTool({
      name, description: name, parameters: { type: 'object', properties: {} },
      execute: async () => {
        events.push(`start:${name}`);
        if (name === 'read') await gate;
        if (name === 'stat') release();
        events.push(`end:${name}`);
        return 'ok';
      },
    }));
    const agent = new Agent({
      provider: new MockProvider([toolCallTurn(names.map((name) => ({ name }))), textTurn('done')]),
      model: 'mock', tools, parallelToolCalls: 'read-only', toolTimeoutMs: 1000,
    });
    await agent.runToCompletion('go');
    assert.ok(events.indexOf('start:stat') < events.indexOf('end:read'));
    assert.ok(events.indexOf('end:read') < events.indexOf('start:write'));
    assert.ok(events.indexOf('end:write') < events.indexOf('start:shell'));
    assert.ok(events.indexOf('end:shell') < events.indexOf('start:list'));
  });
});

describe('Agent: single turn', () => {
  test('streams text and records the conversation', async () => {
    const provider = new MockProvider([textTurn('Hello there', { usage: { inputTokens: 5, outputTokens: 3 } })]);
    const agent = new Agent({ provider, model: 'mock-1', system: 'Be terse.' });

    const seen: AgentEvent['type'][] = [];
    let result: Awaited<ReturnType<typeof agent.runToCompletion>> | undefined;
    for await (const event of agent.run('hi')) {
      seen.push(event.type);
      if (event.type === 'done') result = event.result;
    }

    assert.deepEqual(seen, ['step-start', 'text-delta', 'step-finish', 'done']);
    assert.equal(result?.text, 'Hello there');
    assert.equal(result?.finishReason, 'stop');
    assert.equal(result?.steps, 1);
    assert.equal(result?.aborted, false);
    assert.deepEqual(roles(result?.messages ?? []), ['system', 'user', 'assistant']);
    assert.deepEqual(result?.usage, { inputTokens: 5, outputTokens: 3, totalTokens: 8 });

    const request = provider.requests[0]!;
    assert.equal(request.model, 'mock-1');
    assert.deepEqual(request.messages[0], { role: 'system', content: 'Be terse.' });
    assert.equal(request.tools, undefined);
  });

  test('sums prompt cache reads across steps and omits the field when unreported', async () => {
    const noopTool = defineTool({
      name: 'noop',
      description: 'Does nothing',
      parameters: { type: 'object', properties: {} },
      execute: () => 'ok',
    });

    const cached = new MockProvider([
      // Cached tokens are a subset of the prompt tokens, as providers report them.
      toolCallTurn([{ name: 'noop' }], { usage: { inputTokens: 552, outputTokens: 6, cacheReadTokens: 512 } }),
      textTurn('done', { usage: { inputTokens: 1600, outputTokens: 4, cacheReadTokens: 1536 } }),
    ]);
    const agent = new Agent({ provider: cached, model: 'mock-1', tools: [noopTool] });
    const result = await agent.runToCompletion('go');
    assert.deepEqual(result.usage, {
      inputTokens: 2152,
      outputTokens: 10,
      totalTokens: 2162,
      cacheReadTokens: 2048,
    });

    // A backend without a cache metric keeps the three-field shape, so callers
    // can spread `usage` into JSON without leaking `cacheReadTokens: 0`.
    const plain = new MockProvider([
      toolCallTurn([{ name: 'noop' }], { usage: { inputTokens: 5, outputTokens: 1 } }),
      textTurn('done', { usage: { inputTokens: 7, outputTokens: 2 } }),
    ]);
    const plainAgent = new Agent({ provider: plain, model: 'mock-1', tools: [noopTool] });
    const plainResult = await plainAgent.runToCompletion('go');
    assert.deepEqual(plainResult.usage, { inputTokens: 12, outputTokens: 3, totalTokens: 15 });
  });

  test('forwards sampling options and provider extras', async () => {
    const provider = new MockProvider([textTurn('ok')]);
    const agent = new Agent({
      provider,
      model: 'mock-1',
      temperature: 0.2,
      maxOutputTokens: 64,
      extra: { top_p: 0.9 },
    });
    await agent.runToCompletion('hi');
    const request = provider.requests[0]!;
    assert.equal(request.temperature, 0.2);
    assert.equal(request.maxOutputTokens, 64);
    assert.deepEqual(request.extra, { top_p: 0.9 });
  });

  test('reports the length finish reason', async () => {
    const provider = new MockProvider([textTurn('truncated', { finishReason: 'length' })]);
    const agent = new Agent({ provider, model: 'mock-1' });
    const result = await agent.runToCompletion('hi');
    assert.equal(result.finishReason, 'length');
  });

  test('keeps history across runs and resets on demand', async () => {
    const provider = new MockProvider([textTurn('one'), textTurn('two')]);
    const agent = new Agent({ provider, model: 'mock-1', system: 'sys' });

    await agent.runToCompletion('first');
    assert.deepEqual(roles(agent.history), ['system', 'user', 'assistant']);

    await agent.runToCompletion('second');
    assert.deepEqual(roles(provider.requests[1]?.messages ?? []), ['system', 'user', 'assistant', 'user']);

    agent.reset();
    assert.deepEqual(roles(agent.history), []);
  });

  test('stops cleanly when the consumer breaks out early', async () => {
    const provider = new MockProvider([textTurn('some text')]);
    const agent = new Agent({ provider, model: 'mock-1' });

    for await (const event of agent.run('hi')) {
      if (event.type === 'text-delta') break;
    }

    // The generator is closed, the run is abandoned, and no further request is made.
    assert.equal(provider.callCount, 1);
    assert.deepEqual(roles(agent.history), ['user']);
  });

  test('push seeds history for restored sessions', async () => {
    const provider = new MockProvider([textTurn('resumed')]);
    const agent = new Agent({ provider, model: 'mock-1' });
    agent.push({ role: 'user', content: 'earlier question' }, { role: 'assistant', content: 'earlier answer', toolCalls: [] });
    const result = await agent.runToCompletion('continue');
    assert.deepEqual(roles(result.messages), ['user', 'assistant', 'user', 'assistant']);
  });
});

describe('Agent: tool calling', () => {
  test('executes a tool and feeds the result back', async () => {
    const provider = new MockProvider([
      toolCallTurn([{ id: 'call_s', name: 'search', arguments: { query: 'harness' } }]),
      textTurn('Found it.'),
    ]);
    const agent = new Agent({ provider, model: 'mock-1', tools: [searchTool] });

    const result = await agent.runToCompletion('look up harness');

    assert.equal(result.finishReason, 'stop');
    assert.equal(result.steps, 2);
    assert.equal(result.text, 'Found it.');
    assert.deepEqual(roles(result.messages), ['user', 'assistant', 'tool', 'assistant']);

    const assistant = asAssistant(result.messages[1]);
    assert.equal(assistant.toolCalls.length, 1);
    assert.equal(assistant.toolCalls[0]?.id, 'call_s');
    assert.deepEqual(assistant.toolCalls[0]?.arguments, { query: 'harness' });

    const toolMessage = asTool(result.messages[2]);
    assert.equal(toolMessage.toolCallId, 'call_s');
    assert.equal(toolMessage.content, 'results for harness');
    assert.equal(toolMessage.isError, false);

    // The second request carries the tool spec and the tool result.
    const second = provider.requests[1]!;
    assert.equal(second.tools?.length, 1);
    assert.equal(second.tools?.[0]?.name, 'search');
    assert.deepEqual(roles(second.messages), ['user', 'assistant', 'tool']);
  });

  test('emits tool-call and tool-result events', async () => {
    const provider = new MockProvider([
      toolCallTurn([{ id: 'call_s', name: 'search', arguments: { query: 'x' } }]),
      textTurn('done'),
    ]);
    const agent = new Agent({ provider, model: 'mock-1', tools: [searchTool] });

    const events: AgentEvent[] = [];
    for await (const event of agent.run('go')) events.push(event);

    // A step closes after its tool results, then the next step begins.
    assert.deepEqual(
      events.map((event) => event.type),
      ['step-start', 'tool-call-delta', 'tool-call-delta', 'tool-call-delta', 'tool-call', 'tool-result', 'step-finish', 'step-start', 'text-delta', 'step-finish', 'done'],
    );

    const fragments = events.filter(event => event.type === 'tool-call-delta');
    assert.ok(fragments.every(event => event.step === 1 && event.index === 0));
    assert.equal(fragments.map(event => event.argumentsDelta ?? '').join(''), '{"query":"x"}');
    const call = events.find((event) => event.type === 'tool-call');
    assert.equal(call?.type === 'tool-call' ? call.call.name : undefined, 'search');

    const toolResult = events.find((event) => event.type === 'tool-result');
    assert.equal(toolResult?.type, 'tool-result');
    if (toolResult?.type === 'tool-result') {
      assert.equal(toolResult.result.isError, false);
      assert.equal(toolResult.result.content, 'results for x');
    }
  });

  test('runs multiple tool calls from one turn in order', async () => {
    const provider = new MockProvider([
      toolCallTurn([
        { id: 'call_1', name: 'search', arguments: { query: 'first' } },
        { id: 'call_2', name: 'search', arguments: { query: 'second' } },
      ]),
      textTurn('both done'),
    ]);
    const agent = new Agent({ provider, model: 'mock-1', tools: [searchTool] });
    const result = await agent.runToCompletion('go');

    const toolMessages = result.messages.filter((message): message is ToolMessage => message.role === 'tool');
    assert.deepEqual(
      toolMessages.map((message) => [message.toolCallId, message.content]),
      [
        ['call_1', 'results for first'],
        ['call_2', 'results for second'],
      ],
    );
  });

  test('feeds a thrown tool error back so the model can recover', async () => {
    const failing = defineTool({
      name: 'failing',
      description: 'always fails',
      parameters: { type: 'object', properties: {} },
      execute: () => {
        throw new Error('upstream 503');
      },
    });
    const provider = new MockProvider([
      toolCallTurn([{ id: 'call_f', name: 'failing', arguments: {} }]),
      textTurn('Recovered.'),
    ]);
    const agent = new Agent({ provider, model: 'mock-1', tools: [failing] });
    const result = await agent.runToCompletion('go');

    const toolMessage = asTool(result.messages[2]);
    assert.equal(toolMessage.isError, true);
    assert.match(toolMessage.content, /upstream 503/);
    assert.equal(result.text, 'Recovered.');
  });

  test('reports invalid arguments as an error result', async () => {
    const provider = new MockProvider([
      toolCallTurn([{ id: 'call_s', name: 'search', arguments: {} }]),
      textTurn('ok'),
    ]);
    const agent = new Agent({ provider, model: 'mock-1', tools: [searchTool] });
    const result = await agent.runToCompletion('go');
    const toolMessage = asTool(result.messages[2]);
    assert.equal(toolMessage.isError, true);
    assert.match(toolMessage.content, /query is required/);
  });

  test('reports unknown tools without crashing the run', async () => {
    const provider = new MockProvider([
      toolCallTurn([{ id: 'call_x', name: 'nope', arguments: {} }]),
      textTurn('ok'),
    ]);
    const agent = new Agent({ provider, model: 'mock-1', tools: [searchTool] });
    const result = await agent.runToCompletion('go');
    const toolMessage = asTool(result.messages[2]);
    assert.equal(toolMessage.isError, true);
    assert.match(toolMessage.content, /Unknown tool "nope"/);
  });

  test('reports malformed tool arguments as an error result', async () => {
    const provider = new MockProvider([
      toolCallTurn([{ id: 'call_s', name: 'search', arguments: '{"query":' }]),
      textTurn('ok'),
    ]);
    const agent = new Agent({ provider, model: 'mock-1', tools: [searchTool] });
    const result = await agent.runToCompletion('go');
    const toolMessage = asTool(result.messages[2]);
    assert.equal(toolMessage.isError, true);
    assert.match(toolMessage.content, /not valid JSON/);
  });

  test('times out a tool, even one that ignores its signal', async () => {
    // A tool that ignores cancellation cannot hold the loop indefinitely.
    const stubborn = defineTool({
      name: 'slow',
      description: 'never settles',
      parameters: { type: 'object', properties: {} },
      execute: () => new Promise(() => {}),
    });

    const provider = new MockProvider([
      toolCallTurn([{ id: 'call_slow', name: 'slow', arguments: {} }]),
      textTurn('reported uncertainty'),
      textTurn('next request'),
    ]);
    const agent = new Agent({ provider, model: 'mock-1', tools: [stubborn], toolTimeoutMs: 20, translate() { throw Error('translator failed'); } });
    const result = await agent.runToCompletion('go');
    const toolMessage = asTool(result.messages[2]);
    assert.equal(toolMessage.isError, true);
    assert.match(toolMessage.content, /timed out after 20ms/);
    assert.deepEqual(toolMessage.diagnostic, { kind: 'timeout', milliseconds: 20 });
    assert.match(toolMessage.modelContent ?? '', /read-only status check/);
    assert.equal(result.finishReason, 'stop');
    assert.equal(provider.callCount, 2);
    assert.equal(agent.outcomeUnknown, true);
    assert.equal((await agent.runToCompletion('next')).text, 'next request');
  });

  test('passes compact tool view alongside structured history to the provider', async () => {
    const provider = new MockProvider([toolCallTurn([{ id: 'lookup', name: 'compact', arguments: {} }]), textTurn('done')]);
    const agent = new Agent({ provider, model: 'mock', tools: [{ name: 'compact', description: 'test', parameters: { type: 'object' },
      execute: () => ({ body: 'evidence', extra: false }), renderForModel: () => 'evidence' }] });
    const result = await agent.runToCompletion('go');
    const requested = provider.requests[1]!.messages.find((m) => m.role === 'tool');
    assert.ok(requested?.role === 'tool');
    assert.equal(requested.modelContent, 'evidence');
    assert.equal(JSON.parse(requested.content).body, 'evidence');
    const saved = result.messages.find((m) => m.role === 'tool')!;
    assert.equal(JSON.parse(saved.content).body, 'evidence');
  });

  test('reserves the final turn for a tool-free report without claiming completion', async () => {
    const provider = new MockProvider([
      toolCallTurn([{ id: 'lookup', name: 'search', arguments: { query: 'evidence' } }]),
      textTurn('Confirmed evidence; root cause still unknown.'),
    ]);
    const agent = new Agent({ provider, model: 'mock', tools: [searchTool], maxSteps: 2, summarizeAtLimit: true, extra: { max_tokens: 128000 } });
    const result = await agent.runToCompletion('investigate');
    assert.equal(result.finishReason, 'max-steps');
    assert.equal(result.steps, 2);
    assert.match(result.text, /root cause still unknown/);
    assert.equal(provider.requests[1]!.tools, undefined);
    assert.equal(provider.requests[1]!.extra?.['max_tokens'], 8192);
    assert.match(String(provider.requests[1]!.messages.at(-1)?.content), /禁止调用工具/);
    assert.ok(provider.requests[1]!.signal);
    assert.deepEqual(result.messages.slice(0, -1), provider.requests[1]!.messages.slice(0, -1));
    assert.equal(result.messages.some(m => m.role === 'user' && m.internal), false);
  });

  test('continuation drops expired internal budget notices but keeps reports and user messages', async () => {
    const provider = new MockProvider([
      toolCallTurn([{ id: 'first', name: 'search', arguments: { query: 'first' } }]),
      textTurn('Progress report'),
      toolCallTurn([{ id: 'second', name: 'search', arguments: { query: 'next' } }]),
      textTurn('Next report'),
    ]);
    const agent = new Agent({ provider, model: 'mock', tools: [searchTool], maxSteps: 2, summarizeAtLimit: true });
    await agent.runToCompletion('investigate');
    const notice = provider.requests[1]!.messages.at(-1)!;
    assert.ok(notice.role === 'user' && notice.internal);
    await agent.runToCompletion('continue');
    assert.ok(provider.requests[2]!.tools?.some(tool => tool.name === 'search'));
    assert.equal(provider.requests[2]!.messages.some(m => m.role === 'user' && m.internal), false);
    assert.ok(provider.requests[2]!.messages.some(m => m.content === 'Progress report'));

    const restoredProvider = new MockProvider([textTurn('Resumed')]);
    const restored = new Agent({ provider: restoredProvider, model: 'mock', tools: [searchTool] });
    restored.push(
      { role: 'user', content: 'original request' }, notice,
      { role: 'assistant', content: 'Saved report', toolCalls: [] },
      { role: 'user', content: notice.content },
      { role: 'user', internal: true, content: 'Other internal instruction' },
    );
    await restored.runToCompletion('continue');
    const messages = restoredProvider.requests[0]!.messages;
    assert.equal(messages.filter(m => m.content === notice.content).length, 1);
    assert.ok(messages.some(m => m.role === 'user' && !m.internal && m.content === notice.content));
    assert.ok(messages.some(m => m.content === 'Saved report'));
    assert.ok(messages.some(m => m.content === 'Other internal instruction'));
    assert.ok(restored.history.includes(notice)); // Imported audit history is not destroyed.
  });

  test('summary sends only the configured token-limit field', async () => {
    const provider = new MockProvider([textTurn('Progress report')]);
    const agent = new Agent({ provider, model: 'mock', maxSteps: 1, summarizeAtLimit: true,
      maxOutputTokens: 9999, extra: { max_completion_tokens: 128000, max_tokens: 9999 } });
    await agent.runToCompletion('investigate');
    assert.equal(provider.requests[0]!.maxOutputTokens, undefined);
    assert.equal(provider.requests[0]!.extra?.['max_tokens'], undefined);
    assert.equal(provider.requests[0]!.extra?.['max_completion_tokens'], 8192);
  });

  test('preserves truncation of the final report', async () => {
    const provider = new MockProvider([[{ type: 'text-delta', text: 'Partial report' }, { type: 'finish', reason: 'length' }]]);
    const result = await new Agent({ provider, model: 'mock', maxSteps: 1, summarizeAtLimit: true }).runToCompletion('investigate');
    assert.equal(result.finishReason, 'length');
    assert.equal(result.text, 'Partial report');
  });

  test('a failed final report exposes the failure instead of hiding it behind the step limit', async () => {
    const provider = new MockProvider([() => { throw new Error('summary unavailable'); }]);
    const agent = new Agent({ provider, model: 'mock', maxSteps: 1, summarizeAtLimit: true });
    const result = await agent.runToCompletion('investigate');
    assert.equal(result.finishReason, 'error');
    assert.match(String(result.error), /阶段总结失败/);
    assert.equal(result.aborted, false);
  });

  test('rejects invalid maxSteps in Agent Core', () => {
    for (const maxSteps of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => new Agent({ model: 'mock', provider: new MockProvider([]), maxSteps }),
        { name: 'RangeError', message: /maxSteps/ });
    }
  });

  for (const options of [{}, { maxSteps: 0 }]) {
    test(`unlimited steps ${JSON.stringify(options)} allow 50 repeated calls without a budget notice`, async () => {
      const provider = new MockProvider([
        ...Array.from({ length: 50 }, (_, i) => toolCallTurn([{ id: `s${i}`, name: 'search', arguments: { query: 'loop' } }])),
        textTurn('done'),
      ]);
      const agent = new Agent({ provider, model: 'mock', tools: [searchTool], summarizeAtLimit: true, ...options });
      const result = await agent.runToCompletion('go');
      assert.equal(result.steps, 51);
      assert.equal(result.finishReason, 'stop');
      assert.equal(result.messages.filter(m => m.role === 'tool' && !m.isError).length, 50);
      assert.ok(provider.requests.every(r => r.messages.filter(m => m.role === 'user').length === 1));
    });
  }

  test('stops after maxSteps while the model keeps calling tools', async () => {
    const provider = new MockProvider(
      [toolCallTurn([{ id: 'call_s', name: 'search', arguments: { query: 'loop' } }])],
      { whenExhausted: 'repeat-last' },
    );
    const agent = new Agent({ provider, model: 'mock-1', tools: [searchTool], maxSteps: 3 });
    const result = await agent.runToCompletion('go');

    assert.equal(result.steps, 3);
    assert.equal(result.finishReason, 'max-steps');
    assert.equal(provider.callCount, 3);

    // Unanswered tool calls would poison the history for a resumed session.
    const last = result.messages.at(-1);
    assert.equal(last?.role, 'tool');
    assert.match(last?.role === 'tool' ? last.content : '', /reached its 3-step limit/);
    const answers = new Set(
      result.messages.filter((message): message is ToolMessage => message.role === 'tool').map((m) => m.toolCallId),
    );
    const callIds = result.messages
      .filter((message): message is AssistantMessage => message.role === 'assistant')
      .flatMap((message) => message.toolCalls.map((call) => call.id));
    assert.ok(callIds.every((id) => answers.has(id)), 'every tool call must have a matching tool message');
  });
});

describe('Agent: failures and cancellation', () => {
  test('surfaces provider errors as an error event and finish reason', async () => {
    const provider = new MockProvider([
      () => {
        throw new Error('connection reset');
      },
    ]);
    const agent = new Agent({ provider, model: 'mock-1' });

    const events: AgentEvent[] = [];
    for await (const event of agent.run('hi')) events.push(event);

    const errorEvent = events.find((event) => event.type === 'error');
    assert.equal(errorEvent?.type, 'error');
    const done = events.at(-1);
    assert.equal(done?.type, 'done');
    if (done?.type === 'done') {
      assert.equal(done.result.finishReason, 'error');
      assert.match(String((done.result.error as Error).message), /connection reset/);
    }
  });

  test('does nothing when the signal is already aborted', async () => {
    const provider = new MockProvider([textTurn('never')]);
    const agent = new Agent({ provider, model: 'mock-1' });
    const controller = new AbortController();
    controller.abort();

    const result = await agent.runToCompletion('hi', { signal: controller.signal });
    assert.equal(result.aborted, true);
    assert.equal(result.finishReason, 'aborted');
    assert.equal(result.steps, 0);
    assert.equal(provider.callCount, 0);
  });

  test('marks the run aborted when cancellation lands mid-stream', async () => {
    const controller = new AbortController();
    const provider: LLMProvider = {
      name: 'aborting',
      async *stream() {
        yield { type: 'text-delta', text: 'partial' };
        controller.abort();
        yield { type: 'finish', reason: 'stop' };
      },
    };
    const agent = new Agent({ provider, model: 'mock-1' });
    const result = await agent.runToCompletion('hi', { signal: controller.signal });

    assert.equal(result.aborted, true);
    assert.equal(result.finishReason, 'aborted');
    assert.equal(result.text, 'partial');
    assert.deepEqual(roles(result.messages), ['user', 'assistant']);
  });

  test('reports a provider AbortError when the caller did not cancel', async () => {
    const provider = new MockProvider([
      () => {
        const error = new Error('The operation was aborted.');
        error.name = 'AbortError';
        throw error;
      },
    ]);
    const agent = new Agent({ provider, model: 'mock-1', maxSteps: 1 });
    const result = await agent.runToCompletion('hi', { signal: new AbortController().signal });
    assert.equal(result.aborted, false);
    assert.equal(result.finishReason, 'error');
    assert.match(String(result.error), /operation was aborted/);
  });

  test('retains streamed text on failure without committing tool calls', async () => {
    const provider: LLMProvider = { name: 'failing', async *stream() {
      yield { type: 'text-delta', text: 'partial evidence' };
      for (const event of toolCallTurn([{ name: 'action' }])) if (event.type === 'tool-call-delta') yield event;
      throw new Error('stream lost');
    } };
    let calls = 0;
    const action = defineTool({ name: 'action', description: '', parameters: { type: 'object' }, execute: () => ++calls });
    const result = await new Agent({ provider, model: 'mock', tools: [action] }).runToCompletion('go');
    assert.equal(result.finishReason, 'error');
    assert.equal(result.text, 'partial evidence');
    assert.deepEqual(result.messages.at(-1), { role: 'assistant', content: 'partial evidence', toolCalls: [] });
    assert.equal(calls, 0);
  });

  test('continues after a model timeout without replaying the previous tool', async () => {
    let calls = 0;
    const action = defineTool({ name: 'action', description: '', parameters: { type: 'object' }, execute: () => ++calls });
    const provider = new MockProvider([toolCallTurn([{ name: 'action' }]), () => { throw new DOMException('idle deadline', 'TimeoutError'); }, textTurn('continued')]);
    const result = await new Agent({ provider, model: 'mock', tools: [action] }).runToCompletion('go');
    assert.equal(result.text, 'continued');
    assert.equal(calls, 1);
    assert.ok(result.messages.some(message => message.role === 'user' && message.internal && /do not replay/.test(message.content)));
  });

  test('answers pending tool calls when cancellation lands before execution', async () => {
    const controller = new AbortController();
    const provider: LLMProvider = {
      name: 'aborting-tools',
      async *stream() {
        yield { type: 'tool-call-delta', index: 0, id: 'call_abort', name: 'search', argumentsDelta: '{"query":"x"}' };
        controller.abort();
        yield { type: 'finish', reason: 'tool-calls' };
      },
    };
    const agent = new Agent({ provider, model: 'mock-1', tools: [searchTool] });
    const result = await agent.runToCompletion('hi', { signal: controller.signal });

    assert.equal(result.aborted, true);
    assert.equal(result.finishReason, 'aborted');
    const toolMessage = asTool(result.messages.at(-1));
    assert.equal(toolMessage.toolCallId, 'call_abort');
    assert.equal(toolMessage.isError, true);
    assert.match(toolMessage.content, /Not executed: the run was aborted/);
  });

  test('turns a provider-reported error finish reason into a result error', async () => {
    const provider = new MockProvider([[{ type: 'finish', reason: 'error', message: 'overloaded' }]]);
    const agent = new Agent({ provider, model: 'mock-1' });
    const result = await agent.runToCompletion('hi');

    assert.equal(result.finishReason, 'error');
    assert.equal(result.error instanceof Error, true);
    assert.match(String((result.error as Error).message), /overloaded/);
  });

  test('accepts a ToolRegistry instance', async () => {
    const provider = new MockProvider([
      toolCallTurn([{ id: 'call_s', name: 'search', arguments: { query: 'registry' } }]),
      textTurn('ok'),
    ]);
    const registry = new ToolRegistry([searchTool]);
    const agent = new Agent({ provider, model: 'mock-1', tools: registry });
    assert.equal(agent.tools, registry);
    const result = await agent.runToCompletion('go');
    assert.equal(asTool(result.messages[2]).content, 'results for registry');
  });
});
