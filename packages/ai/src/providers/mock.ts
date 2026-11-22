import type { ChatRequest, LLMProvider, ProviderEvent } from '../provider.ts';
import type { FinishReason, JsonObject } from '../types.ts';

/** One scripted model turn: either fixed events or a function of the request. */
export type ScriptedTurn =
  | readonly ProviderEvent[]
  | ((request: ChatRequest) => readonly ProviderEvent[] | Promise<readonly ProviderEvent[]>);

export interface MockProviderOptions {
  /**
   * What to do when the script runs out of turns.
   * - `throw` (default) fails the test loudly
   * - `repeat-last` replays the final turn
   * - `text` replies with `fallbackText`
   */
  whenExhausted?: 'throw' | 'repeat-last' | 'text';
  fallbackText?: string;
}

/**
 * Deterministic provider for tests and offline demos.
 *
 * Records every request so tests can assert on the wire-level conversation the
 * loop produced (message order, tool results, system prompt, tool specs).
 */
export class MockProvider implements LLMProvider {
  readonly name = 'mock';
  readonly requests: ChatRequest[] = [];
  private readonly turns: ScriptedTurn[];
  private readonly whenExhausted: 'throw' | 'repeat-last' | 'text';
  private readonly fallbackText: string;
  private cursor = 0;

  constructor(turns: ScriptedTurn[], options: MockProviderOptions = {}) {
    this.turns = [...turns];
    this.whenExhausted = options.whenExhausted ?? 'throw';
    this.fallbackText = options.fallbackText ?? 'Done.';
  }

  async *stream(request: ChatRequest): AsyncGenerator<ProviderEvent> {
    this.requests.push(request);

    const turn = this.nextTurn();
    const events = typeof turn === 'function' ? await turn(request) : turn;
    for (const event of events) yield event;
  }

  /** Number of requests received so far. */
  get callCount(): number {
    return this.requests.length;
  }

  private nextTurn(): ScriptedTurn {
    const turn = this.turns[this.cursor];
    if (turn !== undefined) {
      this.cursor += 1;
      return turn;
    }
    if (this.whenExhausted === 'repeat-last') {
      const last = this.turns[this.turns.length - 1];
      if (last !== undefined) return last;
    }
    if (this.whenExhausted === 'text') return textTurn(this.fallbackText);
    throw new Error(`MockProvider ran out of scripted turns after ${this.turns.length} turn(s).`);
  }
}

export interface ScriptedUsage {
  inputTokens?: number;
  outputTokens?: number;
  /**
   * Prompt tokens served from cache — a subset of `inputTokens`, as OpenAI and
   * DeepSeek report it. Used to exercise cache-aware UI.
   */
  cacheReadTokens?: number;
}

export interface TextTurnOptions {
  finishReason?: FinishReason;
  reasoning?: string;
  usage?: ScriptedUsage;
}

/** Build a `Usage` event payload, keeping `cacheReadTokens` only when reported. */
function usageEvent(usage: ScriptedUsage): ProviderEvent {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  return {
    type: 'usage',
    usage: {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      ...(usage.cacheReadTokens !== undefined && usage.cacheReadTokens > 0
        ? { cacheReadTokens: usage.cacheReadTokens }
        : {}),
    },
  };
}

/** A plain text reply, with optional reasoning and usage. */
export function textTurn(text: string, options: TextTurnOptions = {}): ProviderEvent[] {
  const events: ProviderEvent[] = [];
  if (options.reasoning !== undefined) events.push({ type: 'reasoning-delta', text: options.reasoning });
  if (text !== '') events.push({ type: 'text-delta', text });
  if (options.usage) events.push(usageEvent(options.usage));
  events.push({ type: 'finish', reason: options.finishReason ?? 'stop' });
  return events;
}

export interface ScriptedToolCall {
  id?: string;
  name: string;
  arguments?: JsonObject | string;
}

export interface ToolCallTurnOptions {
  /** Split the arguments JSON into several fragments, as real streams do. Default `true`. */
  chunkArguments?: boolean;
  /** Emit a `stop` finish reason instead of `tool-calls`, to test normalization. */
  finishReason?: FinishReason;
  usage?: ScriptedUsage;
}

/** A turn where the model asks for one or more tools. */
export function toolCallTurn(calls: readonly ScriptedToolCall[], options: ToolCallTurnOptions = {}): ProviderEvent[] {
  const events: ProviderEvent[] = [];
  calls.forEach((call, index) => {
    const id = call.id ?? `call_${index}`;
    const args = typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {});

    events.push({ type: 'tool-call-delta', index, id, name: call.name });
    if (options.chunkArguments ?? true) {
      const middle = Math.max(1, Math.floor(args.length / 2));
      events.push({ type: 'tool-call-delta', index, argumentsDelta: args.slice(0, middle) });
      events.push({ type: 'tool-call-delta', index, argumentsDelta: args.slice(middle) });
    } else {
      events.push({ type: 'tool-call-delta', index, argumentsDelta: args });
    }
  });

  if (options.usage) events.push(usageEvent(options.usage));
  events.push({ type: 'finish', reason: options.finishReason ?? 'tool-calls' });
  return events;
}

/** A turn that ends without any content, e.g. hitting the output limit immediately. */
export function finishOnlyTurn(reason: FinishReason = 'length'): ProviderEvent[] {
  return [{ type: 'finish', reason }];
}
