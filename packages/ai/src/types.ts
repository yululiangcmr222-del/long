/**
 * Core data model of the harness.
 *
 * Everything that crosses a layer boundary (loop <-> provider, loop <-> tools)
 * is expressed with these types, so a provider or tool never has to know about
 * another provider's wire format.
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export type Role = 'system' | 'user' | 'assistant' | 'tool';

/**
 * A tool invocation emitted by the model.
 *
 * `arguments` is the parsed object that tools receive; `rawArguments` keeps the
 * exact string the model produced so a caller can log, replay or inspect it.
 * `argumentError` is set when the raw string was not valid JSON — the loop turns
 * that into an error tool result instead of crashing the run.
 */
export interface ToolCall {
  id: string;
  name: string;
  arguments: JsonObject;
  rawArguments: string;
  argumentError?: string;
  argumentDiagnostic?: { errorKey: string; errorOptions?: Record<string, unknown> };
}

export interface SystemMessage {
  role: 'system';
  content: string;
}

export interface UserMessage {
  role: 'user';
  content: string;
  /** Harness control message: retained for context, not a user-authored UI message. */
  internal?: boolean;
  /** User-authored text before application-supplied attachment references. */
  displayContent?: string;
  attachmentNames?: string[];
  /** Uploaded files owned by this session; never host filesystem paths. */
  attachments?: { id: string; name: string; size: number }[];
  steering?: {id:string;applied:boolean};
  /** Image URLs or base64 data URLs for vision-capable models. */
  images?: string[];
}

export interface AssistantMessage {
  role: 'assistant';
  content: string;
  /** Streamed reasoning text, when the provider exposes it (e.g. deepseek-reasoner). */
  reasoning?: string;
  /** Route/model that emitted replayable reasoning_content; absent on legacy history. */
  reasoningSource?: string;
  /** Canonical portion when display reasoning also contains non-replayable deltas. */
  replayReasoning?: string;
  reasoningField?: 'reasoning' | 'reasoning_text';
  reasoningDetails?: JsonObject[];
  toolCalls: ToolCall[];
}

export interface ToolMessage {
  role: 'tool';
  /** Id of the `ToolCall` this message answers. */
  toolCallId: string;
  toolName: string;
  content: string;
  displayContent?: string;
  outputPreview?: { head: string; tail: string; omitted: number };
  failure?: { key: string; options: Record<string, unknown> } | { reason: string };
  /** App-generated display diagnostic; never inferred from tool output. */
  diagnostic?: { kind: 'timeout' | 'cancelTimeout' | 'cancelled-after-start'; milliseconds: number };
  /** Compact tool view for model requests; content retains the original UI result. */
  modelContent?: string;
  outcomeUnknown?: boolean;
  isError: boolean;
}

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolMessage;

/** Token accounting, normalized across providers that report different subsets. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /**
   * Prompt tokens served from the provider's prompt cache, when the provider
   * reports it (OpenAI `prompt_tokens_details.cached_tokens`, DeepSeek
   * `prompt_cache_hit_tokens`). This is a **subset** of `inputTokens` — it is an
   * attribute of the input, not extra tokens. Absent when the backend has no
   * cache metric.
   */
  cacheReadTokens?: number;
}

export function emptyUsage(): Usage {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
}

export function addUsage(a: Usage, b: Usage): Usage {
  const merged: Usage = {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
  // Keep `cacheReadTokens` absent unless some turn reported it, so callers that
  // never see a cache metric keep exactly the three-field shape.
  if (a.cacheReadTokens !== undefined || b.cacheReadTokens !== undefined) {
    merged.cacheReadTokens = (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0);
  }
  return merged;
}

/** JSON Schema (subset) description of a tool's arguments, sent to the model. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonObject;
}

/**
 * Why a model turn or a whole run ended.
 *
 * - `stop`         the model finished on its own
 * - `tool-calls`   the model asked for tools (the loop continues)
 * - `length`       the output token limit was hit
 * - `content-filter` the provider blocked the output
 * - `max-steps`    the run hit `maxSteps` while still calling tools
 * - `aborted`      the caller aborted the run
 * - `error`        the provider or the loop failed
 */
export type FinishReason =
  | 'stop'
  | 'length'
  | 'tool-calls'
  | 'content-filter'
  | 'max-steps'
  | 'aborted'
  | 'error';

/** Human readable text for a message, used for logs and replies. */
export function messageText(message: Message): string {
  return message.content;
}
