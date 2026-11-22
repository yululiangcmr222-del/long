import { open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

export interface ProjectInstructions {
  path: string;
  content: string;
}

/** Root-only project instructions. Missing is optional; invalid/unreadable is explicit. */
export async function loadProjectInstructions(workspace: string, maxBytes = 32 * 1024): Promise<ProjectInstructions | undefined> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid instruction size limit.');
  const root = await realpath(workspace);
  const path = join(root, 'AGENTS.md');
  let target: string;
  try {
    target = await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error('Cannot resolve project AGENTS.md.');
  }
  const rel = relative(root, target);
  if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw new Error('Project AGENTS.md must remain inside the workspace.');
  }
  const file = await open(target, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Project AGENTS.md must be a regular file.');
    if (info.size > maxBytes) throw new Error(`Project AGENTS.md exceeds ${maxBytes} bytes; shorten it before running.`);
    // Bound the read even if the file grows after stat.
    const buffer = Buffer.alloc(maxBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await file.read(buffer, total, buffer.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > maxBytes) throw new Error(`Project AGENTS.md exceeds ${maxBytes} bytes; shorten it before running.`);
    return { path, content: buffer.subarray(0, total).toString('utf8') };
  } finally {
    await file.close();
  }
}
