import { localizedError } from './server-locale.ts';
import { mkdirSync, realpathSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/** Stale locks require manual removal; guessing process ownership can admit two writers. */
export function lockDataDirectory(directory: string): () => void {
  mkdirSync(directory, { recursive: true });
  const path = join(realpathSync(directory), 'server.lock');
  try {
    writeFileSync(path, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    throw localizedError('server.dataLock', { path }, error);
  }
  let released = false;
  return () => {
    if (released) return;
    unlinkSync(path);
    released = true;
  };
}
