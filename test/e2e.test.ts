/**
 * End-to-end: a real HTTP server that speaks the OpenAI streaming protocol,
 * behind the real `OpenAICompatibleProvider`, driving the real `Agent` loop and
 * its tool execution.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import { Agent, defineTool } from '@long/agent-core';
import { OpenAICompatibleProvider } from '@long/ai';
import type { JsonObject } from '@long/ai';

function writeSSE(response: ServerResponse, payloads: readonly (JsonObject | 'DONE')[]): void {
  for (const payload of payloads) {
    response.write(`data: ${payload === 'DONE' ? '[DONE]' : JSON.stringify(payload)}\n\n`);
  }
  response.end();
}

const addTool = defineTool({
  name: 'add',
  description: 'Add two integers',
  parameters: {
    type: 'object',
    properties: { a: { type: 'integer' }, b: { type: 'integer' } },
    required: ['a', 'b'],
    additionalProperties: false,
  },
  execute: (args: { a: number; b: number }) => ({ sum: args.a + args.b }),
});

describe('end-to-end over HTTP', () => {
  test('model asks for a tool, harness runs it, model answers with the result', async () => {
    const requests: Record<string, unknown>[][] = [];

    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages: Record<string, unknown>[];
        };
        requests.push(body.messages);

        const alreadyHasToolResult = body.messages.some((message) => message['role'] === 'tool');
        response.writeHead(200, { 'content-type': 'text/event-stream' });

        if (!alreadyHasToolResult) {
          // First turn: ask for the tool, with arguments split across chunks.
          response.write(
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_42","function":{"name":"add","arguments":"{\\"a\\": 20,"}}]}}]}\n\n',
          );
          response.write(
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"b\\": 22}"}}]}}]}\n\n',
          );
          writeSSE(response, [{ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }, 'DONE']);
          return;
        }

        writeSSE(response, [
          { choices: [{ delta: { content: '20 + 22 = 42.' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
          { choices: [], usage: { prompt_tokens: 40, completion_tokens: 8, total_tokens: 48 } },
          'DONE',
        ]);
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const provider = new OpenAICompatibleProvider({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'e2e',
      });
      const agent = new Agent({
        provider,
        model: 'e2e-model',
        system: 'You add numbers.',
        tools: [addTool],
      });

      const result = await agent.runToCompletion('What is 20 + 22?');

      assert.equal(result.finishReason, 'stop');
      assert.equal(result.text, '20 + 22 = 42.');
      assert.equal(result.steps, 2);
      assert.deepEqual(result.usage, { inputTokens: 40, outputTokens: 8, totalTokens: 48 });
      assert.deepEqual(
        result.messages.map((message) => message.role),
        ['system', 'user', 'assistant', 'tool', 'assistant'],
      );

      const toolMessage = result.messages[3];
      assert.equal(toolMessage?.role, 'tool');
      if (toolMessage?.role === 'tool') {
        assert.equal(toolMessage.toolCallId, 'call_42');
        assert.equal(toolMessage.isError, false);
        assert.match(toolMessage.content, /"sum": 42/);
      }

      // The second request carries the tool result in OpenAI wire format.
      assert.equal(requests.length, 2);
      const secondTurn = requests[1] ?? [];
      const sentToolResult = secondTurn.find((message) => message['role'] === 'tool');
      assert.ok(sentToolResult !== undefined, 'the tool result must be sent back to the model');
      assert.equal(sentToolResult['tool_call_id'], 'call_42');
      assert.match(String(sentToolResult['content']), /"sum": 42/);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
