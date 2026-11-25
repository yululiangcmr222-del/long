import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

export async function saveUpload(root: string, name: unknown, encoded: unknown): Promise<string> {
  if (typeof name !== 'string' || !name || name.length > 200 || /[\x00-\x1f<>:"/\\|?*]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error('无效文件名。');
  if (typeof encoded !== 'string' || !encoded || encoded.length > 28_000_000 || encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded)) throw new Error('无效文件内容。');
  const data = Buffer.from(encoded, 'base64');
  if (data.toString('base64') !== encoded || !data.length || data.length > 20 * 1024 * 1024) throw new Error('文件必须在 20 MiB 以内且不能为空。');
  const directory = await mkdtemp(join(root, '.long-upload-'));
  try {
    const path = join(directory, name);
    await writeFile(path, data, { flag: 'wx' });
    return path;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
