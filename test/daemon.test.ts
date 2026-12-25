import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { ensureLocalDaemon, readDaemonInfo, stopLocalDaemon } from '../packages/host/src/daemon.ts';

async function waitForInfo(dataDir: string, child: ChildProcess, stderr: () => string, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await readDaemonInfo(dataDir);
    if (info) return info;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`daemon exited (${child.exitCode ?? child.signalCode})\n${stderr()}`);
    await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
  }
  throw new Error(`daemon did not publish its manifest\n${stderr()}`);
}

test('Long server daemon publishes a manifest, authenticates local clients, and shows the same-origin browser UI', { timeout: 30000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'long-daemon-'));
  const child = spawn(process.execPath, ['apps/server/src/main.ts'], {
    env: { ...process.env, HARNESS_MODE: 'demo', HARNESS_DATA_DIR: dataDir, PORT: '0', LONG_DAEMON_NO_DOTENV: '1' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });
  const info = await waitForInfo(dataDir, child, () => stderr);
  assert.ok(info.port > 0);
  const origin = `http://127.0.0.1:${info.port}`;
  const denied = await fetch(`${origin}/api/info`);
  assert.equal(denied.status, 403);
  const authorized = await fetch(`${origin}/api/info`, { headers: { 'x-long-client': info.token } });
  assert.equal(authorized.status, 200);
  assert.equal((await authorized.json() as { mode: string }).mode, 'demo');
  const browser = await fetch(`${origin}/api/info`, {
    headers: { origin, 'sec-fetch-site': 'same-origin' },
  });
  assert.equal(browser.status, 200);
  const crossSite = await fetch(`${origin}/api/info`, {
    headers: { origin: 'https://example.invalid', 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(crossSite.status, 403);
  const stopped = await stopLocalDaemon(dataDir);
  assert.deepEqual(stopped, { running: true, stopped: true });
  await new Promise<void>((resolveExit) => {
    if (child.exitCode !== null) { resolveExit(); return; }
    child.once('exit', () => resolveExit());
  });
  assert.equal(child.exitCode, 0);
  assert.equal(await readDaemonInfo(dataDir), undefined);
});

test('ensureLocalDaemon starts one detached daemon and later clients attach to the same process', { timeout: 30000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'long-daemon-attach-'));
  t.after(async () => {
    await stopLocalDaemon(dataDir).catch(() => undefined);
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });
  const first = await ensureLocalDaemon({
    entry: resolve('apps/server/src/main.ts'),
    dataDir,
    port: 0,
    env: { HARNESS_MODE: 'demo' },
  });
  assert.ok(first.port > 0);
  const second = await ensureLocalDaemon({
    entry: resolve('apps/server/src/main.ts'),
    dataDir,
    port: 3210,
    env: { HARNESS_MODE: 'demo' },
  });
  assert.deepEqual(second, first);
  const stopped = await stopLocalDaemon(dataDir);
  assert.deepEqual(stopped, { running: true, stopped: true });
  assert.equal(await readDaemonInfo(dataDir), undefined);
});
