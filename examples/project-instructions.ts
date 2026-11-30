import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

export interface ProjectInstructions {
  path: string;
  content: string;
}

/** Root-only project instructions. Missing is optional; invalid/unreadable is explicit. */
export async function loadProjectInstructions(workspace: string, maxBytes = 32 * 1024): Promise<ProjectInstructions | undefined> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid instruction size limit.');
  const root = await realpath(workspace);
  let path: string | undefined;
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const candidate = join(root, name);
    try {
      await lstat(candidate);
      path = candidate;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (!path) return undefined;
  // An existing but invalid preferred file must not silently fall back.
  const target = await realpath(path);
  const rel = relative(root, target);
  if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw new Error('Project instructions must remain inside the workspace.');
  }
  const file = await open(target, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Project instructions must be a regular file.');
    if (info.size > maxBytes) throw new Error(`Project instructions exceeds ${maxBytes} bytes; shorten it before running.`);
    // Bound the read even if the file grows after stat.
    const buffer = Buffer.alloc(maxBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await file.read(buffer, total, buffer.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > maxBytes) throw new Error(`Project instructions exceeds ${maxBytes} bytes; shorten it before running.`);
    return { path, content: buffer.subarray(0, total).toString('utf8') };
  } finally {
    await file.close();
  }
}
