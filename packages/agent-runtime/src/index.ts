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

function mergeToolHints(previous: ToolHint | undefined, current: ToolHint | undefined): ToolHint | undefined {
  if (!previous || typeof previous === 'string') return current ?? previous;
  if (!current || typeof current === 'string') return previous;
  if (previous.phase === current.phase && previous.batch === current.batch) return current;
  return { ...current, batch: `${current.batch.slice(0, 450)}; earlier (${previous.phase}): ${previous.batch.slice(0, 400)}` };
}

interface BlockedRun {
  runId: string;
  reason: 'save-failed';
  /** Last tool batch observed, not proof of external effects. Never includes command text or output. */
  toolHint?: ToolHint;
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
  private readonly interrupted = new Map<string, ToolHint | undefined>();
  private readonly lostSaves = new Set<string>();

  hasLostSave(sessionId: string): boolean { return this.lostSaves.has(sessionId); }

  /** A persisted snapshot cannot be applied to this session. Keep the diagnostic, not the block. */
  markRecoveryUnavailable(sessionId: string): void {
    const state = this.blocked.get(sessionId);
    if (!state || this.failedSaves.has(sessionId)) return;
    this.interrupted.set(sessionId, this.interrupted.get(sessionId) ?? state.toolHint);
    this.lostSaves.add(sessionId);
    this.blocked.delete(sessionId);
  }

  interruptionContext(sessionId: string): string | undefined {
    if (!this.interrupted.has(sessionId)) return;
    const hint = this.interrupted.get(sessionId);
    return 'The previous run was interrupted without a complete result. Do not repeat its operations blindly; use a read-only status check where available.' +
      (hint && typeof hint !== 'string' ? ` Last recorded tool batch (${hint.phase}): ${hint.batch}.` : '');
  }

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
      if (this.interrupted.has(sessionId)) this.record(sessionId, runId, 'interrupted', this.interrupted.get(sessionId));
      else this.clearRecord(sessionId);
      this.blocked.delete(sessionId);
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

  constructor(journalDirectory?: string, validateSnapshot?: (snapshot: unknown, sessionId: string, runId: string) => unknown) {
    this.journalDirectory = journalDirectory;
    if (!journalDirectory) return;
    mkdirSync(journalDirectory, { recursive: true });
    for (const file of readdirSync(journalDirectory)) {
      if (!file.endsWith('.json')) continue;
      const record = JSON.parse(readFileSync(join(journalDirectory, file), 'utf8'));
      if (!record || typeof record.sessionId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(record.sessionId) || file !== `${record.sessionId}.json` || typeof record.runId !== 'string') throw new Error('Invalid runtime safety record. Manual recovery required.');
      let hasSnapshot = false;
      const needsSnapshot = record.reason === 'running' || record.reason === 'save-failed';
      if (needsSnapshot) {
        try {
          const snapshot = JSON.parse(readFileSync(join(journalDirectory, `${record.sessionId}.snapshot`), 'utf8'));
          hasSnapshot = snapshot?.runId === record.runId && !!snapshot.session;
          if (hasSnapshot) validateSnapshot?.(snapshot, record.sessionId, record.runId);
        } catch { hasSnapshot = false; }
      }
      const toolHint = readToolHint(record.toolHint);
      if ((!hasSnapshot && needsSnapshot) || record.lostSave === true) this.lostSaves.add(record.sessionId);
      if (hasSnapshot) {
        this.blocked.set(record.sessionId, { runId: record.runId, ...(toolHint && { toolHint }), reason: 'save-failed' });
      }
      if (!hasSnapshot || record.reason !== 'save-failed' || record.interrupted === true || record.needsEffectReview === true || record.previous) {
        this.interrupted.set(record.sessionId, mergeToolHints(readToolHint(record.previous?.hint), toolHint));
      }
    }
  }

  private record(sessionId: string, runId: string, reason: string, toolHint?: ToolHint, interrupted?: boolean): void {
    if (!this.journalDirectory) return;
    if (!/^[a-zA-Z0-9-]+$/.test(sessionId)) throw new Error('Invalid session id.');
    const target = join(this.journalDirectory, `${sessionId}.json`);
    const temporary = `${target}.tmp`;
    // A new checkpoint must not consume an older interruption before history commits.
    const previous = reason !== 'interrupted' && this.interrupted.has(sessionId) ? { hint: this.interrupted.get(sessionId) } : undefined;
    const lostSave = this.hasLostSave(sessionId) || undefined;
    writeFileSync(temporary, JSON.stringify({ sessionId, runId, reason, toolHint, interrupted, previous, lostSave }), { mode: 0o600 });
    renameSync(temporary, target);
  }

  private clearRecord(sessionId: string): void {
    if (!this.journalDirectory) return;
    try { unlinkSync(join(this.journalDirectory, `${sessionId}.json`)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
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

  getBlocked(sessionId: string): (BlockedRun & { recoveryAction: 'retry-save' | null }) | undefined {
    const state = this.blocked.get(sessionId);
    return state && { ...state, recoveryAction: this.closing || this.retryingSessions.has(sessionId) || this.runs.has(sessionId)
      ? null : 'retry-save' };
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
  startConflictCode(sessionId: string): 'closing' | 'retrying' | 'running' | 'blocked' | null {
    if (this.closing) return 'closing';
    if (this.retryingSessions.has(sessionId)) return 'retrying';
    if (this.runs.has(sessionId)) return 'running';
    if (this.blocked.has(sessionId)) return 'blocked';
    return null;
  }

  startConflict(sessionId: string): string | null {
    const code = this.startConflictCode(sessionId);
    if (code === 'closing') return 'Runtime is shutting down.';
    if (code === 'retrying') return 'Session persistence recovery is still running.';
    if (code === 'running') return 'Session is already running.';
    if (code === 'blocked') return 'Session is blocked by an unresolved previous run.';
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
          const save = async () => {
            await options.persist(result);
            if (result) {
              this.clearRecord(options.sessionId);
              this.interrupted.delete(options.sessionId);
              this.lostSaves.delete(options.sessionId);
            } else {
              const pending = mergeToolHints(this.interrupted.get(options.sessionId), toolHint);
              this.record(options.sessionId, runId, 'interrupted', pending);
              this.interrupted.set(options.sessionId, pending);
            }
            this.blocked.delete(options.sessionId);
            await options.cleanup?.().catch(() => undefined);
          };
          try { await save(); }
          catch (error) {
            this.blocked.set(options.sessionId, { runId, reason: 'save-failed', ...(toolHint && { toolHint }) });
            this.failedSaves.set(options.sessionId, save);
            try { this.record(options.sessionId, runId, 'save-failed', toolHint, !result); } catch { /* Keep the pre-execution record if storage is unavailable. */ }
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
