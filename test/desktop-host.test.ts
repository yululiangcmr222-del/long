import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

test('desktop host runs separately from the Electron shell and requires the per-launch token', { timeout: 20000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'long-desktop-host-'));
  const workspace = join(dataDir, 'workspace');
  await mkdir(workspace, { recursive: true });
  const child = fork(resolve('apps/desktop/host.mjs'), [], {
    env: { ...process.env, HARNESS_MODE: 'demo', HARNESS_DATA_DIR: dataDir },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await rm(dataDir, { recursive: true, force: true });
  });
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr += chunk; });
  const token = randomUUID();
  const port = await new Promise<number>((resolvePort, reject) => {
    child.on('message', message => {
      const value = message as { type?: string; port?: unknown; message?: unknown };
      if (value.type === 'ready' && Number.isInteger(value.port)) resolvePort(value.port as number);
      else if (value.type === 'startup-error') reject(new Error(String(value.message ?? 'startup failed')));
    });
    child.once('exit', (code, signal) => reject(new Error(`host exited early (${code ?? signal ?? stderr})`)));
    child.send({ type: 'start', workspace, webRoot: resolve('web-dist'), token, locale: 'en' });
  });
  const origin = `http://127.0.0.1:${port}`;
  const denied = await fetch(`${origin}/api/info`);
  assert.equal(denied.status, 403);
  const response = await fetch(`${origin}/api/info`, { headers: { 'x-long-client': token } });
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { mode: string }).mode, 'demo');
  const exited = once(child, 'exit');
  child.send({ type: 'shutdown' });
  const [code] = await exited;
  assert.equal(code, 0);
});
