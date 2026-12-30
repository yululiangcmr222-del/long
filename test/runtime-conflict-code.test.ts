import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentRuntime } from '@long/agent-runtime';
import type { Agent } from '@long/agent-core';

const waitingAgent = {
  history: [],
  outcomeUnknown: false,
  async *run(_input: unknown, { signal }: { signal: AbortSignal }) {
    if (signal.aborted) return;
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()));
  },
} as unknown as Agent;

const emptyAgent = { history: [], outcomeUnknown: false, async *run() {} } as unknown as Agent;

test('runtime admission exposes semantic conflict codes alongside existing text', async () => {
  const runtime = new AgentRuntime();
  assert.equal(runtime.startConflictCode('session'), null);
  const handle = runtime.start({ sessionId: 'session', agent: waitingAgent, input: {} as never, persist: async () => {} });
  assert.equal(runtime.startConflictCode('session'), 'running');
  assert.equal(runtime.startConflict('session'), 'Session is already running.');
  await runtime.shutdown().catch(() => undefined);
  assert.equal(runtime.startConflictCode('session'), 'closing');
  assert.equal(runtime.startConflict('session'), 'Runtime is shutting down.');
  await handle.completion.catch(() => undefined);

  const blockedRuntime = new AgentRuntime();
  const blocked = blockedRuntime.start({ sessionId: 'session', agent: emptyAgent, input: {} as never, persist: async () => { throw new Error('disk failure'); } });
  await blocked.completion.catch(() => undefined);
  assert.equal(blockedRuntime.startConflictCode('session'), 'blocked');
  assert.equal(blockedRuntime.startConflict('session'), 'Session is blocked by an unresolved previous run.');
});
