import { localizedError, LocalizedError } from './server-locale.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';

const run = promisify(execFile);
async function git(cwd: string, ...args: string[]): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  return (await run('git', ['-C', cwd, ...args], {env: {...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0'}, timeout: 120000, maxBuffer: 2 ** 20})).stdout;
}

export async function inGitDirectory(cwd: string): Promise<boolean> {
  let parent = cwd;
  while (!await lstat(join(parent, '.git')).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) {
    const next = dirname(parent);
    if (next === parent) return false;
    parent = next;
  }
  return true;
}

// Per-checkout Git metadata survives branch switches but not worktree removal.
export async function checkoutIdentity(cwd: string, register = false): Promise<string | undefined> {
  if (!await inGitDirectory(cwd)) return undefined;
  const admin = (await git(cwd, 'rev-parse', '--absolute-git-dir')).trimEnd();
  const marker = join(admin, 'long-checkout-id');
  if (register) {
    try { await writeFile(marker, randomUUID(), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const id = await readFile(marker, 'utf8');
  if (!/^[0-9a-f-]{36}$/.test(id)) throw localizedError('server.treeId');
  return id;
}

export class CheckoutChanged extends LocalizedError {
  constructor() { super('server.treeChanged'); }
}

export async function verifyCheckout(path: string, expected: unknown) {
  if (!expected || await checkoutIdentity(path).catch(() => undefined) !== expected) throw new CheckoutChanged();
}

export async function checkoutContext(cwd: string) {
  // Plain workspaces need neither a Git process at registration nor one per refresh.
  // Check ancestors too: a project subdirectory can belong to a linked worktree.
  if (!await inGitDirectory(cwd)) throw localizedError('server.rootRequired');
  const checkoutRoot = await realpath((await git(cwd, 'rev-parse', '--show-toplevel')).trimEnd());
  const trees = await listTrees(checkoutRoot);
  const branch = (await git(cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD').catch((error: {code?:number}) => {
    if (error.code === 1) return ''; throw error;
  })).trimEnd() || null;
  return {checkoutRoot, projectRoot:await realpath(trees[0]!.path), branch};
}

export async function checkoutProjectRoot(cwd: string): Promise<string> {
  return (await checkoutContext(cwd)).projectRoot;
}

export async function listTrees(cwd: string) {
  const root = normalize((await git(cwd, 'rev-parse', '--show-toplevel')).trimEnd());
  if (relative(await realpath(cwd), root)) throw localizedError('server.rootRequired');
  const records = (await git(cwd, 'worktree', 'list', '--porcelain', '-z')).split('\0\0').filter(Boolean);
  return Promise.all(records.map(async (record, index) => {
    const fields = record.split('\0');
    const path = normalize(fields[0]!.slice('worktree '.length));
    const missing = fields.some(s => /^prunable( |$)/.test(s)) || !(await lstat(path).catch(() => null));
    return { path, branch: fields.find(s => s.startsWith('branch refs/heads/'))?.slice(18) ?? null,
      main: index === 0, missing: Boolean(missing), locked: fields.some(s => /^locked( |$)/.test(s)) };
  }));
}

export async function addTree(cwd: string, branch: string) {
  if (!branch || branch.startsWith('-') || branch === '@' || /[\x00-\x20]/.test(branch)) throw localizedError('server.branchName');
  await git(cwd, 'check-ref-format', `refs/heads/${branch}`);
  const trees = await listTrees(cwd);
  const existing = trees.find(t => t.branch === branch);
  if (existing) throw localizedError('server.branchChecked', { path: existing.path });
  const root = trees[0]!.path;
  const pool = root + '-worktrees';
  await mkdir(pool, {recursive: true});
  if (relative(pool, await realpath(pool))) throw localizedError('server.treeSymlink');
  const target = join(pool, branch.replace(/[\\/:*?"<>|\s]+/g, '-'));
  if (await lstat(target).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; return null; })) throw localizedError('server.directoryExists', { path: target });
  const refs = (await git(root,'for-each-ref','--format=%(refname)',`refs/heads/${branch}`,`refs/remotes/origin/${branch}`)).split(/\r?\n/);
  const remote = `refs/remotes/origin/${branch}`;
  if (refs.includes(`refs/heads/${branch}`)) await git(root,'worktree','add','--',target,branch);
  else await git(root,'worktree','add','-b',branch,'--',target,refs.includes(remote) ? remote : 'HEAD');
  return target;
}

export class LocalTreeChanges extends Error {
  constructor(cause:Error) { super(cause.message,{cause}); }
}

export async function removeTree(cwd: string, path: string, force: boolean, checkoutId: string) {
  const trees = await listTrees(cwd);
  const tree = trees.find(t => !relative(t.path,path));
  if (!tree || tree.main || tree.locked || tree.missing) throw localizedError('server.cannotRemove');
  const nested = trees.filter(other => {
    const rel = relative(tree.path, other.path);
    return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
  });
  if (nested.length) throw localizedError('server.nestedTree', { paths: nested.map(t => t.path).join(', ') });
  if (!force && await git(tree.path,'ls-files','--others','--ignored','--exclude-standard','--directory','-z')) {
    await verifyCheckout(tree.path,checkoutId);
    throw new LocalTreeChanges(localizedError('server.ignoredFiles'));
  }
  await verifyCheckout(tree.path, checkoutId);
  try {
    await git(cwd,'worktree','remove',...(force ? ['--force'] : []),'--',tree.path);
  } catch(error) {
    // Distinguish local edits from other Git failures without parsing localized stderr.
    if (!force && error instanceof Error && 'code' in error && error.code === 128 &&
        await git(tree.path,'status','--porcelain=v1','--untracked-files=normal','-z').catch(()=>'')) {
      await verifyCheckout(tree.path,checkoutId);
      throw new LocalTreeChanges(error);
    }
    throw error;
  }
}
