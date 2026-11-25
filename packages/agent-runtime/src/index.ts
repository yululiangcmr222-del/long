import { randomUUID } from 'node:crypto';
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
}

/** Process-local execution owner. Not a journal or a crash recovery system. */
export class AgentRuntime {
  private readonly runs = new Map<string, { runId: string; controller: AbortController; agent: Agent; accepting: boolean }>();
  private readonly blocked = new Map<string, { runId: string; reason: 'save-failed' | 'outcome-unknown' }>();

  /** Process-local safety latch; never silently evicted to admit new work. */
  getBlocked(sessionId: string): { runId: string; reason: 'save-failed' | 'outcome-unknown' } | undefined {
    const state = this.blocked.get(sessionId);
    return state && { ...state };
  }

  /** Explicit human acknowledgement, not proof that external effects stopped. */
  acknowledgeUnknown(sessionId: string, runId: string): boolean {
    const blocked = this.blocked.get(sessionId);
    if (this.runs.has(sessionId) || blocked?.runId !== runId || blocked.reason !== 'outcome-unknown') return false;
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
    if (this.runs.has(options.sessionId)) throw new Error('Session is already running.');
    if (this.blocked.has(options.sessionId)) throw new Error('Session is blocked by an unresolved previous run.');
    // Bound retained safety records without evicting unresolved failures.
    if (this.blocked.size >= 1000) throw new Error('Runtime safety record capacity reached.');
    const controller = new AbortController();
    const runId = randomUUID();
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
          } catch (error) {
            this.blocked.set(options.sessionId, { runId, reason: 'save-failed' });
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
    void completion.catch(() => undefined);
    return {
      runId, completion,
      subscribe(listener) {
        if (!settled) listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
  }
}
