import { tryTranslate } from './translation.ts';
import { HarnessError, errorMessage, isAbortError } from '@long/ai';
import type { LLMProvider } from '@long/ai';
import type { ToolDefinition, ToolResult } from './tools.ts';
import { ToolRegistry, isToolRegistry } from './tools.ts';
import { TurnAssembler } from '@long/ai';
import type { AssistantMessage, FinishReason, JsonObject, Message, ToolCall, Usage } from '@long/ai';
import { addUsage, emptyUsage } from '@long/ai';

export interface AgentOptions {
  provider: LLMProvider;
  /** Model id forwarded to the provider, e.g. `deepseek-chat`. */
  model: string;
  /** Optional system prompt, prepended to every request. */
  system?: string;
  /** Tools the model may call. */
  tools?: readonly ToolDefinition<any>[] | ToolRegistry;
  /** Maximum model turns per run. Omit or set to `0` for unlimited turns. */
  maxSteps?: number;
  /** Reserve the last turn for a bounded, tool-free progress report. */
  summarizeAtLimit?: boolean;
  temperature?: number;
  maxOutputTokens?: number;
  /** Per-tool timeout; the tool sees an aborted `signal`. Default `60000` ms. */
  toolTimeoutMs?: number;
  /** Run tool calls concurrently. Default `true`. */
  parallelToolCalls?: boolean | 'read-only';
  translate?: (key: string, options?: Record<string, unknown>) => string;
  /** Provider specific request fields, e.g. `{ top_p: 0.9 }`. */
  extra?: JsonObject;
}

/**
 * Events emitted by `Agent.run`.
 *
 * `step` is 1-based. A run always ends with exactly one `done` event, unless
 * the consumer stops iterating early.
 */
export type AgentEvent =
  | { type: 'context-status'; status: 'start' | 'complete'; retry?: number; delayMs?: number }
  | { type: 'steer'; content: string; applied: boolean; instructionId?:string }
  | { type: 'step-start'; step: number }
  | { type: 'text-delta'; step: number; text: string }
  | { type: 'reasoning-delta'; step: number; text: string }
  | { type: 'tool-call-delta'; step: number; index: number; id?: string; name?: string; argumentsDelta?: string }
  | { type: 'tool-call'; step: number; call: ToolCall }
  | { type: 'tool-result'; step: number; result: ToolResult }
  | {
      type: 'step-finish';
      step: number;
      message: AssistantMessage;
      usage: Usage;
      finishReason: FinishReason;
    }
  | { type: 'error'; step: number; error: unknown }
  | { type: 'done'; result: RunResult };

/** Outcome of one `Agent.run` call. */
export interface RunResult {
  /** Text of the last assistant turn that produced text. */
  text: string;
  /** Full conversation after the run, including tool messages. */
  messages: Message[];
  /** Number of model turns executed. */
  steps: number;
  /** Token usage summed over the run. */
  usage: Usage;
  finishReason: FinishReason;
  aborted: boolean;
  /** Set when `finishReason` is `error`. */
  error?: unknown;
}

export interface RunOptions {
  /** Abort the model request, the pending tools, and the loop. */
  signal?: AbortSignal;
}

/**
 * The harness core: an agentic tool-calling loop over a pluggable provider.
 *
 * One run appends the user message, then repeats: stream a model turn, append
 * the assistant message, execute any requested tools, append the tool results.
 * The loop stops on a text-only turn, an abort, an error, or `maxSteps`.
 *
 * The agent keeps conversation history between runs. Call `reset()` to start a
 * fresh conversation, or `push()` to seed messages (system prompt, few-shot
 * examples, a restored session).
 */
export class RunDiagnostic extends HarnessError {
  readonly localeKey: string;
  readonly localeOptions: Record<string, string>;
  constructor(message: string, key: string, options: Record<string, string> = {}) {
    super(message);
    this.localeKey = key;
    this.localeOptions = options;
  }
}

export class Agent {
  private readonly provider: LLMProvider;
  private readonly model: string;
  private readonly registry: ToolRegistry;
  private readonly maxSteps: number;
  private readonly summarizeAtLimit: boolean;
  private readonly temperature: number | undefined;
  private readonly maxOutputTokens: number | undefined;
  private readonly toolTimeoutMs: number;
  private readonly parallelToolCalls: boolean | 'read-only';
  private readonly extra: JsonObject | undefined;
  private readonly conversation: Message[] = [];
  private readonly translate: AgentOptions['translate'];
  private running = false;
  private unsafeOutcome = false;

  /** A timeout is not proof that external side effects have stopped. */
  get outcomeUnknown(): boolean { return this.unsafeOutcome; }

  constructor(options: AgentOptions) {
    this.translate = options.translate;
    this.provider = options.provider;
    this.model = options.model;
    this.registry = isToolRegistry(options.tools)
      ? options.tools
      : new ToolRegistry((options.tools ?? []) as readonly ToolDefinition<any>[]);
    const maxSteps = options.maxSteps ?? 0;
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) {
      throw new RangeError('maxSteps must be a non-negative safe integer.');
    }
    this.maxSteps = maxSteps === 0 ? Infinity : maxSteps;
    this.summarizeAtLimit = options.summarizeAtLimit ?? false;
    this.temperature = options.temperature;
    this.maxOutputTokens = options.maxOutputTokens;
    this.toolTimeoutMs = options.toolTimeoutMs ?? 60_000;
    this.parallelToolCalls = options.parallelToolCalls ?? true;
    this.extra = options.extra;
    if (options.system !== undefined && options.system !== '') {
      this.conversation.push({ role: 'system', content: options.system });
    }
  }

  /** Read-only view of the conversation. */
  get history(): readonly Message[] {
    return this.conversation;
  }

  /** The tool registry used by this agent. */
  get tools(): ToolRegistry {
    return this.registry;
  }

  private readonly steering: {id?:string;content:string}[] = [];
  private acceptingSteering = false;

  /** Queue a user correction; never mutate an in-flight request or tool batch. */
  steer(content: string, id?:string): boolean {
    if (!this.acceptingSteering || this.steering.length >= 8 || !content.trim() || content.length > 8000) return false;
    if(id && this.steering.some(item=>item.id===id))return false;
    this.steering.push({content:content.trim(),...(id && {id})});
    return true;
  }

  pendingSteering(){return this.steering.map(item=>({...item}));}

  withdrawSteer(id:string):string|undefined {
    const index=this.steering.findIndex(item=>item.id===id);
    if(index<0)return;
    return this.steering.splice(index,1)[0]!.content;
  }

  private *drainSteering(applied: boolean): Generator<AgentEvent> {
    for (const {content,id} of this.steering.splice(0)) {
      this.conversation.push({ role: 'user', content, ...(id && {steering:{id,applied}}) });
      yield { type: 'steer', content, applied, ...(id && {instructionId:id}) };
    }
  }

  /** Drop the entire conversation (including the system prompt). */
  reset(): void {
    if (this.running) throw new HarnessError('Cannot reset a running Agent.');
    this.conversation.length = 0;
  }

  /** Seed the conversation with messages, e.g. to restore or branch a session. */
  push(...messages: readonly Message[]): void {
    if (this.running) throw new HarnessError('Cannot modify a running Agent.');
    this.conversation.push(...messages);
  }

  /**
   * Run one agentic turn loop, streaming events.
   *
   * The final `done` event carries the `RunResult`; use `runToCompletion` when
   * only the result matters.
   */
  async *run(
    input: string | Message | readonly Message[],
    options: RunOptions = {},
  ): AsyncGenerator<AgentEvent, void, void> {
    if (this.running) throw new HarnessError('Agent is already running.');
    if (this.unsafeOutcome) throw new HarnessError('Previous tool outcome is unknown; automatic continuation is blocked.');
    this.running = true;
    this.acceptingSteering = true;
    const start = this.conversation.length;
    try {
      yield* this.runLoop(input, options);
    } finally {
      // A consumer can close at any yield. Repair only calls from this run;
      // never rewrite imported history or invent a successful tool result.
      const pending = new Map<string, ToolCall>();
      for (const message of this.conversation.slice(start)) {
        if (message.role === 'assistant') {
          for (const call of message.toolCalls ?? []) pending.set(call.id, call);
        } else if (message.role === 'tool') pending.delete(message.toolCallId);
      }
      for (const result of this.skipToolCalls([...pending.values()], 'Run ended before a tool result was committed; execution outcome is unknown.')) {
        this.conversation.push(toolMessage(result));
      }
      this.acceptingSteering = false;
      for (const {content,id} of this.steering.splice(0)) this.conversation.push({ role: 'user', content, ...(id && {steering:{id,applied:false}}) });
      this.running = false;
    }
  }

  private async *runLoop(
    input: string | Message | readonly Message[],
    options: RunOptions,
  ): AsyncGenerator<AgentEvent, void, void> {
    const signal = options.signal;
    const incoming: Message[] = typeof input === 'string'
      ? [{ role: 'user', content: input }]
      : Array.isArray(input)
        ? [...input]
        : [input as Message];
    this.conversation.push(...incoming);

    let steps = 0;
    let totalUsage = emptyUsage();
    let lastText = '';
    let finishReason: FinishReason = 'stop';
    let aborted = false;
    let error: unknown;

    while (steps < this.maxSteps) {
      if (signal?.aborted) {
        aborted = true;
        finishReason = 'aborted';
        break;
      }

      yield* this.drainSteering(true);
      steps += 1;
      const step = steps;
      yield { type: 'step-start', step };

      const summarizing = this.summarizeAtLimit && step === this.maxSteps;
      const budgetNotice = '[系统执行预算通知，非用户发言] 执行预算已用尽，禁止调用工具。直接给出简短阶段报告（约 300–500 字）：结论、关键证据、未确认问题及下一步。不要重新逐条推演全部历史，不要复述本通知，不要编造根因或把未完成任务说成已完成。';
      // Keep legacy message positions stable for saved compaction offsets, but remove the expired ban.
      const requestMessages = this.conversation.map(message =>
        message.role === 'user' && message.internal === true && message.content === budgetNotice
          ? { ...message, content: '[历史执行预算通知已失效，仅保留位置。]' } : message);
      if (summarizing) requestMessages.push({ role: 'user', internal: true, content: budgetNotice });
      const summaryExtra = { ...this.extra };
      const summaryTokenKey = summaryExtra['max_completion_tokens'] !== undefined ? 'max_completion_tokens' : 'max_tokens';
      delete summaryExtra['max_tokens'];
      delete summaryExtra['max_completion_tokens'];
      const configured = this.extra?.[summaryTokenKey];
      summaryExtra[summaryTokenKey] = Math.min(8192, this.maxOutputTokens ?? 8192,
        typeof configured === 'number' && configured > 0 ? configured : 8192);
      const requestSignal = summarizing
        ? AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(60_000)])
        : signal;
      const assembler = new TurnAssembler();
      let turnError: unknown;
      try {
        for await (const event of this.provider.stream({
          model: this.model,
          messages: requestMessages,
          ...(!summarizing && this.registry.size > 0 ? { tools: this.registry.specs() } : {}),
          ...(this.temperature !== undefined ? { temperature: this.temperature } : {}),
          ...(summarizing
            ? { extra: summaryExtra, finalReport: true }
            : { ...(this.maxOutputTokens !== undefined ? { maxOutputTokens: this.maxOutputTokens } : {}), ...(this.extra ? { extra: this.extra } : {}) }),
          ...(requestSignal ? { signal: requestSignal } : {}),
        })) {
          assembler.push(event);
          if (event.type === 'context-status') yield event;
          if (event.type === 'tool-call-delta') yield { ...event, step };
          if (event.type === 'text-delta') yield { type: 'text-delta', step, text: event.text };
          else if (event.type === 'reasoning-delta') yield { type: 'reasoning-delta', step, text: event.text };
        }
      } catch (caught) {
        turnError = caught;
      }

      if (turnError !== undefined) {
        if (summarizing && !signal?.aborted) {
          finishReason = 'error';
          error = new RunDiagnostic(`阶段总结失败：${errorMessage(turnError)}`, 'feedback.summaryFailed', { reason: errorMessage(turnError) });
          yield { type: 'error', step, error };
        } else if (isAbortError(turnError) || signal?.aborted) {
          aborted = true;
          finishReason = 'aborted';
        } else {
          finishReason = 'error';
          error = turnError;
          yield { type: 'error', step, error: turnError };
        }
        break;
      }

      const turn = assembler.finish();
      if (turn.usage !== undefined) totalUsage = addUsage(totalUsage, turn.usage);

      const message: AssistantMessage = {
        role: 'assistant',
        content: turn.text,
        toolCalls: turn.toolCalls,
        ...(turn.reasoning !== '' ? { reasoning: turn.reasoning } : {}),
        ...(turn.reasoningSource ? { reasoningSource: turn.reasoningSource } : {}),
        ...(turn.reasoningField ? { reasoningField: turn.reasoningField } : {}),
        ...(turn.reasoningDetails ? { reasoningDetails: turn.reasoningDetails } : {}),
        ...(turn.replayReasoning !== undefined ? { replayReasoning: turn.replayReasoning } : {}),
      };
      this.conversation.push(message);
      if (turn.text !== '') lastText = turn.text;

      const stepFinish = (reason: FinishReason): AgentEvent => ({
        type: 'step-finish',
        step,
        message,
        usage: turn.usage ?? emptyUsage(),
        finishReason: reason,
      });

      // Cancellation may arrive while the turn is streaming. Keep the partial
      // assistant message, but do not start any tool work.
      if (signal?.aborted) {
        aborted = true;
        finishReason = 'aborted';
        const skipped = this.skipToolCalls(turn.toolCalls, 'Not executed: the run was aborted.');
        this.conversation.push(...skipped.map(toolMessage));
        for (const result of skipped) {
          yield { type: 'tool-result', step, result };
        }
        yield stepFinish('aborted');
        break;
      }

      if (turn.toolCalls.length === 0) {
        finishReason = summarizing && turn.finishReason === 'stop' ? 'max-steps' : turn.finishReason;
        if (finishReason === 'error') {
          error = new HarnessError(turn.finishMessage ?? 'The provider reported an error.');
        }
        yield stepFinish(finishReason);
        if (finishReason === 'stop' && this.steering.length && step < this.maxSteps) continue;
        break;
      }

      if (turn.finishReason !== 'tool-calls' && turn.finishReason !== 'stop') {
        finishReason = turn.finishReason;
        if (finishReason === 'error') error = new HarnessError(turn.finishMessage ?? 'The provider reported an error.');
        const skipped = this.skipToolCalls(turn.toolCalls, `Not executed: the model turn ended with ${finishReason}.`);
        this.conversation.push(...skipped.map(toolMessage));
        for (const result of skipped) yield { type: 'tool-result', step, result };
        yield stepFinish(finishReason);
        break;
      }

      // The last allowed step still costs a model turn; running its tools would
      // burn work the model can never react to. Answer the calls instead, so the
      // history stays valid and the caller can raise maxSteps and continue.
      if (step >= this.maxSteps) {
        finishReason = 'max-steps';
        const skipped = this.skipToolCalls(
          turn.toolCalls,
          `Not executed: the run reached its ${this.maxSteps}-step limit.`,
        );
        this.conversation.push(...skipped.map(toolMessage));
        for (const result of skipped) {
          yield { type: 'tool-result', step, result };
        }
        yield stepFinish('max-steps');
        break;
      }

      for (const call of turn.toolCalls) yield { type: 'tool-call', step, call };

      // Snapshot before tool results so tools see the conversation that asked
      // for them, including the assistant message with the tool calls.
      const history = [...this.conversation];
      const results = await this.executeToolCalls(turn.toolCalls, history, signal);
      // Commit the entire settled batch before exposing any result event.
      this.conversation.push(...results.map(toolMessage));
      for (const result of results) {
        yield { type: 'tool-result', step, result };
      }

      if (this.unsafeOutcome) {
        finishReason = 'error';
        const uncertain = results.find((result) => result.outcomeUnknown);
        const detail = uncertain ? `工具「${uncertain.call.name}」超时或中断` : '工具超时或中断';
        error = new RunDiagnostic(`${detail}，请核查后继续。`, uncertain ? 'feedback.toolInterrupted' : 'feedback.unknownToolInterrupted', uncertain ? { tool: uncertain.call.name } : {});
        yield { type: 'error', step, error };
        yield stepFinish('error');
        break;
      }
      if (signal?.aborted) {
        aborted = true;
        finishReason = 'aborted';
        yield stepFinish('aborted');
        break;
      }
      finishReason = 'tool-calls';
      yield stepFinish('tool-calls');
    }

    this.acceptingSteering = false;
    yield* this.drainSteering(false);
    yield {
      type: 'done',
      result: {
        text: lastText,
        messages: [...this.conversation],
        steps,
        usage: totalUsage,
        finishReason,
        aborted,
        ...(error !== undefined ? { error } : {}),
      },
    };
  }

  /** Convenience: consume `run` and return the final result. */
  async runToCompletion(
    input: string | Message | readonly Message[],
    options: RunOptions = {},
  ): Promise<RunResult> {
    let result: RunResult | undefined;
    for await (const event of this.run(input, options)) {
      if (event.type === 'done') result = event.result;
    }
    if (result === undefined) throw new HarnessError('The agent run ended without a result.');
    return result;
  }

  /**
   * Tool results for calls that will never run.
   *
   * Every tool call must be answered in the conversation, otherwise a later run
   * on the same agent would send an invalid history to an OpenAI style API.
   */
  private skipToolCalls(calls: readonly ToolCall[], reason: string): ToolResult[] {
    return calls.map((call) => ({ call, content: reason, isError: true, durationMs: 0 }));
  }

  private async executeToolCalls(
    calls: readonly ToolCall[],
    history: readonly Message[],
    signal: AbortSignal | undefined,
  ): Promise<ToolResult[]> {
    const executeOne = (call: ToolCall): Promise<ToolResult> => this.executeOneTool(call, history, signal);

    if (!this.parallelToolCalls) {
      const results: ToolResult[] = [];
      for (const call of calls) results.push(await executeOne(call));
      return results;
    }
    if (this.parallelToolCalls === 'read-only') {
      const readOnly = new Set(['read', 'list', 'stat', 'search']);
      const results: ToolResult[] = [];
      let pending: ToolCall[] = [];
      const flush = async () => {
        // Bound concurrent reads to avoid a large burst of file operations.
        for (let i = 0; i < pending.length; i += 4) {
          results.push(...await Promise.all(pending.slice(i, i + 4).map(executeOne)));
        }
        pending = [];
      };
      for (const call of calls) {
        if (readOnly.has(call.name)) pending.push(call);
        else {
          await flush();
          results.push(await executeOne(call));
        }
      }
      await flush();
      return results;
    }
    return Promise.all(calls.map(executeOne));
  }

  /**
   * Execute one tool call with a hard timeout.
   *
   * The timeout both aborts the context signal (so a cooperative tool stops
   * early) and wins the race, so a tool that ignores its signal still cannot
   * hang the run.
   */
  private async executeOneTool(
    call: ToolCall,
    history: readonly Message[],
    signal: AbortSignal | undefined,
  ): Promise<ToolResult> {
    if (this.unsafeOutcome) {
      return { call, content: 'Not executed: a previous tool outcome is unknown.', isError: true, durationMs: 0 };
    }
    const startedAt = Date.now();
    const controller = new AbortController();
    let cancelTimer: NodeJS.Timeout | undefined;
    let resolveCancellation!: (result: ToolResult) => void;
    const cancellation = new Promise<ToolResult>(resolve => { resolveCancellation = resolve; });
    const forwardAbort = () => {
      controller.abort(signal?.reason);
      // Allow process tools to finish their 5s cleanup before abandoning an uncooperative tool.
      cancelTimer ??= setTimeout(() => {
        this.unsafeOutcome = true;
        resolveCancellation({ call, content: tryTranslate(this.translate, 'feedback.toolCancelDetail', { tool: call.name, milliseconds: 10000 }) ?? `Tool "${call.name}" did not settle within 10000ms of cancellation. Execution outcome is unknown; side effects may still be running.`,
          diagnostic: { kind: 'cancelTimeout', milliseconds: 10000 }, isError: true, outcomeUnknown: true, durationMs: Date.now() - startedAt });
      }, 10000);
    };
    if (signal !== undefined) {
      if (signal.aborted) forwardAbort();
      else signal.addEventListener('abort', forwardAbort, { once: true });
    }

    const timeoutMs = this.toolTimeoutMs;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<ToolResult>((resolve) => {
      if (timeoutMs <= 0) return;
      timer = setTimeout(() => {
        this.unsafeOutcome = true;
        const message = `Tool "${call.name}" timed out after ${timeoutMs}ms. Execution outcome is unknown; side effects may still be running.`;
        controller.abort(new Error(message));
        resolve({ call, content: tryTranslate(this.translate, 'feedback.toolTimeoutDetail', { tool: call.name, milliseconds: timeoutMs }) ?? message, diagnostic: { kind: 'timeout', milliseconds: timeoutMs }, isError: true, outcomeUnknown: true, durationMs: timeoutMs });
      }, timeoutMs);
    });

    try {
      const execution = this.registry
        .execute(call, { toolCallId: call.id, signal: controller.signal, messages: history, ...(this.translate && { translate: this.translate }) })
        .catch((caught: unknown): ToolResult => ({
          // The registry already converts tool failures; this is a last resort
          // so one broken tool can never take down the whole run.
          call,
          content: `Tool execution failed: ${errorMessage(caught)}`,
          isError: true,
          durationMs: 0,
        }));
      const result = await Promise.race([execution, cancellation, timeout]);
      if (result.outcomeUnknown) this.unsafeOutcome = true;
      return result;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      clearTimeout(cancelTimer);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }
}

/** Convert a tool result into the conversation message it produces. */
function toolMessage(result: ToolResult): Message {
  return {
    role: 'tool',
    toolCallId: result.call.id,
    toolName: result.call.name,
    content: result.content,
    ...(result.displayContent && { displayContent: result.displayContent }),
    ...(result.outputPreview && { outputPreview: result.outputPreview }),
    ...(result.failure && { failure: result.failure }),
    ...(result.diagnostic && { diagnostic: result.diagnostic }),
    ...(result.modelContent !== undefined ? { modelContent: result.modelContent } : {}),
    isError: result.isError,
  };
}
