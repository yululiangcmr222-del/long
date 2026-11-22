import { spawn } from 'node:child_process';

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
