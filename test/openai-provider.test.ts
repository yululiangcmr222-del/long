import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import { OpenAICompatibleProvider, mapFinishReason, toWireMessages } from '@long/ai';
import { AbortedError, ProviderError } from '@long/ai';
import { Agent } from '@long/agent-core';
import { TurnAssembler } from '@long/ai';
import { collectProviderEvents } from '@long/ai';
import type { ChatRequest } from '@long/ai';
import type { JsonObject, Message } from '@long/ai';

interface RecordedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: JsonObject;
}

/** Start a throwaway HTTP server, run the case, then close it. */
async function withServer(
  handler: (request: RecordedRequest, response: ServerResponse) => void,
  run: (baseUrl: string, requests: RecordedRequest[]) => Promise<void>,
): Promise<void> {
  const requests: RecordedRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const recorded: RecordedRequest = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: raw === '' ? {} : (JSON.parse(raw) as JsonObject),
      };
      requests.push(recorded);
      handler(recorded, response);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${address.port}/v1`, requests);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function sendSSE(response: ServerResponse, payloads: readonly (JsonObject | string | 'DONE')[]): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const payload of payloads) {
    const data = payload === 'DONE' ? '[DONE]' : JSON.stringify(payload);
    response.write(`data: ${data}\n\n`);
  }
  response.end();
}

function provider(baseUrl: string, overrides: Partial<ConstructorParameters<typeof OpenAICompatibleProvider>[0]> = {}) {
  return new OpenAICompatibleProvider({
    baseUrl,
    apiKey: 'test-key',
    retryBaseDelayMs: 1,
    ...overrides,
  });
}

test('replays only reasoning_content from the same supported route and model', async () => {
  await withServer((_req, res) => sendSSE(res, [
    { choices: [{ delta: { reasoning: 'display' } }] },
    { choices: [{ delta: { reasoning_content: 'first', tool_calls: [{ index: 0, id: 't1', function: { name: 'read', arguments: '{}' } }] } }] },
    'DONE',
  ]), async (baseUrl, recorded) => {
    for (const model of ['workbuddy/minimax-m4', 'deepseek-v4-pro', 'custom/opaque-alias']) {
      const client = provider(baseUrl);
      const turn = new TurnAssembler();
      for await (const event of client.stream({ model, messages: [] })) turn.push(event);
      const { reasoning, reasoningSource, replayReasoning, toolCalls } = turn.finish();
      assert.equal(reasoning, 'displayfirst');
      assert.equal(replayReasoning, 'first');
      assert.ok(reasoningSource);
      const messages: Message[] = [
        { role: 'assistant', content: '', reasoning, reasoningSource, replayReasoning, toolCalls },
        { role: 'tool', toolCallId: 't1', toolName: 'read', content: 'done', isError: false },
        { role: 'assistant', content: 'answer', reasoning, reasoningSource, replayReasoning, toolCalls: [] },
        { role: 'assistant', content: 'legacy', reasoning, toolCalls: [] },
      ];
      const before = recorded.length;
      for (const extra of [{ model: 'other' }, { messages: [] }] as JsonObject[]) {
        await assert.rejects(collectProviderEvents(client, { model, messages, extra }), /extra cannot override/);
      }
      assert.equal(recorded.length, before);
      await collectProviderEvents(provider(baseUrl, { replayReasoningContent: false }), { model, messages });
      assert.ok((recorded.at(-1)!.body['messages'] as JsonObject[]).every(m => !('reasoning_content' in m)));
      for (const [target, id, expected] of [[model, '', true], [model, 'other', false], ['gpt-test', '', false], ['deepseek-other', '', false]] as const) {
        await collectProviderEvents(provider(baseUrl, { providerId: id }), { model: target, messages });
        const wire = recorded.at(-1)!.body['messages'] as JsonObject[];
        assert.deepEqual(wire.map(m => m['reasoning_content']), [expected ? 'first' : undefined, undefined, expected ? 'first' : undefined, undefined]);
        assert.equal((wire[0]!['tool_calls'] as JsonObject[])[0]!['id'], wire[1]!['tool_call_id']);
      }
    }
  });
});

test('round trips alias and structured replay metadata through saved history', async () => {
  for (const field of ['reasoning', 'reasoning_text', 'reasoning_details'] as const) {
    const structured = field === 'reasoning_details';
    const chunk = (part: string) => ({ choices: [{ delta: { [field]: structured ? [{ type: 'reasoning.summary', summary: part }] : part } }] });
    await withServer((_req, res) => sendSSE(res, [chunk('a'), chunk('b'), 'DONE']), async (baseUrl, recorded) => {
      const client = provider(baseUrl, { requireEmptyReasoningContent: true });
      const turn = new TurnAssembler();
      for await (const event of client.stream(simpleRequest)) turn.push(event);
      const messages: Message[] = JSON.parse(JSON.stringify([{ ...turn.finish(), role: 'assistant', content: 'ok' }]));
      await collectProviderEvents(client, { ...simpleRequest, messages });
      const wire = (recorded.at(-1)!.body['messages'] as JsonObject[])[0]!;
      assert.deepEqual(wire[field], structured ? [{ type: 'reasoning.summary', summary: 'ab' }] : 'ab');
      assert.equal(wire['reasoning_content'], '');
      await collectProviderEvents(client, { model: 'other', messages });
      assert.equal((recorded.at(-1)!.body['messages'] as JsonObject[])[0]![field], undefined);
    });
  }
});

test('replays the first nonempty signature when merging reasoning text fragments', async () => {
  const fragment = (text: string, signature: string) => ({ choices: [{ delta: {
    reasoning_details: [{ type: 'reasoning.text', index: 0, text, signature }],
  } }] });
  await withServer((_req, res) => sendSSE(res, [fragment('a', ''), fragment('b', 'signed'), fragment('c', 'later'), 'DONE']), async (baseUrl, recorded) => {
    const client = provider(baseUrl);
    const turn = new TurnAssembler();
    for await (const event of client.stream(simpleRequest)) turn.push(event);
    const messages: Message[] = [{ ...turn.finish(), role: 'assistant', content: 'ok' }];
    await collectProviderEvents(client, { ...simpleRequest, messages });
    const wire = (recorded.at(-1)!.body['messages'] as JsonObject[])[0]!;
    assert.deepEqual(wire['reasoning_details'], [{ type: 'reasoning.text', index: 0, text: 'abc', signature: 'signed' }]);
  });
});

const simpleRequest: ChatRequest = {
  model: 'test-model',
  messages: [{ role: 'user', content: 'hi' }],
  temperature: 0.3,
  maxOutputTokens: 128,
};

describe('OpenAICompatibleProvider: streaming', () => {
  test('streams text, usage and finish reason', async () => {
    await withServer(
      (_request, response) => {
        sendSSE(response, [
          { choices: [{ delta: { role: 'assistant', content: 'Hel' } }] },
          { choices: [{ delta: { content: 'lo' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
          { choices: [], usage: { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 } },
          'DONE',
        ]);
      },
      async (baseUrl) => {
        const events = await collectProviderEvents(provider(baseUrl), simpleRequest);
        const text = events.filter((event) => event.type === 'text-delta').map((event) => event.text).join('');
        assert.equal(text, 'Hello');
        assert.deepEqual(
          events.find((event) => event.type === 'usage'),
          { type: 'usage', usage: { inputTokens: 9, outputTokens: 2, totalTokens: 11 } },
        );
        // Usage may arrive after the finish chunk; check for presence, not order.
        assert.deepEqual(events.find((event) => event.type === 'finish'), { type: 'finish', reason: 'stop' });
      },
    );
  });

  test('normalizes prompt cache hits from OpenAI and DeepSeek usage shapes', async () => {
    await withServer(
      (_request, response) => {
        sendSSE(response, [
          { choices: [{ delta: { content: 'hi' } }] },
          {
            choices: [],
            usage: {
              prompt_tokens: 1200,
              completion_tokens: 8,
              total_tokens: 1208,
              prompt_tokens_details: { cached_tokens: 1024 },
            },
          },
          'DONE',
        ]);
      },
      async (baseUrl) => {
        const events = await collectProviderEvents(provider(baseUrl), simpleRequest);
        assert.deepEqual(events.find((event) => event.type === 'usage'), {
          type: 'usage',
          usage: { inputTokens: 1200, outputTokens: 8, totalTokens: 1208, cacheReadTokens: 1024 },
        });
      },
    );

    await withServer(
      (_request, response) => {
        sendSSE(response, [
          { choices: [{ delta: { content: 'hi' } }] },
          {
            choices: [],
            usage: {
              prompt_tokens: 900,
              completion_tokens: 5,
              total_tokens: 905,
              prompt_cache_hit_tokens: 768,
            },
          },
          'DONE',
        ]);
      },
      async (baseUrl) => {
        const events = await collectProviderEvents(provider(baseUrl), simpleRequest);
        assert.deepEqual(events.find((event) => event.type === 'usage'), {
          type: 'usage',
          usage: { inputTokens: 900, outputTokens: 5, totalTokens: 905, cacheReadTokens: 768 },
        });
      },
    );
  });

  test('omits cacheReadTokens when the backend reports no cache metric', async () => {
    await withServer(
      (_request, response) => {
        sendSSE(response, [
          { choices: [{ delta: { content: 'hi' } }] },
          { choices: [], usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 } },
          'DONE',
        ]);
      },
      async (baseUrl) => {
        const events = await collectProviderEvents(provider(baseUrl), simpleRequest);
        assert.deepEqual(events.find((event) => event.type === 'usage'), {
          type: 'usage',
          usage: { inputTokens: 20, outputTokens: 3, totalTokens: 23 },
        });
      },
    );
  });

  test('maps reasoning_content to reasoning deltas', async () => {
    await withServer(
      (_request, response) => {
        sendSSE(response, [
          { choices: [{ delta: { reasoning_content: 'step 1' } }] },
          { choices: [{ delta: { reasoning: 'display only' } }] },
          { choices: [{ delta: { content: 'answer' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
          'DONE',
        ]);
      },
      async (baseUrl) => {
        const events = await collectProviderEvents(provider(baseUrl), simpleRequest);
        const deltas = events.filter((event) => event.type === 'reasoning-delta');
        assert.deepEqual(deltas.map(e => [e.text, !!e.reasoningSource]), [['step 1', true], ['display only', true]]);
      },
    );
  });

  test('normalizes streamed tool calls into assembleable deltas', async () => {
    await withServer(
      (_request, response) => {
        sendSSE(response, [
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, id: 'call_1', function: { name: 'search', arguments: '{"que' } }],
                },
              },
            ],
          },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"x"}' } }] } }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
          'DONE',
        ]);
      },
      async (baseUrl) => {
        const assembler = new TurnAssembler();
        for (const event of await collectProviderEvents(provider(baseUrl), simpleRequest)) assembler.push(event);
        const turn = assembler.finish();
        assert.equal(turn.finishReason, 'tool-calls');
        assert.equal(turn.toolCalls.length, 1);
        assert.deepEqual(turn.toolCalls[0]?.arguments, { query: 'x' });
      },
    );
  });

  test('parses events split across TCP chunks', async () => {
    await withServer(
      (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: {"choices":[{"delta":{"content":"spl');
        setTimeout(() => {
          response.write('it"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
          response.end('data: [DONE]\n\n');
        }, 10);
      },
      async (baseUrl) => {
        const events = await collectProviderEvents(provider(baseUrl), simpleRequest);
        const text = events.filter((event) => event.type === 'text-delta').map((event) => event.text).join('');
        assert.equal(text, 'split');
      },
    );
  });

  test('splits events when a stream mixes LF and CRLF separators', async () => {
    await withServer(
      (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        // First event ends with a bare blank line, the second with \r\n\r\n.
        response.write('data: {"choices":[{"delta":{"content":"a"}}]}\n\n');
        response.write('data: {"choices":[{"delta":{"content":"b"}}]}\r\n\r\n');
        response.write('data: [DONE]\n\n');
        response.end();
      },
      async (baseUrl) => {
        const events = await collectProviderEvents(provider(baseUrl), simpleRequest);
        assert.equal(
          events.filter((event) => event.type === 'text-delta').map((event) => event.text).join(''),
          'ab',
        );
      },
    );
  });

  test('does not forward model requests through redirects', async () => {
    await withServer((_req, res) => sendSSE(res, ['DONE']), async (destination, forwarded) => {
      for (const status of [307, 308]) {
        await withServer((_req, res) => res.writeHead(status, { location: destination }).end(), async (base, received) => {
          await assert.rejects(collectProviderEvents(provider(base), simpleRequest), ProviderError);
          assert.equal(received.length, 1);
          assert.equal(forwarded.length, 0);
        });
      }
    });
  });

  test('only sends single-choice requests', async () => {
    await withServer((_req, res) => sendSSE(res, ['DONE']), async (base, requests) => {
      await assert.rejects(collectProviderEvents(provider(base), { ...simpleRequest, extra: { n: 2 } }), /single choice/i);
      assert.equal(requests.length, 0);
      await collectProviderEvents(provider(base), { ...simpleRequest, extra: { n: 1 } });
      assert.equal(requests.length, 1);
    });
  });

  for (const variant of ['same chunk', 'later chunk']) test(`rejects alternative choices in ${variant} before tool execution`, async () => {
    let calls = 0;
    const call = { index: 0, delta: { tool_calls: [{ index: 0, id: 'one', function: { name: 'count', arguments: '{}' } }] }, finish_reason: 'tool_calls' };
    const other = { index: 1, delta: { content: 'alternative' } };
    await withServer((_req, res) => sendSSE(res, variant === 'same chunk' ? [{ choices: [call, other] }, 'DONE'] : [{ choices: [call] }, { choices: [other] }, 'DONE']), async base => {
      const agent = new Agent({ model: 'test', provider: provider(base), maxSteps: 2, tools: [{ name: 'count', description: 'count', parameters: { type: 'object' }, execute: () => ++calls }] });
      let reason;
      for await (const event of agent.run('go')) if (event.type === 'done') reason = event.result.finishReason;
      assert.equal(calls, 0);
      assert.equal(reason, 'error');
    });
  });

  test('explicit unknown finish reason never dispatches an assembled tool call', async () => {
    let calls = 0;
    await withServer((_req, res) => sendSSE(res, [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'one', function: { name: 'count', arguments: '{}' } }] }, finish_reason: 'error' }] }, 'DONE',
    ]), async base => {
      const agent = new Agent({ model: 'test', provider: provider(base), maxSteps: 2, tools: [{ name: 'count', description: 'count', parameters: { type: 'object' }, execute: () => ++calls }] });
      let reason;
      for await (const e of agent.run('go')) if (e.type === 'done') reason = e.result.finishReason;
      assert.equal(calls, 0);
      assert.equal(reason, 'error');
    });
  });

  test('rejects EOF even after a complete tool delta without a finish marker', async () => {
    await withServer(
      (_request, response) => {
        sendSSE(response, [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'one', function: { name: 'write', arguments: '{}' } }] } }] }]);
      },
      async (baseUrl) => {
        await assert.rejects(collectProviderEvents(provider(baseUrl), simpleRequest), /Incomplete provider stream/);
      },
    );
  });

  test('reports a stalled stream as a retryable provider error, not a cancellation', async () => {
    await withServer(
      (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
        // Never finish the response: the client must give up on its own.
      },
      async (baseUrl) => {
        await assert.rejects(
          collectProviderEvents(provider(baseUrl, { idleTimeoutMs: 60 }), simpleRequest),
          (error: unknown) => {
            assert.ok(error instanceof ProviderError);
            assert.match(error.message, /idle/);
            assert.equal(error.retryable, true);
            return true;
          },
        );
      },
    );
  });

  test('sends a well formed request', async () => {
    const messages: Message[] = [
      { role: 'system', content: 'be nice' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'search', arguments: { q: 'x' }, rawArguments: '{"q":"x"}' }] },
      { role: 'tool', toolCallId: 'c1', toolName: 'search', content: '{"body":"ok"}', modelContent: 'ok', isError: false },
    ];
    await withServer(
      (_request, response) => {
        sendSSE(response, [{ choices: [{ delta: { content: 'k' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, 'DONE']);
      },
      async (baseUrl, requests) => {
        const client = provider(baseUrl, { headers: { 'x-trace': '1' } });
        await collectProviderEvents(client, {
          ...simpleRequest,
          messages,
          tools: [{ name: 'search', description: 'search', parameters: { type: 'object', properties: {} } }],
          extra: { top_p: 0.5 },
        });

        const recorded = requests[0]!;
        assert.equal(recorded.method, 'POST');
        assert.equal(recorded.url, '/v1/chat/completions');
        assert.equal(recorded.headers.authorization, 'Bearer test-key');
        assert.equal(recorded.headers['x-trace'], '1');
        assert.equal(recorded.body['model'], 'test-model');
        assert.equal(recorded.body['stream'], true);
        assert.deepEqual(recorded.body['stream_options'], { include_usage: true });
        assert.equal(recorded.body['temperature'], 0.3);
        assert.equal(recorded.body['max_tokens'], 128);
        assert.equal(recorded.body['top_p'], 0.5);

        const wire = recorded.body['messages'] as JsonObject[];
        assert.deepEqual(wire[0], { role: 'system', content: 'be nice' });
        assert.equal(wire[2]?.['content'], null);
        assert.deepEqual(wire[2]?.['tool_calls'], [
          { id: 'c1', type: 'function', function: { name: 'search', arguments: '{"q":"x"}' } },
        ]);
        assert.deepEqual(wire[3], { role: 'tool', tool_call_id: 'c1', content: 'ok' });

        const tools = recorded.body['tools'] as JsonObject[];
        assert.equal(tools.length, 1);
        assert.deepEqual(tools[0]?.['function'], {
          name: 'search',
          description: 'search',
          parameters: { type: 'object', properties: {} },
        });
      },
    );
  });
});

describe('OpenAICompatibleProvider: failures', () => {
  test('retries a 500 and succeeds', async () => {
    let attempts = 0;
    await withServer(
      (_request, response) => {
        attempts += 1;
        if (attempts === 1) {
          response.writeHead(500, { 'content-type': 'application/json' });
          response.end('{"error":{"message":"boom"}}');
          return;
        }
        sendSSE(response, [{ choices: [{ delta: { content: 'recovered' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, 'DONE']);
      },
      async (baseUrl, requests) => {
        const events = await collectProviderEvents(provider(baseUrl), simpleRequest);
        assert.equal(requests.length, 2);
        assert.equal(
          events.filter((event) => event.type === 'text-delta').map((event) => event.text).join(''),
          'recovered',
        );
      },
    );
  });

  test('throws a non-retryable ProviderError with the response body', async () => {
    await withServer(
      (_request, response) => {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end('{"error":{"message":"bad request"}}');
      },
      async (baseUrl, requests) => {
        await assert.rejects(
          collectProviderEvents(provider(baseUrl), simpleRequest),
          (error: unknown) => {
            assert.ok(error instanceof ProviderError);
            assert.equal(error.status, 400);
            assert.equal(error.retryable, false);
            assert.match(error.body ?? '', /bad request/);
            return true;
          },
        );
        assert.equal(requests.length, 1);
      },
    );
  });

  test('reports a stream error payload as ProviderError', async () => {
    await withServer(
      (_request, response) => {
        sendSSE(response, [{ error: { message: 'quota exceeded', type: 'insufficient_quota' } }]);
      },
      async (baseUrl) => {
        await assert.rejects(collectProviderEvents(provider(baseUrl), simpleRequest), /quota exceeded/);
      },
    );
  });

  test('aborts an in-flight stream', async () => {
    await withServer(
      (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: {"choices":[{"delta":{"content":"start"}}]}\n\n');
        // Never end: the client must abort.
      },
      async (baseUrl) => {
        const controller = new AbortController();
        const client = provider(baseUrl);
        setTimeout(() => controller.abort(), 20);
        await assert.rejects(
          collectProviderEvents(client, { ...simpleRequest, signal: controller.signal }),
          (error: unknown) => error instanceof AbortedError,
        );
      },
    );
  });

  test('an upstream fetch timeout permits one model retry without reporting user cancellation', async () => {
    let requests = 0;
    const client = new OpenAICompatibleProvider({ baseUrl: 'http://127.0.0.1/v1', apiKey: 'k', maxRetries: 0,
      fetch: async () => { requests++; throw new DOMException('upstream deadline', 'TimeoutError'); },
    });
    const result = await new Agent({ provider: client, model: 'mock' }).runToCompletion('go', { signal: new AbortController().signal });
    assert.equal(requests, 2);
    assert.equal(result.aborted, false);
    assert.equal(result.finishReason, 'error');
    assert.match(String(result.error), /upstream deadline/);
  });

  test('retries network failures then gives up', async () => {
    const client = new OpenAICompatibleProvider({
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: 'k',
      maxRetries: 1,
      retryBaseDelayMs: 1,
    });
    await assert.rejects(collectProviderEvents(client, simpleRequest), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.retryable, true);
      return true;
    });
  });
});

describe('wire helpers', () => {
  test('maps conversation messages', () => {
    assert.deepEqual(toWireMessages([{ role: 'user', content: 'hi' }]), [{ role: 'user', content: 'hi' }]);
    assert.deepEqual(
      toWireMessages([{ role: 'assistant', content: 'plain', toolCalls: [] }]),
      [{ role: 'assistant', content: 'plain' }],
    );
  });

  test('maps finish reasons', () => {
    assert.equal(mapFinishReason('stop'), 'stop');
    assert.equal(mapFinishReason('length'), 'length');
    assert.equal(mapFinishReason('tool_calls'), 'tool-calls');
    assert.equal(mapFinishReason('content_filter'), 'content-filter');
    assert.equal(mapFinishReason('something_new'), undefined);
  });
});

 test('maps screenshot attachments without changing plain text messages', () => {
  const url = 'data:image/png;base64,aGVsbG8=';
  assert.deepEqual(toWireMessages([{ role: 'user', content: '看图', images: [url] }]), [
    { role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url } }] },
  ]);
  assert.deepEqual(toWireMessages([{ role: 'user', content: '', images: [url] }]), [
    { role: 'user', content: [{ type: 'image_url', image_url: { url } }] },
  ]);
});
