import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Agent, AgentEvent, RunResult } from '@long/agent-core';

type ToolHint = string | { phase: 'requested' | 'returned'; step: number; batch: string };

function readToolHint(value: unknown): ToolHint | undefined {
  if (typeof value === 'string') return value.slice(0, 1024); // Legacy journals
  if (!value || typeof value !== 'object') return undefined;
  const { phase, step, batch } = value as Record<string, unknown>;
  if ((phase === 'requested' || phase === 'returned') && typeof step === 'number' && Number.isSafeInteger(step) && typeof batch === 'string') return { phase, step, batch: batch.slice(0, 900) };
  return undefined;
}

interface BlockedRun {
  runId: string;
  reason: 'save-failed' | 'outcome-unknown';
  /** Last tool batch observed, not proof of external effects. Never includes command text or output. */
  toolHint?: ToolHint;
  /** False only when execution settled and just persistence failed. */
  needsEffectReview?: boolean;
}

export interface ActiveRun {
  runId: string;
  cancelling: boolean;
}
export interface RunHandle {
  runId: string;
  /** Resolves only after execution and persistence settle. */
  completion: Promise<RunResult>;
  /** No replay; unsubscribe never cancels execution. Observers must be synchronous. */
  subscribe(listener: (event: AgentEvent) => void): () => void;
}
export interface StartRunOptions {
  sessionId: string;
  agent: Agent;
  input: Parameters<Agent['run']>[0];
  /** Required persistence barrier; undefined result means the generator threw. */
  persist: (result: RunResult | undefined) => Promise<void>;
  /** Best-effort cleanup after persistence and safety state are committed. */
  cleanup?: () => Promise<void>;
}

/** Execution owner with optional restart safety records; never replays tool execution. */
export class AgentRuntime {
  private readonly runs = new Map<string, { runId: string; controller: AbortController; agent: Agent; accepting: boolean }>();
  private readonly blocked = new Map<string, BlockedRun>();

  private readonly failedSaves = new Map<string, () => Promise<void>>();
  private readonly saveRetries = new Set<Promise<void>>();
  private readonly retryingSessions = new Set<string>();
  private closing = false;

  /** Retry persistence only; restarted owners require a validated snapshot recovery callback. */
  async retrySave(sessionId: string, runId: string, recover?: () => Promise<void>, cleanup?: () => Promise<void>): Promise<boolean> {
    const blocked = this.getBlocked(sessionId);
    if (blocked?.runId !== runId || blocked.recoveryAction !== 'retry-save') return false;
    const retry = this.failedSaves.get(sessionId) ?? (recover ? async () => {
      await recover();
      const previous = this.blocked.get(sessionId)!;
      if (previous.needsEffectReview === false) {
        this.clearRecord(sessionId);
        this.blocked.delete(sessionId);
        await cleanup?.().catch(() => undefined);
        return;
      }
      const state = { ...previous, reason: 'outcome-unknown' as const };
      this.record(sessionId, runId, state.reason, state.toolHint);
      this.blocked.set(sessionId, state);
      await cleanup?.().catch(() => undefined);
    } : undefined);
    if (!retry) return false;
    this.failedSaves.delete(sessionId);
    this.retryingSessions.add(sessionId);
    const saving = retry();
    this.saveRetries.add(saving);
    try { await saving; return true; }
    catch (error) { this.failedSaves.set(sessionId, retry); throw error; }
    finally { this.saveRetries.delete(saving); this.retryingSessions.delete(sessionId); }
  }
  private readonly completions = new Set<Promise<RunResult>>();

  private readonly journalDirectory?: string;

  constructor(journalDirectory?: string) {
    this.journalDirectory = journalDirectory;
    if (!journalDirectory) return;
    mkdirSync(journalDirectory, { recursive: true });
    for (const file of readdirSync(journalDirectory)) {
      if (!file.endsWith('.json')) continue;
      const record = JSON.parse(readFileSync(join(journalDirectory, file), 'utf8'));
      if (!record || typeof record.sessionId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(record.sessionId) || file !== `${record.sessionId}.json` || typeof record.runId !== 'string') throw new Error('Invalid runtime safety record. Manual recovery required.');
      let hasSnapshot = false;
      if (record.reason === 'running') {
        try {
          const snapshot = JSON.parse(readFileSync(join(journalDirectory, `${record.sessionId}.snapshot`), 'utf8'));
          hasSnapshot = snapshot?.runId === record.runId;
        } catch (error) {
          // An unreadable snapshot requires repair, not acknowledgement or a host-wide startup failure.
          hasSnapshot = (error as NodeJS.ErrnoException).code !== 'ENOENT';
        }
      }
      const toolHint = readToolHint(record.toolHint);
      this.blocked.set(record.sessionId, { runId: record.runId, ...(record.reason === 'save-failed' && record.needsEffectReview === false ? { needsEffectReview: false } : {}), ...(toolHint && { toolHint }), reason: record.reason === 'save-failed' || hasSnapshot ? 'save-failed' : 'outcome-unknown' });
    }
  }

  private record(sessionId: string, runId: string, reason: string, toolHint?: ToolHint, needsEffectReview?: boolean): void {
    if (!this.journalDirectory) return;
    if (!/^[a-zA-Z0-9-]+$/.test(sessionId)) throw new Error('Invalid session id.');
    const target = join(this.journalDirectory, `${sessionId}.json`);
    const temporary = `${target}.tmp`;
    writeFileSync(temporary, JSON.stringify({ sessionId, runId, reason, toolHint, needsEffectReview }), { mode: 0o600 });
    renameSync(temporary, target);
  }

  private clearRecord(sessionId: string): void {
    if (this.journalDirectory) unlinkSync(join(this.journalDirectory, `${sessionId}.json`));
  }

  /** Stop admission, request cancellation, and wait for persistence barriers. */
  async shutdown(): Promise<void> {
    this.closing = true;
    for (const run of this.runs.values()) run.controller.abort();
    const results = await Promise.allSettled([...this.completions, ...this.saveRetries]);
    const failed = results.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }

  get blockedSessionIds(): string[] { return [...this.blocked.keys()]; }

  /** Safety latch; unresolved records are never silently evicted. */
  getBlocked(sessionId: string): (BlockedRun & { recoveryAction: 'retry-save' | 'acknowledge' | null }) | undefined {
    const state = this.blocked.get(sessionId);
    return state && { ...state, recoveryAction: this.closing || this.retryingSessions.has(sessionId) || this.runs.has(sessionId)
      ? null : state.reason === 'save-failed' ? 'retry-save' : 'acknowledge' };
  }

  /** Explicit human acknowledgement, not proof that external effects stopped. */
  acknowledgeUnknown(sessionId: string, runId: string): boolean {
    const blocked = this.getBlocked(sessionId);
    if (blocked?.runId !== runId || blocked.recoveryAction !== 'acknowledge') return false;
    this.clearRecord(sessionId);
    return this.blocked.delete(sessionId);
  }

  get size(): number { return this.runs.size; }
  has(sessionId: string): boolean { return this.runs.has(sessionId); }
  get(sessionId: string): ActiveRun | undefined {
    const run = this.runs.get(sessionId);
    return run && { runId: run.runId, cancelling: run.controller.signal.aborted };
  }
  steer(sessionId: string, runId: string, content: string, id?:string): boolean {
    const run = this.runs.get(sessionId);
    return !!run && run.runId === runId && run.accepting && !run.controller.signal.aborted && run.agent.steer(content,id);
  }

  pendingSteering(sessionId:string,runId:string){
    const run=this.runs.get(sessionId);
    return run?.runId===runId ? run.agent.pendingSteering() : [];
  }

  withdrawSteer(sessionId:string,runId:string,id:string){
    const run=this.runs.get(sessionId);
    if(!run || run.runId!==runId || !run.accepting || run.controller.signal.aborted)return;
    return run.agent.withdrawSteer(id);
  }

  cancel(sessionId: string, runId: string): boolean {
    const run = this.runs.get(sessionId);
    if (!run || run.runId !== runId) return false;
    run.controller.abort();
    return true;
  }

  /** Semantic admission result; callers localize by code instead of matching rendered text. */
  startConflictCode(sessionId: string): 'closing' | 'retrying' | 'running' | 'blocked' | 'capacity' | null {
    if (this.closing) return 'closing';
    if (this.retryingSessions.has(sessionId)) return 'retrying';
    if (this.runs.has(sessionId)) return 'running';
    if (this.blocked.has(sessionId)) return 'blocked';
    if (this.blocked.size >= 1000) return 'capacity';
    return null;
  }

  startConflict(sessionId: string): string | null {
    const code = this.startConflictCode(sessionId);
    if (code === 'closing') return 'Runtime is shutting down.';
    if (code === 'retrying') return 'Session persistence recovery is still running.';
    if (code === 'running') return 'Session is already running.';
    if (code === 'blocked') return 'Session is blocked by an unresolved previous run.';
    if (code === 'capacity') return 'Runtime safety record capacity reached.';
    return null;
  }

  start(options: StartRunOptions): RunHandle {
    const conflict = this.startConflict(options.sessionId);
    if (conflict) throw new Error(conflict);
    const controller = new AbortController();
    const runId = randomUUID();
    this.record(options.sessionId, runId, 'running');
    const listeners = new Set<(event: AgentEvent) => void>();
    let settled = false;
    this.runs.set(options.sessionId, { runId, controller, agent: options.agent, accepting: true });
    const emit = (event: AgentEvent) => {
      for (const listener of listeners) {
        try { listener(event); } catch { listeners.delete(listener); }
      }
    };
    // Defer until the caller has received the handle and can subscribe.
    const completion = Promise.resolve().then(async () => {
      let result: RunResult | undefined;
      let toolStep = 0;
      let batch = '';
      let toolHint: ToolHint | undefined;
      const checkpoint = () => {
        // Diagnostic only: the mandatory pre-run safety latch is already on disk.
        try { this.record(options.sessionId, runId, 'running', toolHint); } catch { /* retain previous checkpoint */ }
      };
      try {
        try {
          for await (const event of options.agent.run(options.input, { signal: controller.signal })) {
            if (this.journalDirectory && event.type === 'tool-call' && toolStep !== event.step) {
              toolStep = event.step;
              const msg = options.agent.history.at(-1);
              if (msg?.role === 'assistant') {
                batch = msg.toolCalls.map(call => {
                  const args = call.arguments;
                  const target = ['write', 'edit', 'delete'].includes(call.name) ? args['path'] : undefined;
                  return call.name.slice(0, 80) + (typeof target === 'string' ? ` (${target.slice(0, 160)})` : '');
                }).join(', ').slice(0, 900);
                toolHint = { phase: 'requested', step: toolStep, batch };
                checkpoint();
              }
            } else if (event.type === 'step-finish' && batch && toolStep === event.step) {
              toolHint = { phase: 'returned', step: toolStep, batch };
              checkpoint();
            }
            if (event.type === 'done') {
              this.runs.get(options.sessionId)!.accepting = false;
              result = event.result;
            }
            else emit(event);
          }
        } finally {
          this.runs.get(options.sessionId)!.accepting = false;
          const needsEffectReview = options.agent.outcomeUnknown || !result;
          if (needsEffectReview) this.blocked.set(options.sessionId, { runId, reason: 'outcome-unknown', ...(toolHint && { toolHint }) });
          try {
            await options.persist(result);
            if (needsEffectReview) this.record(options.sessionId, runId, 'outcome-unknown', toolHint);
            else this.clearRecord(options.sessionId);
            await options.cleanup?.().catch(() => undefined);
          } catch (error) {
            this.blocked.set(options.sessionId, { runId, reason: 'save-failed', needsEffectReview, ...(toolHint && { toolHint }) });
            this.failedSaves.set(options.sessionId, async () => {
              await options.persist(result);
              if (needsEffectReview) {
                this.record(options.sessionId, runId, 'outcome-unknown', toolHint);
                this.blocked.set(options.sessionId, { runId, reason: 'outcome-unknown', ...(toolHint && { toolHint }) });
              } else {
                this.clearRecord(options.sessionId);
                this.blocked.delete(options.sessionId);
              }
              await options.cleanup?.().catch(() => undefined);
            });
            try { this.record(options.sessionId, runId, 'save-failed', toolHint, needsEffectReview); } catch { /* Keep the pre-execution record if storage is unavailable. */ }
            throw error;
          }
        }
        if (!result) throw new Error('Agent ended without a result.');
        emit({ type: 'done', result });
        return result;
      } finally {
        settled = true;
        this.runs.delete(options.sessionId);
        listeners.clear();
      }
    });
    // Detached execution must not cause an unhandled rejection. The original
    // promise still rejects for callers awaiting completion.
    this.completions.add(completion);
    void completion.then(() => this.completions.delete(completion), () => this.completions.delete(completion));
    return {
      runId, completion,
      subscribe(listener) {
        if (!settled) listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
  }
}
