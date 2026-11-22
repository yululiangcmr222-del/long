import type { ProviderEvent } from './provider.ts';
import type { FinishReason, JsonObject, ToolCall, Usage } from './types.ts';

/** A complete model turn, assembled from streamed deltas. */
export interface AssembledTurn {
  text: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  finishReason: FinishReason;
  finishMessage?: string;
}

interface PartialCall {
  id?: string;
  name?: string;
  arguments: string;
}

/**
 * Accumulates `ProviderEvent` deltas into one assistant turn.
 *
 * Kept separate from the agent loop so provider quirks (call ids arriving on a
 * later delta, arguments split mid-token, missing finish reason) are handled in
 * one place and are unit-testable.
 */
export class TurnAssembler {
  private text = '';
  private reasoning = '';
  private readonly partialCalls = new Map<number, PartialCall>();
  private usage: Usage | undefined;
  private finishEvent: { reason: FinishReason; message?: string } | undefined;

  push(event: ProviderEvent): void {
    switch (event.type) {
      case 'text-delta':
        this.text += event.text;
        return;
      case 'reasoning-delta':
        this.reasoning += event.text;
        return;
      case 'tool-call-delta': {
        const partial = this.partialCalls.get(event.index) ?? { arguments: '' };
        if (event.id !== undefined) partial.id = event.id;
        if (event.name !== undefined) partial.name = event.name;
        if (event.argumentsDelta !== undefined) partial.arguments += event.argumentsDelta;
        this.partialCalls.set(event.index, partial);
        return;
      }
      case 'usage':
        this.usage = event.usage;
        return;
      case 'finish':
        this.finishEvent = { reason: event.reason, message: event.message };
        return;
    }
  }

  /**
   * Finalize the turn.
   *
   * A provider that reports `stop` while emitting tool calls is normalized to
   * `tool-calls`: the presence of calls is what drives the loop.
   */
  finish(): AssembledTurn {
    const toolCalls = this.buildToolCalls();
    let finishReason: FinishReason = this.finishEvent?.reason ?? (toolCalls.length > 0 ? 'tool-calls' : 'stop');
    if (toolCalls.length > 0 && finishReason === 'stop') finishReason = 'tool-calls';
    // Some gateways report tool_calls even for a plain text turn; without calls
    // there is nothing for the loop to execute, so the run is simply finished.
    if (toolCalls.length === 0 && finishReason === 'tool-calls') finishReason = 'stop';

    return {
      text: this.text,
      reasoning: this.reasoning,
      toolCalls,
      ...(this.usage ? { usage: this.usage } : {}),
      finishReason,
      ...(this.finishEvent?.message !== undefined ? { finishMessage: this.finishEvent.message } : {}),
    };
  }

  private buildToolCalls(): ToolCall[] {
    const entries = [...this.partialCalls.entries()].sort(([a], [b]) => a - b);
    return entries.map(([index, partial]) => {
      const rawArguments = partial.arguments.trim() === '' ? '{}' : partial.arguments;
      const call: ToolCall = {
        id: partial.id ?? `call_${index}`,
        name: partial.name ?? '',
        arguments: {},
        rawArguments,
      };
      if (partial.name === undefined || partial.name === '') {
        call.argumentError = 'The model did not provide a tool name.';
        return call;
      }
      try {
        const parsed: unknown = JSON.parse(rawArguments);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          call.argumentError = `Tool arguments must be a JSON object, received ${describeJson(parsed)}.`;
          return call;
        }
        call.arguments = parsed as JsonObject;
      } catch (error) {
        call.argumentError = `Tool arguments are not valid JSON (${error instanceof Error ? error.message : String(error)}): ${truncate(rawArguments, 400)}`;
      }
      return call;
    });
  }
}

function describeJson(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
