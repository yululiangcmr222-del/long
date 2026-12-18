import { spawn, type ChildProcess } from 'node:child_process';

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
