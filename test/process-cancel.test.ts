import assert from 'node:assert/strict';
import { mkdtemp, writeFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createAtomicTools } from '@long/coding-agent';
import { createCodeTool } from '@long/coding-agent';
import { once } from 'node:events';
import { resolveBash } from '../packages/coding-agent/src/bash-path.ts';
import { launchShellCommand } from '../packages/coding-agent/src/process-control.ts';

test('cancelling before the Windows guard is ready never admits the command', { skip: process.platform !== 'win32', timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'long-gate-'));
  const controller = new AbortController();
  try {
    const { runShell } = await import('../packages/coding-agent/src/atomic-tools.ts');
    const pending = runShell('echo unexpected > admitted.txt', { cwd: directory, maxOutputBytes: 4096, signal: controller.signal });
    controller.abort();
    const result = await pending;
    assert.equal(result.aborted, true);
    assert.equal(result.cleanupConfirmed, true);
    await assert.rejects(access(join(directory, 'admitted.txt')));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

for (const admitted of [false, true]) test(`Windows guard cleans up on stdin EOF ${admitted ? 'after' : 'before'} admission`, { skip: process.platform !== 'win32', timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'long-guard-eof-'));
  const started = join(directory, 'admitted.txt');
  const launch = launchShellCommand(resolveBash(), 'echo started > admitted.txt; sleep 20', {
    cwd: directory, confirmationFile: join(directory, 'confirmed'),
  });
  try {
    if (admitted) {
      assert.equal(await launch.ready, true);
      for (let i = 0; i < 200; i++) {
        if (await access(started).then(() => true, () => false)) break;
        await delay(10);
      }
      await access(started);
    }
    const closed = once(launch.child, 'close');
    assert.ok(launch.child.stdin);
    launch.child.stdin.destroy();
    await closed;
    assert.equal(launch.cleanupState(), 'confirmed');
    if (!admitted) await assert.rejects(access(started));
  } finally {
    launch.terminate();
    launch.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

for (const kind of ['bash', 'run_js']) {
  test(`${kind} cancellation stops delayed writes`, { timeout: 15000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'long-cancel-'));
    const controller = new AbortController();
    // Arm the write only after cancellation resolves, not on a race with Windows taskkill startup.
    const code = `const disk = require('node:fs'); disk.writeFileSync('ready', 'yes'); const poll = setInterval(() => { if (disk.existsSync('go')) { clearInterval(poll); disk.writeFileSync('late', 'bad'); } }, 20);`;
    try {
      await writeFile(join(directory, 'worker.cjs'), code);
      const tool = kind === 'run_js' ? createCodeTool({ cwd: directory }) :
        createAtomicTools({ workspace: directory }).find((tool) => tool.name === 'bash')!;
      const pending = tool.execute(kind === 'run_js' ? { code: `${code}\nawait new Promise(r => setTimeout(r, 10000));` } :
        { command: `"${process.execPath}" worker.cjs` }, {
        toolCallId: 'cancel', signal: controller.signal, messages: [],
      });
      let ready = false;
      for (let i = 0; i < 400; i++) {
        try { await access(join(directory, 'ready')); ready = true; break; } catch {}
        await delay(10);
      }
      assert.ok(ready, 'child must actually start before cancellation');
      controller.abort();
      const result = await pending as { aborted: boolean; cleanupConfirmed?: boolean };
      assert.equal(result.aborted, true);
      if (kind === 'bash' && process.platform === 'win32') {
        assert.equal(result.cleanupConfirmed, true);
        assert.equal(tool.outcomeUnknown!(result), false);
        assert.equal(tool.isError!(result), false);
      } else assert.equal(tool.outcomeUnknown!(result), true);
      await writeFile(join(directory, 'go'), 'yes');
      await delay(1400);
      await assert.rejects(access(join(directory, 'late')));
    } finally {
      controller.abort();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
