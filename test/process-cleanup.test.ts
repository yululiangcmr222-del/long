import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import { watchProcessClose } from '../packages/coding-agent/src/process-control.ts';
import { Agent, defineTool } from '@long/agent-core';
import { MockProvider, toolCallTurn } from '@long/ai';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAtomicTools } from '@long/coding-agent';
import { killProcessTree } from '../packages/coding-agent/src/process-control.ts';
import { AgentRuntime } from '@long/agent-runtime';
import { setTimeout as delay } from 'node:timers/promises';

for (const trigger of ['exit', 'cancel'] as const) {
  test(`cleanup is bounded when close never arrives after ${trigger}`, (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      unref: t.mock.fn(),
    });
    const unconfirmed = t.mock.fn();
    const closing = watchProcessClose(child as unknown as ChildProcess, unconfirmed);
    t.mock.timers.tick(60000);
    assert.equal(unconfirmed.mock.callCount(), 0, 'running commands have no cleanup deadline');
    if (trigger === 'exit') child.emit('exit', 0);
    else closing.arm();
    t.mock.timers.tick(4999);
    closing.arm(); // Repeated requests must not extend the deadline.
    assert.equal(unconfirmed.mock.callCount(), 0);
    t.mock.timers.tick(1);
    assert.equal(unconfirmed.mock.callCount(), 1);
    assert.equal(child.stdout.destroyed, true);
    assert.equal(child.stderr.destroyed, true);
    assert.equal(child.stdin.destroyed, true);
    assert.equal(child.unref.mock.callCount(), 1);
    closing.dispose();
  });
}

for (const kind of ['bash', 'run_js']) {
  test(`${kind} reports uncertainty when a real descendant holds output open`, { timeout: 20000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'long-pipe-'));
    const code = `const cp = require('node:child_process'); const fs = require('node:fs');
const child = cp.spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
fs.writeFileSync('pid', String(child.pid)); child.unref(); process.stdout.write('partial-output'.repeat(100));`;
    try {
      await writeFile(join(directory, 'parent.cjs'), code);
      const tool = createAtomicTools({ workspace: directory, only: [kind], maxOutputBytes: 128 })[0]!;
      const result = await tool.execute(kind === 'bash'
        ? { command: `"${process.execPath}" parent.cjs` } : { code },
      { toolCallId: 'pipes', signal: new AbortController().signal, messages: [] });
      const diagnostics = result as {
        outcomeUnknown: boolean; cleanupTimedOut?: boolean; cleanupConfirmed?: boolean; durationMs: number;
      };
      assert.equal(diagnostics.outcomeUnknown, true);
      assert.equal(diagnostics.cleanupTimedOut, true);
      assert.equal(diagnostics.cleanupConfirmed, undefined);
      assert.ok(diagnostics.durationMs >= 0);
      assert.equal(tool.outcomeUnknown!(result), true);
      if (kind === 'bash') {
        const shell = result as { warning: string; outputFile: string };
        assert.match(shell.warning, /cleanup could not be confirmed/);
        assert.match(shell.warning, /head\/tail preview/);
        assert.match(await readFile(shell.outputFile, 'utf8'), /partial-output/);
        await rm(join(shell.outputFile, '..'), { recursive: true, force: true });
      }
    } finally {
      const pid = await readFile(join(directory, 'pid'), 'utf8').catch(() => '');
      if (pid) killProcessTree(Number(pid));
      await rm(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
    }
  });
}

test('cancelled shell with orphaned pipes persists uncertainty and blocks a new run', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'long-cancel-pipes-'));
  const runtime = new AgentRuntime(join(directory, 'journal'));
  let saved = false;
  try {
    await writeFile(join(directory, 'parent.cjs'), `const cp = require('node:child_process'); const fs = require('node:fs');
const child = cp.spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
fs.writeFileSync('parent-pid', String(process.pid));
fs.writeFileSync('pid', String(child.pid)); child.unref(); console.log('partial-evidence');`);
    const makeAgent = () => new Agent({ model: 'mock', toolTimeoutMs: 0,
      tools: createAtomicTools({ workspace: directory, only: ['bash'] }),
      provider: new MockProvider([toolCallTurn([{ name: 'bash', arguments: { command: `"${process.execPath}" parent.cjs` } }])]),
    });
    const handle = runtime.start({ sessionId: 'pipes', agent: makeAgent(), input: 'go', persist: async (result) => {
      assert.ok(result);
      assert.ok(result.messages.some(m => m.role === 'tool' && m.content.includes('partial-evidence')));
      await writeFile(join(directory, 'saved.json'), JSON.stringify(result));
      saved = true;
    } });
    let pid = '';
    for (let i = 0; i < 150 && !pid; i++) {
      pid = await readFile(join(directory, 'pid'), 'utf8').catch(() => '');
      if (!pid) await delay(20);
    }
    assert.ok(pid, 'descendant must start before cancellation');
    const parentPid = Number(await readFile(join(directory, 'parent-pid'), 'utf8'));
    assert.ok(Number.isInteger(parentPid) && parentPid > 0);
    // Confirm exit instead of guessing from elapsed time: cancellation must target an orphaned tree.
    let parentExited = false;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      try { process.kill(parentPid, 0); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        parentExited = true;
        break;
      }
      await delay(20);
    }
    assert.ok(parentExited, 'parent must exit before cancellation');
    assert.equal(runtime.cancel('pipes', handle.runId), true);
    const result = await handle.completion;
    assert.equal(saved, true);
    assert.equal(result.finishReason, 'error');
    assert.equal(runtime.has('pipes'), false);
    assert.equal(runtime.getBlocked('pipes')?.reason, 'outcome-unknown');
    assert.throws(() => runtime.start({ sessionId: 'pipes', agent: makeAgent(), input: 'retry', persist: async () => {} }), /blocked/);
    const restarted = new AgentRuntime(join(directory, 'journal'));
    assert.equal(restarted.getBlocked('pipes')?.reason, 'outcome-unknown');
    assert.throws(() => restarted.start({ sessionId: 'pipes', agent: makeAgent(), input: 'retry', persist: async () => {} }), /blocked/);
  } finally {
    const pid = await readFile(join(directory, 'pid'), 'utf8').catch(() => '');
    if (pid) killProcessTree(Number(pid));
    await runtime.shutdown();
    await rm(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('normal close disposes the cleanup deadline', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const child = new EventEmitter();
  const unconfirmed = t.mock.fn();
  const closing = watchProcessClose(child as ChildProcess, unconfirmed);
  child.emit('exit', 0);
  closing.dispose();
  t.mock.timers.tick(10000);
  assert.equal(unconfirmed.mock.callCount(), 0);
  assert.equal(child.listenerCount('exit'), 0);
});

test('cancellation settles an uncooperative tool even with runtime timeout disabled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const controller = new AbortController();
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let writes = 0;
  const agent = new Agent({ model: 'mock', toolTimeoutMs: 0, parallelToolCalls: false,
    provider: new MockProvider([toolCallTurn([{ name: 'stubborn' }, { name: 'write' }])]),
    tools: [
      defineTool({ name: 'stubborn', description: '', parameters: { type: 'object' },
        execute: () => { started(); return new Promise(() => {}); } }),
      defineTool({ name: 'write', description: '', parameters: { type: 'object' },
        execute: () => { writes++; return 'written'; } }),
    ],
  });
  const pending = agent.runToCompletion('go', { signal: controller.signal });
  await ready;
  t.mock.timers.tick(120000);
  controller.abort();
  t.mock.timers.tick(10000);
  const result = await pending;
  assert.equal(agent.outcomeUnknown, true);
  assert.equal(writes, 0);
  assert.ok(result.messages.some(m => m.role === 'tool' && m.content.includes('did not settle')));
  assert.match(String(result.error), /工具「stubborn」超时或中断/);
  await assert.rejects(agent.runToCompletion('retry'), /outcome is unknown/);
});
