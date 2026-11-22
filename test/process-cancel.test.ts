import assert from 'node:assert/strict';
import { mkdtemp, writeFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createAtomicTools } from '@long/coding-agent';
import { createCodeTool } from '@long/coding-agent';

for (const kind of ['shell', 'run_js']) {
  test(`${kind} cancellation stops delayed writes`, { timeout: 15000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'long-cancel-'));
    const controller = new AbortController();
    const code = `require('node:fs').writeFileSync('ready', 'yes'); setTimeout(() => require('node:fs').writeFileSync('late', 'bad'), 1200);`;
    try {
      await writeFile(join(directory, 'worker.cjs'), code);
      const tool = kind === 'run_js' ? createCodeTool({ cwd: directory }) :
        createAtomicTools({ workspace: directory }).find((tool) => tool.name === 'shell')!;
      const pending = tool.execute(kind === 'run_js' ? { code: `${code}\nawait new Promise(r => setTimeout(r, 10000));` } :
        { command: `"${process.execPath}" worker.cjs` }, {
        toolCallId: 'cancel', signal: controller.signal, messages: [],
      });
      let ready = false;
      for (let i = 0; i < 200; i++) {
        try { await access(join(directory, 'ready')); ready = true; break; } catch {}
        await delay(10);
      }
      assert.ok(ready, 'child must actually start before cancellation');
      controller.abort();
      const result = await pending as { aborted: boolean };
      assert.equal(result.aborted, true);
      await delay(1400);
      await assert.rejects(access(join(directory, 'late')));
    } finally {
      controller.abort();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
