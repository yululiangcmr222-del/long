import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, open, readdir, rename, utimes, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { localizedError } from './server-locale.ts';

export const ATTACHMENT_ID = /^[a-f0-9]{64}$/;
export const MAX_MESSAGE_ATTACHMENTS = 4;
const MAX_SESSION_ATTACHMENTS = 64;
const MAX_SESSION_ATTACHMENT_BYTES = 256 * 1024 * 1024;
export const ATTACHMENT_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export interface SessionAttachment { id: string; name: string; size: number }

async function directory(path: string, create: boolean): Promise<void> {
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error?.code !== 'EEXIST') throw error;
  });
  if (!(await lstat(path)).isDirectory()) throw localizedError('server.attachmentMissing');
}

// Caller serializes this with chat admission, persistence and session deletion.
async function attachmentEntries(sessionDir: string): Promise<{ path: string; names: string[] } | undefined> {
  const path = join(sessionDir, 'attachments');
  try {
    await directory(sessionDir, false);
    await directory(path, false);
    return { path, names: await readdir(path) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Only unreferenced entries (or abandoned staging directories) may expire. */
export async function expireAttachmentDrafts(sessionDir: string, referenced: ReadonlySet<string>, now = Date.now()): Promise<void> {
  const entries = await attachmentEntries(sessionDir);
  if (!entries) return;
  for (const name of entries.names) {
    if (referenced.has(name) || (!ATTACHMENT_ID.test(name) && !name.startsWith('.pending-'))) continue;
    const path = join(entries.path, name);
    const stat = await lstat(path);
    if (stat.isDirectory() && stat.mtimeMs <= now - ATTACHMENT_DRAFT_TTL_MS) await rm(path, { recursive: true, force: true });
  }
}

export async function saveUploadMetadata(sessionDir: string, name: unknown, encoded: unknown): Promise<SessionAttachment> {
  if (typeof name !== 'string' || !name || name.length > 200 || /[\x00-\x1f<>:"/\\|?*]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw localizedError('server.fileName');
  if (typeof encoded !== 'string' || !encoded || encoded.length > 28_000_000 || encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded)) throw localizedError('server.fileContent');
  const data = Buffer.from(encoded, 'base64');
  if (data.toString('base64') !== encoded || !data.length || data.length > 20 * 1024 * 1024) throw localizedError('server.fileSize');
  // Retrying a send reuses the exact same bytes and name, scoped to this session.
  const id = createHash('sha256').update(name).update('\0').update(data).digest('hex');
  await directory(sessionDir, true);
  const root = join(sessionDir, 'attachments');
  await directory(root, true);
  const entry = join(root, id);
  const saved = await sessionAttachment(sessionDir, id);
  if (saved?.name === name && saved.size === data.length) {
    // Give a retry a fresh full window before the next chat submission.
    const now = new Date();
    await utimes(entry, now, now);
    return { id, name, size: data.length };
  }
  const names = (await readdir(root)).filter(name => ATTACHMENT_ID.test(name));
  if (names.length >= MAX_SESSION_ATTACHMENTS) throw localizedError('server.attachmentQuota');
  let total = data.length;
  for (const name of names) {
    const attachment = await sessionAttachment(sessionDir, name);
    if (attachment) total += attachment.size;
    if (total > MAX_SESSION_ATTACHMENT_BYTES) throw localizedError('server.attachmentQuota');
  }
  const stage = await mkdtemp(join(root, '.pending-'));
  try {
    await writeFile(join(stage, name), data, { flag: 'wx', mode: 0o600 });
    try {
      await rename(stage, entry);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      const concurrent = await sessionAttachment(sessionDir, id);
      if (!concurrent || concurrent.name !== name || concurrent.size !== data.length) throw error;
    }
    return { id, name, size: data.length };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** Legacy workspace upload API. Keep its .long-upload-* behavior for old callers. */
export async function saveUpload(root: string, name: unknown, encoded: unknown): Promise<string> {
  if (typeof name !== 'string' || !name || name.length > 200 || /[\x00-\x1f<>:"/\\|?*]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw localizedError('server.fileName');
  if (typeof encoded !== 'string' || !encoded || encoded.length > 28_000_000 || encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded)) throw localizedError('server.fileContent');
  const data = Buffer.from(encoded, 'base64');
  if (data.toString('base64') !== encoded || !data.length || data.length > 20 * 1024 * 1024) throw localizedError('server.fileSize');
  const directory = await mkdtemp(join(root, '.long-upload-'));
  try {
    const path = join(directory, name);
    await writeFile(path, data, { flag: 'wx', mode: 0o600 });
    return path;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function sessionAttachment(sessionDir: string, id: string): Promise<(SessionAttachment & {path: string}) | undefined> {
  if (!ATTACHMENT_ID.test(id)) return undefined;
  try {
    const root = join(sessionDir, 'attachments');
    const entry = join(root, id);
    for (const dir of [sessionDir, root, entry]) if (!(await lstat(dir)).isDirectory()) return undefined;
    const names = await readdir(entry);
    if (names.length !== 1) return undefined;
    const name = names[0]!;
    const path = join(entry, name);
    const stat = await lstat(path);
    if (!stat.isFile() || !stat.size || stat.size > 20 * 1024 * 1024) return undefined;
    return { id, name, size: stat.size, path };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function readAttachmentText(sessionDir: string, id: string, offset: number, limit: number) {
  const attachment = await sessionAttachment(sessionDir, id);
  if (!attachment) throw localizedError('server.attachmentMissing');
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > attachment.size || !Number.isSafeInteger(limit) || limit < 4 || limit > 8192) throw localizedError('server.attachmentRange');
  const file = await open(attachment.path, 'r');
  try {
    const buffer = Buffer.alloc(limit + 1);
    const {bytesRead} = await file.read(buffer, 0, buffer.length, offset);
    let end = Math.min(bytesRead, limit);
    // Never split a UTF-8 codepoint. Continue using the returned byte offset.
    if (bytesRead > limit) while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end--;
    if (end === 0 && offset < attachment.size) throw localizedError('server.attachmentText');
    let text: string;
    try { text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(buffer.subarray(0, end)); }
    catch { throw localizedError('server.attachmentText'); }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw localizedError('server.attachmentText');
    return { name: attachment.name, text, offset, size: attachment.size,
      ...(offset + end < attachment.size && end > 0 ? { nextOffset: offset + end } : {}) };
  } finally { await file.close(); }
}
