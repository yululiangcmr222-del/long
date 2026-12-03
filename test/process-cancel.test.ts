import assert from 'node:assert/strict';
import { mkdtemp, writeFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createAtomicTools } from '@long/coding-agent';
import { createCodeTool } from '@long/coding-agent';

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
      for (let i = 0; i < 200; i++) {
        try { await access(join(directory, 'ready')); ready = true; break; } catch {}
        await delay(10);
      }
      assert.ok(ready, 'child must actually start before cancellation');
      controller.abort();
      if (kind === 'bash') await assert.rejects(async () => await pending, /"aborted":true/);
      else {
        const result = await pending as { aborted: boolean };
        assert.equal(result.aborted, true);
      }
      await writeFile(join(directory, 'go'), 'yes');
      await delay(1400);
      await assert.rejects(access(join(directory, 'late')));
    } finally {
      controller.abort();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
