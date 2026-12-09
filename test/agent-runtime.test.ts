import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent, defineTool } from '@long/agent-core';
import { MockProvider, textTurn, toolCallTurn } from '@long/ai';
import { AgentRuntime } from '@long/agent-runtime';

const agent = () => new Agent({ model: 'mock', provider: new MockProvider([textTurn('answer')]) });

test('runtime drives execution without subscribers and locks through persistence', async () => {
  const runtime = new AgentRuntime();
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const saving = new Promise<void>((resolve) => { entered = resolve; });
  const handle = runtime.start({ sessionId: 's', agent: agent(), input: 'hello', persist: async () => { entered(); await gate; } });
  const unsubscribe = handle.subscribe(() => { throw new Error('broken observer'); });
  unsubscribe();
  await saving;
  assert.equal(runtime.has('s'), true);
  assert.throws(() => runtime.start({ sessionId: 's', agent: agent(), input: 'again', persist: async () => {} }));
  assert.equal(runtime.cancel('s', 'stale'), false);
  release();
  assert.equal((await handle.completion).text, 'answer');
  assert.equal(runtime.size, 0);
});

test('runtime emits done after persistence and isolates failing observers', async () => {
  const runtime = new AgentRuntime();
  let saved = false;
  let done = false;
  let savedAtDone = false;
  const handle = runtime.start({ sessionId: 's', agent: agent(), input: 'hello', persist: async () => { saved = true; } });
  handle.subscribe(() => { throw new Error('observer'); });
  handle.subscribe((event) => { if (event.type === 'done') { done = true; savedAtDone = saved; } });
  await handle.completion;
  assert.equal(done, true);
  assert.equal(savedAtDone, true);
});

test('failed persistence rejects completion, suppresses done and releases lock', async () => {
  const runtime = new AgentRuntime();
  let done = false;
  const handle = runtime.start({ sessionId: 's', agent: agent(), input: 'hello', persist: async () => { throw new Error('disk failure'); } });
  handle.subscribe((event) => { if (event.type === 'done') done = true; });
  await assert.rejects(handle.completion, /disk failure/);
  assert.equal(done, false);
  assert.equal(runtime.size, 0);
  assert.deepEqual(runtime.getBlocked('s'), { runId: handle.runId, reason: 'save-failed', needsEffectReview: false, recoveryAction: 'retry-save' });
  assert.equal(runtime.acknowledgeUnknown('s', handle.runId), false);
  assert.throws(() => runtime.start({ sessionId: 's', agent: agent(), input: 'retry', persist: async () => {} }), /blocked/);
});

test('timeout blocks continuation even with a freshly constructed Agent', async () => {
  const runtime = new AgentRuntime();
  let release!: () => void;
  let sideEffect = false;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const slow = defineTool({ name: 'slow', description: 'ignores abort', parameters: { type: 'object' }, async execute() { await pending; sideEffect = true; return 'late'; } });
  const worker = new Agent({ model: 'mock', toolTimeoutMs: 10, tools: [slow], provider: new MockProvider([toolCallTurn([{ id: 'a', name: 'slow', arguments: {} }])]) });
  const handle = runtime.start({ sessionId: 's', agent: worker, input: 'go', persist: async () => {} });
  try {
    assert.equal((await handle.completion).finishReason, 'error');
    assert.equal(runtime.getBlocked('s')?.reason, 'outcome-unknown');
    assert.throws(() => runtime.start({ sessionId: 's', agent: agent(), input: 'retry', persist: async () => {} }), /blocked/);
  } finally { release(); }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sideEffect, true, 'timeout did not stop the actual side effect');
  assert.equal(runtime.getBlocked('s')?.reason, 'outcome-unknown');
  assert.equal(runtime.getBlocked('s')?.recoveryAction, 'acknowledge');
  assert.equal(runtime.acknowledgeUnknown('s', 'stale'), false);
  assert.equal(runtime.acknowledgeUnknown('other', handle.runId), false);
  assert.equal(runtime.acknowledgeUnknown('s', handle.runId), true);
  assert.equal(runtime.acknowledgeUnknown('s', handle.runId), false);
  assert.equal((await runtime.start({ sessionId: 's', agent: agent(), input: 'continue', persist: async () => {} }).completion).text, 'answer');
});

test('an interrupted generator stays blocked after persistence and save retry', async () => {
  for (const failSave of [false, true]) {
    const runtime = new AgentRuntime();
    const worker = agent();
    worker.run = async function* () { throw new Error('interrupted execution'); };
    let fail = failSave;
    const handle = runtime.start({ sessionId: 's', agent: worker, input: 'go', persist: async () => {
      if (fail) throw new Error('disk failure');
    } });
    await assert.rejects(handle.completion, failSave ? /disk failure/ : /interrupted execution/);
    if (failSave) {
      assert.equal(runtime.getBlocked('s')?.needsEffectReview, true);
      fail = false;
      assert.equal(await runtime.retrySave('s', handle.runId), true);
    }
    assert.equal(runtime.getBlocked('s')?.reason, 'outcome-unknown');
    assert.throws(() => runtime.start({ sessionId: 's', agent: agent(), input: 'again', persist: async () => {} }), /blocked/);
    assert.equal(runtime.acknowledgeUnknown('s', handle.runId), true);
  }
});

test('explicit cancel is scoped to a run identity', async () => {
  const runtime = new AgentRuntime();
  const handle = runtime.start({ sessionId: 's', agent: agent(), input: 'hello', persist: async () => {} });
  assert.equal(runtime.cancel('s', handle.runId), true);
  assert.equal(runtime.get('s')?.cancelling, true);
  assert.equal((await handle.completion).aborted, true);
  assert.equal(runtime.cancel('s', handle.runId), false);
});
