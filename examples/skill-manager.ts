import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { loadSkills, skillSettings, type SkillIssue } from './skills.ts';
import { setTimeout as delay } from 'node:timers/promises';
const exec = promisify(execFile);
const sourcePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
export class SkillManager {
  private pending = Promise.resolve();
  async list(root: string) {
    let settings;
    try { settings = await skillSettings(root); }
    catch (error) {
      const issues: SkillIssue[] = [{ path: join(root, '.packages.json'), message: `Registry damaged; back up and repair this file before changing packages. ${error instanceof Error ? error.message : String(error)}` }];
      const skills = await loadSkills(root, join(root, '.no-project'), true, { settings: { packages: [], disabled: [] }, issues });
      return { root, packages: [], disabled: [], skills, issues, registryError: true };
    }
    // Read disabled skills too, without mutating the registry.
    const issues: SkillIssue[] = [];
    const skills = await loadSkills(root, join(root, '.no-project'), true, { issues });
    return { root, ...settings, skills, issues };
  }
  async content(root: string, name: string) {
    const skill = (await this.list(root)).skills.find(item => item.name === name);
    if (!skill) throw new Error('Skill not found');
    const content = await readFile(skill.path, 'utf8');
    if (Buffer.byteLength(content) > 40960) throw new Error('Skill exceeds 40 KiB');
    return { ...skill, content };
  }
  mutate(root: string, action: string, source: string, name?: string, contexts: { user: string; workspace: string }[] = []): Promise<void> {
    const next = this.pending.then(() => this.lockedChange(root, action, source, name, contexts));
    this.pending = next.catch(() => {});
    return next;
  }
  private async lockedChange(root: string, action: string, source: string, name: string | undefined, contexts: { user: string; workspace: string }[]) {
    // One per-user transaction lock coordinates shared global/project roots without writing into unrelated workspaces.
    const lockDirectory = join(homedir(), '.long', 'locks');
    await mkdir(lockDirectory, { recursive: true });
    const path = join(lockDirectory, 'skills.lock');
    const deadline = Date.now() + 5000;
    let handle: Awaited<ReturnType<typeof open>>;
    for (;;) {
      try { handle = await open(path, 'wx', 0o600); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (Date.now() >= deadline) throw new Error(`Skill directory is busy: ${path}. Retry later. If the owner crashed, stop all Long instances before removing this lock.`);
        await delay(50);
      }
    }
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      await this.change(root, action, source, name, contexts);
    } finally {
      try { await handle.close(); }
      finally { await rm(path, { force: true }); }
    }
  }
  private async change(root: string, action: string, source: string, name: string | undefined, contexts: { user: string; workspace: string }[]) {
    const settings = await skillSettings(root);
    await mkdir(root, { recursive: true });
    let candidate: string | undefined;
    let committed = false;
    try {
    if (action === 'enable-package' || action === 'disable-package') {
      const pkg = settings.packages.find(item => item.source === source);
      if (!pkg) throw new Error('Package is not installed');
      pkg.disabled = action === 'disable-package';
    } else if (action === 'enable' || action === 'disable') {
      if (!name || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error('Invalid skill name');
      settings.disabled = settings.disabled.filter(value => value !== name);
      if (action === 'disable') settings.disabled.push(name);
    } else if (action === 'remove') {
      if (!settings.packages.some(pkg => pkg.source === source)) throw new Error('Package is not installed');
      settings.packages = settings.packages.filter(pkg => pkg.source !== source);
      // Retain files used by active runs; only unregister the package.
    } else if (action === 'install' || action === 'update') {
      if (!sourcePattern.test(source)) throw new Error('Use a GitHub owner/repository, for example obra/superpowers');
      const existing = settings.packages.find(item => item.source === source);
      if (action === 'update' && !existing) throw new Error('Package is not installed');
      const packages = join(root, '.packages');
      await mkdir(packages, { recursive: true });
      const directory = randomUUID();
      const stage = await mkdtemp(join(packages, '.staging-'));
      try {
        // No shell, hooks, checkout filters or local/file protocols from user Git config.
        const env = { ...process.env, GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' };
        await exec('git', ['-c', 'core.hooksPath=', 'clone', '--depth', '1', '--', `https://github.com/${source}.git`, stage], { env, timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true });
        const issues: SkillIssue[] = [];
        const skills = await loadSkills(join(stage, 'skills'), join(stage, '.no-project'), true, { repository: stage, issues });
        if (!name && action === 'install' && issues.length) throw new Error(issues.map(issue => issue.message).join('\n'));
        if (!skills.length) throw new Error(`No valid skills found under skills/<name>/SKILL.md. ${issues.map(issue => issue.message).join('; ')}`);
        if (name && !skills.some(skill => skill.name === name)) throw new Error(`Skill not found: ${name}`);
        const { stdout } = await exec('git', ['-C', stage, 'rev-parse', 'HEAD'], { timeout: 10000, windowsHide: true });
        const names = name ? [...new Set([...(existing?.names ?? []), name])] : (action === 'update' && existing ? existing.names : skills.map(skill => skill.name));
        if (!names.every(n => skills.some(skill => skill.name === n))) throw new Error(`A selected skill is missing or invalid; update cancelled. ${issues.map(issue => issue.message).join('; ')}`);
        if (settings.packages.some(p => p.source !== source && p.names.some(n => names.includes(n)))) throw new Error('Another installed package already provides a skill with this name');
        const occupied = await loadSkills(root, join(root, '.no-project'), true, { settings: { ...settings, packages: settings.packages.filter(pkg => pkg.source !== source) } });
        if (occupied.some(skill => names.includes(skill.name))) throw new Error('A local skill already uses an installed name; installation cancelled');
        candidate = join(packages, directory);
        await rename(stage, candidate);
        settings.packages = [...settings.packages.filter(item => item.source !== source), { source, revision: stdout.trim(), directory, names, ...(existing?.disabled !== undefined ? { disabled: existing.disabled } : {}), paths: Object.fromEntries(names.map(n => {
          const skill = skills.find(skill => skill.name === n)!;
          const path = relative(join(stage, 'skills'), dirname(skill.path));
          if (!path || path.includes(sep) || path.startsWith('.')) throw new Error(`Selected skill must be a direct child of skills/: ${n}`);
          return [n, basename(path)];
        })) }];
        await loadSkills(root, join(root, '.no-project'), true, { settings });
        // Keep old revisions: active runs may still reference their resource paths.
      } finally { await rm(stage, { recursive: true, force: true }); }
    } else throw new Error('Unknown skill operation');
    if (action === 'install' || action === 'update' || action === 'enable' || action === 'enable-package') {
      for (const context of contexts) {
        try { await loadSkills(context.user, context.workspace, false, { settings, settingsRoot: root }); }
        catch (error) { throw new Error(`Workspace ${context.workspace}: ${error instanceof Error ? error.message : String(error)}`); }
      }
    }
    const temporary = join(root, `.packages-${randomUUID()}.tmp`);
    try { await writeFile(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 }); await rename(temporary, join(root, '.packages.json')); committed = true; }
    finally { await rm(temporary, { force: true }); }
    } finally { if (candidate && !committed) await rm(candidate, { recursive: true, force: true }); }
  }
}
export async function searchSkills(query: string) {
  if (!query.trim() || query.length > 100) throw new Error('Search must contain 1–100 characters');
  const response = await fetch(`https://skills.sh/api/search?q=${encodeURIComponent(query)}&limit=20`, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!response.ok) throw new Error(`Skill search failed: HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > 1000000) throw new Error('Skill search response too large');
  const value = JSON.parse(text);
  if (!Array.isArray(value.skills)) throw new Error('Invalid skill search response');
  return value.skills.filter((item: any) => typeof item.source === 'string' && sourcePattern.test(item.source) && typeof item.skillId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(item.skillId)).slice(0, 20).map((item: any) => ({ source: item.source, name: item.skillId, installs: Number.isFinite(item.installs) ? item.installs : 0 }));
}
