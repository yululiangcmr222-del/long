import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WIN_JOB_HELPER_SOURCE } from './win-job-helper.ts';

/** Bound pipe draining after exit or a termination request, not command runtime. */
export function watchProcessClose(child: ChildProcess, onUnconfirmed: () => void): { arm: () => void; dispose: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    timer ??= setTimeout(() => {
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      onUnconfirmed();
    }, 5000);
  };
  // exit means the process ended; close is the stronger signal that stdio has
  // also drained. Keep exit as the fallback for descendants holding pipes.
  child.once('exit', arm);
  return {
    arm,
    dispose() {
      clearTimeout(timer);
      child.removeListener('exit', arm);
    },
  };
}

/** POSIX children must be spawned with detached:true to own a process group.
 * This is best-effort tree termination, not containment of escaped descendants.
 */
export function killProcessTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    // Do not block the event loop while taskkill traverses the process tree.
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true, stdio: 'ignore',
    });
    const fallback = () => { try { process.kill(pid, 'SIGKILL'); } catch {} };
    const timer = setTimeout(() => { killer.kill(); fallback(); }, 5000);
    killer.on('error', () => { clearTimeout(timer); fallback(); });
    killer.on('close', (code) => { clearTimeout(timer); if (code !== 0) fallback(); });
    return;
  }
  try { process.kill(-pid, 'SIGKILL'); } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ }
  }
}

export type ProcessCleanupState = 'confirmed' | 'unconfirmed';

export interface ShellLaunch {
  child: ChildProcess;
  /**
   * Resolves true once the command has been admitted to run, or false if the
   * child exited (or was disposed) before it could start. A tool deadline
   * must start from this signal so Windows guard startup is not charged to
   * the user's command.
   */
  ready: Promise<boolean>;
  /** Ask the owning guard to stop the command and every process it started. */
  terminate(): void;
  /**
   * Only meaningful after a termination request:
   * confirmed   — cleanup proof accepted (Windows Job: no active processes;
   *               the marker is written before the helper exits);
   * unconfirmed — no proof is available (POSIX, legacy Windows and failed job
   *               assignment). The caller must retain outcomeUnknown.
   */
  cleanupState(): ProcessCleanupState;
  dispose(): void;
}

const POWERSHELL_BOOTSTRAP = 'Add-Type -TypeDefinition $env:LONG_WIN_JOB_SOURCE -Language CSharp; exit ([LongWinJob]::Run())';

function windowsPowerShell(): string | undefined {
  const root = process.env['SystemRoot'] ?? process.env['windir'];
  if (root === undefined) return undefined;
  const candidate = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return existsSync(candidate) ? candidate : undefined;
}

/**
 * Start a bash command. With `guard` on Windows, a Job Object owns bash and
 * every descendant; a gated stdin keeps bash from forking before the job is
 * assigned. The Job confirms cleanup through the per-command marker file and
 * is released without KILL_ON_JOB_CLOSE when a command finishes normally, so
 * background work started by successful commands can outlive the shell.
 *
 * Guarded Windows commands pay for one PowerShell start-up. Callers can skip
 * the guard when no timeout deadline exists and keep the pre-existing path.
 */
export function launchShellCommand(
  bash: string,
  command: string,
  options: { cwd: string; confirmationFile: string; guard: boolean },
): ShellLaunch {
  if (process.platform === 'win32' && options.guard) {
    const powershell = windowsPowerShell();
    if (powershell !== undefined) {
      let child: ChildProcess | undefined;
      try {
        child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', POWERSHELL_BOOTSTRAP], {
          cwd: options.cwd,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {
            ...process.env,
            LONG_WIN_JOB_SOURCE: WIN_JOB_HELPER_SOURCE,
            LONG_WIN_JOB_BASH: bash,
            LONG_WIN_JOB_STATUS: options.confirmationFile,
            LONG_WIN_JOB_READY: `${options.confirmationFile}.ready`,
            LONG_WIN_JOB_COMMAND: command,
          },
        });
      } catch { child = undefined; }
      if (child !== undefined) {
        // PowerShell may have already exited when a deadline races start-up.
        child.stdin?.on('error', () => {});
        let requested = false;
        let readySettled = false;
        let readyPoll: NodeJS.Timeout | undefined;
        let resolveReady!: (started: boolean) => void;
        const ready = new Promise<boolean>((resolve) => { resolveReady = resolve; });
        const readyFile = `${options.confirmationFile}.ready`;
        const settleReady = (started: boolean): void => {
          if (readySettled) return;
          readySettled = true;
          if (readyPoll !== undefined) {
            clearInterval(readyPoll);
            readyPoll = undefined;
          }
          child?.removeListener('exit', onExitBeforeReady);
          resolveReady(started);
        };
        const onExitBeforeReady = (): void => settleReady(false);
        readyPoll = setInterval(() => {
          if (readySettled) return;
          try {
            if (existsSync(readyFile)) { settleReady(true); return; }
          } catch { /* The helper writes the marker after this directory exists. */ }
          if (child?.exitCode !== null) settleReady(false);
        }, 10);
        readyPoll.unref();
        child.once('exit', onExitBeforeReady);
        return {
          child,
          ready,
          terminate() {
            if (requested) return;
            requested = true;
            try { child?.stdin?.write('terminate\n'); } catch { /* The close handler observes the result. */ }
          },
          cleanupState() {
            try {
              return readFileSync(options.confirmationFile, 'utf8').includes('confirmed') ? 'confirmed' : 'unconfirmed';
            } catch { return 'unconfirmed'; }
          },
          dispose() { settleReady(false); },
        };
      }
    }
  }

  const child = spawn(bash, ['-c', command], {
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: options.cwd,
    windowsHide: true,
    detached: process.platform !== 'win32',
    env: process.env,
  });

  if (process.platform === 'win32') {
    return {
      child,
      ready: Promise.resolve(true),
      terminate() { killProcessTree(child.pid); },
      // taskkill is best-effort; it does not prove every descendant stopped.
      cleanupState() { return 'unconfirmed'; },
      dispose() {},
    };
  }

  return {
    child,
    ready: Promise.resolve(true),
    terminate() { killProcessTree(child.pid); },
    // A process-group kill cannot contain a descendant that called setsid or
    // otherwise left the group. Do not turn the parent pipe closing into a
    // stronger promise than the OS gives us.
    cleanupState() { return 'unconfirmed'; },
    dispose() {},
  };
}
