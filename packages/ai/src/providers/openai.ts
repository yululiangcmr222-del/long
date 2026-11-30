import { AbortedError, ProviderError, isAbortError } from '../errors.ts';
import type { ChatRequest, LLMProvider, ProviderEvent } from '../provider.ts';
import { parseJsonChunk, readSSE } from '../transport/sse.ts';
import type { FinishReason, JsonObject, Message, Usage } from '../types.ts';

export interface OpenAICompatibleOptions {
  /** API root including the version segment, e.g. `https://api.deepseek.com/v1`. */
  baseUrl: string;
  apiKey: string;
  /** Extra request headers (organization, tracing, ...). */
  headers?: Record<string, string>;
  /** Send `stream_options.include_usage`. Default `true`. */
  includeUsage?: boolean;
  /** Retries for 408/409/429/5xx and network failures. Default `2`. */
  maxRetries?: number;
  /** Base delay for exponential backoff. Default `500` ms. */
  retryBaseDelayMs?: number;
  /** Abort when no stream bytes arrive for this long. Default `120000` ms; `0` disables. */
  idleTimeoutMs?: number;
  /** Injectable fetch, mainly for tests. */
  fetch?: typeof fetch;
}

/** Minimal shape of a `chat.completions` streaming chunk. */
export interface OpenAIChunk {
  choices?: Array<{
    index?: number;
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    /** DeepSeek style prompt cache metric. */
    prompt_cache_hit_tokens?: number;
    /** OpenAI style prompt cache metric. */
    prompt_tokens_details?: { cached_tokens?: number } | null;
  } | null;
  error?: { message?: string; type?: string } | null;
}

/**
 * Provider for any OpenAI-compatible `POST /chat/completions` endpoint:
 * OpenAI, DeepSeek, Moonshot, vLLM, Ollama (OpenAI mode), LiteLLM gateways...
 *
 * Formats handled deliberately:
 * - incremental `tool_calls` with ids/names arriving on later deltas;
 * - DeepSeek `reasoning_content` (and the `reasoning` alias) as reasoning deltas;
 * - `stream_options.include_usage` token reporting;
 * - `[DONE]` sentinel and streams that end without an explicit finish reason.
 */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly name = 'openai-compatible';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly headers: Record<string, string>;
  private readonly includeUsage: boolean;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly idleTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatibleOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.headers = options.headers ?? {};
    this.includeUsage = options.includeUsage ?? true;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 120_000;
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** Build a provider from `OPENAI_API_KEY` / `OPENAI_BASE_URL` (falls back to `DEEPSEEK_API_KEY`). */
  static fromEnv(
    env: Record<string, string | undefined> = process.env,
    overrides: Partial<OpenAICompatibleOptions> = {},
  ): OpenAICompatibleProvider {
    const apiKey = env['OPENAI_API_KEY'] ?? env['DEEPSEEK_API_KEY'];
    if (apiKey === undefined || apiKey === '') {
      throw new Error('Missing API key: set OPENAI_API_KEY or DEEPSEEK_API_KEY.');
    }
    const baseUrl = env['OPENAI_BASE_URL'] ?? 'https://api.openai.com/v1';
    return new OpenAICompatibleProvider({ ...overrides, baseUrl, apiKey });
  }

  async *stream(request: ChatRequest): AsyncGenerator<ProviderEvent> {
    const body = this.buildBody(request);
    const response = await this.send(body, request.signal);
    if (response.body === null) throw new ProviderError('The provider returned an empty response body.');

    let sawToolCall = false;
    let sawFinish = false;

    try {
      for await (const payload of readSSE(response.body, {
        ...(request.signal ? { signal: request.signal } : {}),
        idleTimeoutMs: this.idleTimeoutMs,
      })) {
        if (payload === '[DONE]') break;

        const chunk = parseJsonChunk(payload) as OpenAIChunk;
        if (chunk.error) {
          throw new ProviderError(`Provider stream error: ${chunk.error.message ?? 'unknown error'}`, {
            body: payload,
          });
        }

        for (const event of mapChunk(chunk)) {
          if (event.type === 'tool-call-delta') sawToolCall = true;
          if (event.type === 'finish') sawFinish = true;
          yield event;
        }
      }
    } catch (error) {
      if (isAbortError(error) || request.signal?.aborted) throw new AbortedError();
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(`Failed to read the provider stream: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
        retryable: false,
      });
    } finally {
      // If the consumer stopped early, release the connection instead of
      // waiting for the socket to time out.
      await response.body.cancel().catch(() => {});
    }

    // Some servers close the stream after [DONE] without a finish_reason chunk.
    if (!sawFinish) {
      yield { type: 'finish', reason: sawToolCall ? 'tool-calls' : 'stop' };
    }
  }

  private buildBody(request: ChatRequest): JsonObject {
    const body: JsonObject = {
      model: request.model,
      messages: toWireMessages(request.messages),
      stream: true,
    };
    if (this.includeUsage) body['stream_options'] = { include_usage: true };
    if (request.temperature !== undefined) body['temperature'] = request.temperature;
    if (request.maxOutputTokens !== undefined) body['max_tokens'] = request.maxOutputTokens;
    if (request.tools !== undefined && request.tools.length > 0) {
      body['tools'] = toWireTools(request.tools);
    }
    return { ...body, ...(request.extra ?? {}) };
  }

  private async send(body: JsonObject, signal: AbortSignal | undefined): Promise<Response> {
    const url = `${this.baseUrl}/chat/completions`;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      authorization: `Bearer ${this.apiKey}`,
      ...this.headers,
    };

    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new AbortedError();

      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        if (isAbortError(error) || signal?.aborted) throw new AbortedError();
        if (attempt >= this.maxRetries) {
          throw new ProviderError(
            `Request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
            { retryable: true, cause: error },
          );
        }
        await delay(backoffDelay(attempt, this.retryBaseDelayMs), signal);
        continue;
      }

      if (response.ok) return response;

      const status = response.status;
      const bodyText = await readErrorBody(response);
      const retryable = isRetryableStatus(status);
      if (retryable && attempt < this.maxRetries) {
        await delay(retryAfterMs(response) ?? backoffDelay(attempt, this.retryBaseDelayMs), signal);
        continue;
      }
      throw new ProviderError(
        `Provider returned HTTP ${status}${response.statusText ? ` ${response.statusText}` : ''}: ${summarize(bodyText)}`,
        { status, body: bodyText, retryable },
      );
    }
  }
}

/** Map a normalized request onto OpenAI wire messages. */
export function toWireMessages(messages: readonly Message[]): JsonObject[] {
  return messages.map((message): JsonObject => {
    switch (message.role) {
      case 'system':
        return { role: message.role, content: message.content };
      case 'user':
        return { role: 'user', content: message.images?.length
          ? [
              ...(message.content ? [{ type: 'text', text: message.content }] : []),
              ...message.images.map((url) => ({ type: 'image_url', image_url: { url } })),
            ]
          : message.content };
      case 'assistant': {
        const wire: JsonObject = {
          role: 'assistant',
          content: message.toolCalls.length > 0 && message.content === '' ? null : message.content,
        };
        if (message.toolCalls.length > 0) {
          wire['tool_calls'] = message.toolCalls.map(
            (call): JsonObject => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: call.rawArguments },
            }),
          );
        }
        return wire;
      }
      case 'tool':
        return { role: 'tool', tool_call_id: message.toolCallId, content: message.modelContent ?? message.content };
    }
  });
}

/** Map tool specs onto OpenAI `tools`. */
export function toWireTools(specs: ChatRequest['tools']): JsonObject[] {
  return (specs ?? []).map(
    (spec): JsonObject => ({
      type: 'function',
      function: { name: spec.name, description: spec.description, parameters: spec.parameters },
    }),
  );
}

export function mapFinishReason(reason: string): FinishReason | undefined {
  switch (reason) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'tool_calls':
    case 'function_call':
      return 'tool-calls';
    case 'content_filter':
      return 'content-filter';
    default:
      return undefined;
  }
}

/** Convert one OpenAI chunk into zero or more normalized events. */
export function mapChunk(chunk: OpenAIChunk): ProviderEvent[] {
  const events: ProviderEvent[] = [];

  if (chunk.usage) {
    const inputTokens = chunk.usage.prompt_tokens ?? 0;
    const outputTokens = chunk.usage.completion_tokens ?? 0;
    // OpenAI reports `cached_tokens`, DeepSeek reports a top-level hit counter;
    // both mean "prompt tokens served from cache, billed cheaper".
    const cacheReadTokens =
      chunk.usage.prompt_tokens_details?.cached_tokens ?? chunk.usage.prompt_cache_hit_tokens;
    const usage: Usage = {
      inputTokens,
      outputTokens,
      totalTokens: chunk.usage.total_tokens ?? inputTokens + outputTokens,
      ...(typeof cacheReadTokens === 'number' && cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    };
    events.push({ type: 'usage', usage });
  }

  for (const choice of chunk.choices ?? []) {
    const delta = choice.delta ?? {};

    if (typeof delta.content === 'string' && delta.content !== '') {
      events.push({ type: 'text-delta', text: delta.content });
    }

    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoning === 'string' && reasoning !== '') {
      events.push({ type: 'reasoning-delta', text: reasoning });
    }

    for (const [fallbackIndex, call] of (delta.tool_calls ?? []).entries()) {
      events.push({
        type: 'tool-call-delta',
        index: call.index ?? fallbackIndex,
        ...(call.id !== undefined && call.id !== '' ? { id: call.id } : {}),
        ...(call.function?.name !== undefined && call.function.name !== '' ? { name: call.function.name } : {}),
        ...(call.function?.arguments !== undefined ? { argumentsDelta: call.function.arguments } : {}),
      });
    }

    if (typeof choice.finish_reason === 'string' && choice.finish_reason !== '') {
      const reason = mapFinishReason(choice.finish_reason);
      if (reason !== undefined) events.push({ type: 'finish', reason });
    }
  }

  return events;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

function backoffDelay(attempt: number, baseMs: number): number {
  return Math.min(baseMs * 2 ** attempt, 30_000);
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 4_000);
  } catch {
    return '';
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

function summarize(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length <= 300 ? compact : `${compact.slice(0, 300)}…`;
}

function delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AbortedError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
