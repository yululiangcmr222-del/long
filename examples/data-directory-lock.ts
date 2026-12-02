import { mkdirSync, realpathSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/** Stale locks require manual removal; guessing process ownership can admit two writers. */
export function lockDataDirectory(directory: string): () => void {
  mkdirSync(directory, { recursive: true });
  const path = join(realpathSync(directory), 'server.lock');
  try {
    writeFileSync(path, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    throw new Error(`无法独占数据目录。请确认没有其他 Long 服务使用此目录；若上次异常退出，请确认进程已停止后手动删除 ${path}。`, { cause: error });
  }
  let released = false;
  return () => {
    if (released) return;
    unlinkSync(path);
    released = true;
  };
}
