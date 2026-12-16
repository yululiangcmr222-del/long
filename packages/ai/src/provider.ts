import type { FinishReason, JsonObject, Message, ToolSpec, Usage } from './types.ts';

/**
 * Everything a provider needs for one model turn.
 *
 * The loop owns history and tool execution; a provider only translates this
 * request into its wire format and translates the response back into
 * `ProviderEvent`s.
 */
export interface ChatRequest {
  model: string;
  /** Full conversation, system message first if present. */
  messages: readonly Message[];
  tools?: readonly ToolSpec[];
  temperature?: number;
  maxOutputTokens?: number;
  /** Aborts the underlying HTTP request when fired. */
  signal?: AbortSignal;
  /** The caller owns the retry budget for this request. */
  disableRetries?: boolean;
  /** Tool-free report at the step limit; allow a window-aware output cap. */
  finalReport?: boolean;
  /** Provider specific fields merged into the request body (e.g. `top_p`). */
  extra?: JsonObject;
}

/**
 * Normalized streaming events. Deltas are incremental; the loop accumulates
 * them into a complete assistant message.
 */
export type ProviderEvent =
  | { type: 'context-status'; status: 'start' | 'complete'; phase?: 'history' | 'prefix'; retry?: number; delayMs?: number }
  | { type: 'text-delta'; text: string }
  | { type: 'reasoning-delta'; text: string; reasoningSource?: string; reasoningField?: 'reasoning' | 'reasoning_text' }
  | { type: 'reasoning-details'; details: JsonObject[]; reasoningSource: string }
  | {
      type: 'tool-call-delta';
      /** Position of the call in this turn; deltas with the same index belong together. */
      index: number;
      id?: string;
      name?: string;
      /** Fragment of the JSON arguments string. */
      argumentsDelta?: string;
    }
  | { type: 'usage'; usage: Usage }
  | { type: 'finish'; reason: FinishReason; message?: string };

/**
 * A model backend.
 *
 * Implementations must be stateless with respect to conversations: the loop
 * sends the full history on every turn. `stream` must honor `request.signal`
 * and yield a terminal `finish` event when the turn ends.
 */
export interface LLMProvider {
  reasoningReplaySource?(model: string): string | undefined;
  readonly name: string;
  stream(request: ChatRequest): AsyncIterable<ProviderEvent>;
}

/** Convenience: consume a provider directly, without the agent loop. */
export async function collectProviderEvents(
  provider: LLMProvider,
  request: ChatRequest,
): Promise<ProviderEvent[]> {
  const events: ProviderEvent[] = [];
  for await (const event of provider.stream(request)) events.push(event);
  return events;
}
