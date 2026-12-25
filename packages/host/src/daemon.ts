import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DAEMON_INFO_FILE = 'daemon.json';
export const DAEMON_PROTOCOL_VERSION = 1;

export interface LocalDaemonInfo {
  version: typeof DAEMON_PROTOCOL_VERSION;
  pid: number;
  port: number;
  token: string;
  startedAt: string;
}

export function defaultDataDirectory(): string {
  return process.env.HARNESS_DATA_DIR ?? join(homedir(), '.harness-chat');
}

export function daemonInfoPath(dataDir = defaultDataDirectory()): string {
  return join(dataDir, DAEMON_INFO_FILE);
}

export function newDaemonToken(): string {
  return randomBytes(32).toString('hex');
}

export async function readDaemonInfo(dataDir = defaultDataDirectory()): Promise<LocalDaemonInfo | undefined> {
  try {
    const value = JSON.parse(await readFile(daemonInfoPath(dataDir), 'utf8')) as Partial<LocalDaemonInfo>;
    if (value.version !== DAEMON_PROTOCOL_VERSION
      || !Number.isSafeInteger(value.pid) || (value.pid ?? 0) < 1
      || !Number.isSafeInteger(value.port) || (value.port ?? 0) < 1 || (value.port ?? 0) > 65535
      || typeof value.token !== 'string' || value.token.length < 16
      || typeof value.startedAt !== 'string') return undefined;
    return value as LocalDaemonInfo;
  } catch {
    return undefined;
  }
}

export async function writeDaemonInfo(info: LocalDaemonInfo, dataDir = defaultDataDirectory()): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const target = daemonInfoPath(dataDir);
  const temporary = `${target}.${info.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(info), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function removeDaemonInfo(info: LocalDaemonInfo, dataDir = defaultDataDirectory()): Promise<void> {
  const current = await readDaemonInfo(dataDir);
  if (current?.pid === info.pid && current.token === info.token) await rm(daemonInfoPath(dataDir), { force: true });
}

export async function probeDaemon(info: LocalDaemonInfo, timeoutMs = 1500): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/info`, {
      headers: { 'x-long-client': info.token }, signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const value = await response.json() as { mode?: unknown; model?: unknown };
    return typeof value.mode === 'string' && typeof value.model === 'string';
  } catch {
    return false;
  }
}

export interface EnsureLocalDaemonOptions {
  /** Absolute path to the daemon entry script. */
  entry: string;
  dataDir?: string;
  port?: number;
  /** Extra environment for the daemon process, such as LONG_WEB_ROOT. */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/**
 * Attach to the one local daemon for this data directory, starting a detached
 * one when no healthy instance exists. The child is intentionally unreferenced:
 * it must outlive the CLI or desktop window that started it.
 */
export async function ensureLocalDaemon(options: EnsureLocalDaemonOptions): Promise<LocalDaemonInfo> {
  const dataDir = options.dataDir ?? defaultDataDirectory();
  const existing = await readDaemonInfo(dataDir);
  if (existing && await probeDaemon(existing)) return existing;

  const timeoutMs = options.timeoutMs ?? 15000;
  const env: NodeJS.ProcessEnv = {
    ...process.env, ...options.env,
    PORT: String(options.port ?? 3210),
    HARNESS_DATA_DIR: dataDir,
    LONG_DAEMON_NO_DOTENV: '1',
  };
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  const child = spawn(process.execPath, [options.entry], {
    env, detached: true, stdio: 'ignore', windowsHide: true,
  });
  let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  let spawnError: Error | undefined;
  child.once('error', error => { spawnError = error; });
  child.once('exit', (code, signal) => { exit = { code, signal }; });
  child.unref();

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const info = await readDaemonInfo(dataDir);
    if (info && await probeDaemon(info, Math.min(1000, Math.max(50, deadline - Date.now())))) return info;
    if (spawnError) throw spawnError;
    if (exit) {
      // A racing starter may have won the data-directory lock and written a
      // fresh manifest just after our child exited; watch briefly for it.
      const grace = Date.now() + 1500;
      while (Date.now() < grace) {
        const winner = await readDaemonInfo(dataDir);
        if (winner && await probeDaemon(winner)) return winner;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error(`Long local daemon exited during startup (${exit.code ?? exit.signal ?? 'unknown'})`);
    }
    if (Date.now() >= deadline) throw new Error(`Long local daemon did not start on port ${env.PORT ?? '3210'}`);
  }
}

function processRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export interface StopLocalDaemonResult {
  running: boolean;
  stopped: boolean;
}

/** Ask the daemon found in this data directory to save and exit through its authenticated local endpoint. */
export async function stopLocalDaemon(dataDir = defaultDataDirectory(), timeoutMs = 15000): Promise<StopLocalDaemonResult> {
  const info = await readDaemonInfo(dataDir);
  if (!info || !await probeDaemon(info)) return { running: false, stopped: false };
  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/daemon/shutdown`, {
      method: 'POST', headers: { 'x-long-client': info.token }, signal: AbortSignal.timeout(3000),
    });
    await response.body?.cancel();
    if (!response.ok) return { running: true, stopped: false };
  } catch {
    return { running: true, stopped: false };
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (!processRunning(info.pid)) return { running: true, stopped: true };
  }
  return { running: true, stopped: false };
}
