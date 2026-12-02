import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Agent, AgentEvent, RunResult } from '@long/agent-core';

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
  private readonly blocked = new Map<string, { runId: string; reason: 'save-failed' | 'outcome-unknown' }>();

  private readonly failedSaves = new Map<string, () => Promise<void>>();
  private readonly saveRetries = new Set<Promise<void>>();
  private readonly retryingSessions = new Set<string>();
  private closing = false;

  /** Retry persistence only; restarted owners require a validated snapshot recovery callback. */
  async retrySave(sessionId: string, runId: string, recover?: () => Promise<void>, cleanup?: () => Promise<void>): Promise<boolean> {
    const retry = this.failedSaves.get(sessionId) ?? (recover && this.blocked.get(sessionId)?.reason === 'save-failed' ? async () => {
      await recover();
      this.record(sessionId, runId, 'outcome-unknown');
      this.blocked.set(sessionId, { runId, reason: 'outcome-unknown' });
      await cleanup?.().catch(() => undefined);
    } : undefined);
    if (this.closing || this.retryingSessions.has(sessionId) || this.runs.has(sessionId) || this.blocked.get(sessionId)?.runId !== runId || !retry) return false;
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
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Invalid recovery snapshot. Manual recovery required.', { cause: error });
        }
      }
      this.blocked.set(record.sessionId, { runId: record.runId, reason: record.reason === 'save-failed' || hasSnapshot ? 'save-failed' : 'outcome-unknown' });
    }
  }

  private record(sessionId: string, runId: string, reason: string): void {
    if (!this.journalDirectory) return;
    if (!/^[a-zA-Z0-9-]+$/.test(sessionId)) throw new Error('Invalid session id.');
    const target = join(this.journalDirectory, `${sessionId}.json`);
    const temporary = `${target}.tmp`;
    writeFileSync(temporary, JSON.stringify({ sessionId, runId, reason }), { mode: 0o600 });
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

  /** Safety latch; unresolved records are never silently evicted. */
  getBlocked(sessionId: string): { runId: string; reason: 'save-failed' | 'outcome-unknown' } | undefined {
    const state = this.blocked.get(sessionId);
    return state && { ...state };
  }

  /** Explicit human acknowledgement, not proof that external effects stopped. */
  acknowledgeUnknown(sessionId: string, runId: string): boolean {
    const blocked = this.blocked.get(sessionId);
    if (this.closing || this.retryingSessions.has(sessionId) || this.runs.has(sessionId) || blocked?.runId !== runId || blocked.reason !== 'outcome-unknown') return false;
    this.clearRecord(sessionId);
    return this.blocked.delete(sessionId);
  }

  get size(): number { return this.runs.size; }
  has(sessionId: string): boolean { return this.runs.has(sessionId); }
  get(sessionId: string): ActiveRun | undefined {
    const run = this.runs.get(sessionId);
    return run && { runId: run.runId, cancelling: run.controller.signal.aborted };
  }
  steer(sessionId: string, runId: string, content: string): boolean {
    const run = this.runs.get(sessionId);
    return !!run && run.runId === runId && run.accepting && !run.controller.signal.aborted && run.agent.steer(content);
  }

  cancel(sessionId: string, runId: string): boolean {
    const run = this.runs.get(sessionId);
    if (!run || run.runId !== runId) return false;
    run.controller.abort();
    return true;
  }

  start(options: StartRunOptions): RunHandle {
    if (this.closing) throw new Error('Runtime is shutting down.');
    if (this.retryingSessions.has(options.sessionId)) throw new Error('Session persistence recovery is still running.');
    if (this.runs.has(options.sessionId)) throw new Error('Session is already running.');
    if (this.blocked.has(options.sessionId)) throw new Error('Session is blocked by an unresolved previous run.');
    // Bound retained safety records without evicting unresolved failures.
    if (this.blocked.size >= 1000) throw new Error('Runtime safety record capacity reached.');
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
      try {
        try {
          for await (const event of options.agent.run(options.input, { signal: controller.signal })) {
            if (event.type === 'done') {
              this.runs.get(options.sessionId)!.accepting = false;
              result = event.result;
            }
            else emit(event);
          }
        } finally {
          this.runs.get(options.sessionId)!.accepting = false;
          if (options.agent.outcomeUnknown) this.blocked.set(options.sessionId, { runId, reason: 'outcome-unknown' });
          try {
            await options.persist(result);
            if (options.agent.outcomeUnknown) this.record(options.sessionId, runId, 'outcome-unknown');
            else this.clearRecord(options.sessionId);
            await options.cleanup?.().catch(() => undefined);
          } catch (error) {
            this.blocked.set(options.sessionId, { runId, reason: 'save-failed' });
            this.failedSaves.set(options.sessionId, async () => {
              await options.persist(result);
              if (options.agent.outcomeUnknown) {
                this.record(options.sessionId, runId, 'outcome-unknown');
                this.blocked.set(options.sessionId, { runId, reason: 'outcome-unknown' });
              } else {
                this.clearRecord(options.sessionId);
                this.blocked.delete(options.sessionId);
              }
              await options.cleanup?.().catch(() => undefined);
            });
            try { this.record(options.sessionId, runId, 'save-failed'); } catch { /* Keep the pre-execution record if storage is unavailable. */ }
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
