import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createAtomicTools } from '@long/coding-agent';
import type { ShellResult } from '@long/coding-agent';

test('a timed-out bash command is cleaned up and the tool is reusable', { timeout: 30000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'long-timeout-recovery-'));
  t.after(async () => {
    const pid = Number(await readFile(join(directory, 'pid'), 'utf8').catch(() => ''));
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* The confirmed cleanup already stopped it. */ }
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  });
  const detached = process.platform === 'win32';
  await writeFile(join(directory, 'parent.cjs'), `const cp = require('node:child_process'); const fs = require('node:fs');
const child = cp.spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: ${detached}, stdio: ['ignore', 'inherit', 'inherit'] });
fs.writeFileSync('pid', String(child.pid));
child.unref();
console.log('descendant-started');
setInterval(() => {}, 1000);`);
  const tool = createAtomicTools({ workspace: directory, only: ['bash'], maxOutputBytes: 4096 })[0]!;
  try {
    const result = await tool.execute(
      { command: `"${process.execPath}" parent.cjs`, timeoutMs: 5000 },
      { toolCallId: 'timeout-recovery', signal: new AbortController().signal, messages: [] },
    ) as ShellResult;
    assert.equal(result.timedOut, true);
    assert.equal(result.terminationRequested, true);
    assert.equal(result.cleanupTimedOut, undefined);
    assert.equal(tool.isError!(result), true);
    if (process.platform === 'win32') {
      assert.equal(result.cleanupConfirmed, true);
      assert.equal(result.outcomeUnknown, undefined);
      assert.equal(tool.outcomeUnknown!(result), false);
      assert.match(result.warning ?? '', /process tree was stopped/);
    } else {
      assert.equal(result.cleanupConfirmed, undefined);
      assert.equal(result.outcomeUnknown, true);
      assert.equal(tool.outcomeUnknown!(result), true);
      assert.match(result.warning ?? '', /cleanup could not be confirmed/i);
    }
    assert.match(result.stdout, /descendant-started/);

    const pid = Number((await readFile(join(directory, 'pid'), 'utf8')).trim());
    assert.ok(Number.isInteger(pid) && pid > 0);
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) {
      try { process.kill(pid, 0); }
      catch { alive = false; break; }
      await delay(20);
    }
    assert.equal(alive, false, 'the timed-out descendant must not remain alive');

    const next = await tool.execute(
      { command: 'echo still-usable', timeoutMs: 5000 },
      { toolCallId: 'after-timeout', signal: new AbortController().signal, messages: [] },
    ) as ShellResult;
    assert.equal(next.timedOut, false);
    assert.equal(next.exitCode, 0);
    assert.equal(next.stdout.trim(), 'still-usable');
  } finally {
    const pid = Number(await readFile(join(directory, 'pid'), 'utf8').catch(() => ''));
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ }
    }
  }
});
