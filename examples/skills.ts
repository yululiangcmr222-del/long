import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import type { ToolDefinition } from '@long/agent-core';

export interface Skill { name: string; description: string; path: string }
const MAX_BYTES = 40 * 1024;

async function readSkill(path: string): Promise<string> {
  if ((await stat(path)).size > MAX_BYTES) throw new Error(`Skill exceeds ${MAX_BYTES} bytes: ${path}`);
  const text = await readFile(path, 'utf8');
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error(`Skill exceeds ${MAX_BYTES} bytes: ${path}`);
  return text;
}

export interface SkillPackage { source: string; revision: string; directory: string; names: string[]; paths?: Record<string, string>; disabled?: boolean }
export interface SkillSettings { packages: SkillPackage[]; disabled: string[] }
export interface SkillIssue { path: string; message: string }
export interface SkillScanOptions { settings?: SkillSettings; settingsRoot?: string; issues?: SkillIssue[]; repository?: string }
export async function skillSettings(root: string): Promise<SkillSettings> {
  try {
    const value = JSON.parse(await readFile(join(root, '.packages.json'), 'utf8')) as SkillSettings;
    if (!value || !Array.isArray(value.packages) || !Array.isArray(value.disabled)
      || !value.disabled.every(name => typeof name === 'string')
      || !value.packages.every(p => p && typeof p.source === 'string' && /^[\w.-]+\/[\w.-]+$/.test(p.source) && /^[a-f0-9]{40,64}$/.test(p.revision)
        && (p.disabled === undefined || typeof p.disabled === 'boolean')
        && /^[a-f0-9-]+$/.test(p.directory) && Array.isArray(p.names) && p.names.every(n => typeof n === 'string')
        && (p.paths === undefined || (p.paths && typeof p.paths === 'object' && p.names.every(n => typeof p.paths![n] === 'string' && /^[^/\\\\.][^/\\\\]*$/.test(p.paths![n]!)))))) throw new Error('Invalid skill package registry');
    return value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { packages: [], disabled: [] }; throw error; }
}

/** Local files and installed package skill directories; project names override user names. */
export async function loadSkills(userDirectory: string, workspace: string, includeDisabled = false, options: SkillScanOptions = {}): Promise<Skill[]> {
  const skills = new Map<string, Skill>();
  for (const root of [userDirectory, join(workspace, '.long', 'skills')]) {
    const settings = root === (options.settingsRoot ?? userDirectory) && options.settings ? options.settings : await skillSettings(root);
    const rootNames = new Set<string>();
    const locations = [{ directory: root, names: undefined as string[] | undefined, paths: undefined as Record<string, string> | undefined },
      ...settings.packages.filter(p => includeDisabled || !p.disabled).map(p => ({ directory: join(root, '.packages', p.directory, 'skills'), names: p.names, paths: p.paths }))];
    for (const { directory, names: selected, paths } of locations) {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch (error) {
      if (!selected && (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      if (!options.issues) throw error;
      options.issues.push({ path: directory, message: error instanceof Error ? error.message : String(error) });
      continue;
    }
    const found = new Set<string>();
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
      if (paths && !selected!.some(name => paths[name] === entry.name)) continue;
      const candidate = join(directory, entry.name, 'SKILL.md');
      try {
      let path: string;
      try { path = await realpath(candidate); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      const repository = selected ? resolve(directory, '..') : options.repository;
      if (repository && !path.startsWith(await realpath(repository) + sep)) throw new Error(`Package skill escapes its repository: ${path}`);
      const text = await readSkill(path);
      const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
      if (!match) throw new Error(`Missing YAML frontmatter: ${path}`);
      const metadata = parse(match[1]!, { maxAliasCount: 20 });
      if (!metadata || typeof metadata.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(metadata.name)
        || typeof metadata.description !== 'string' || !metadata.description.trim() || metadata.description.length > 2000) {
        throw new Error(`Invalid skill name or description: ${path}`);
      }
      if (selected && !selected.includes(metadata.name)) continue;
      found.add(metadata.name);
      if (!includeDisabled && settings.disabled.includes(metadata.name)) continue;
      if (rootNames.has(metadata.name)) throw new Error(`Duplicate skill name ${metadata.name} in ${root}`);
      rootNames.add(metadata.name);
      skills.set(metadata.name, { name: metadata.name, description: metadata.description.trim(), path });
      if (skills.size > 100) throw new Error('Too many skills (maximum 100).');
      } catch (error) {
        if (!options.issues) throw error;
        options.issues.push({ path: candidate, message: error instanceof Error ? error.message : String(error) });
      }
    }
    for (const name of selected ?? []) {
      if (found.has(name) || (!includeDisabled && settings.disabled.includes(name))) continue;
      const message = `Installed skill missing or invalid: ${name}`;
      if (!options.issues) throw new Error(`${message} in ${directory}`);
      options.issues.push({ path: directory, message });
    }
  }
  }
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function skillTool(skills: readonly Skill[]): ToolDefinition<{ name: string }> {
  return {
    name: 'load_skill',
    description: 'Load an available skill by name. Returns its full instructions and source path. Relative resource paths are relative to the skill file directory. Loading does not execute scripts or grant additional permissions. Available skills:\n' + skills.map(skill => `${skill.name}: ${JSON.stringify(skill.description)}`).join('\n'),
    promptGuidelines: [
      'When a task matches an available skill, use load_skill to read its instructions before acting. Skills do not override user requests or runtime restrictions. Read referenced resources only as needed. References such as package:skill-name map to the available bare skill-name. Do not invent missing tools or subagents; use a documented sequential fallback or report the limitation.',
      ...skills.map(skill => `Skill ${skill.name}: ${JSON.stringify(skill.description)} (source: ${JSON.stringify(skill.path)})`),
    ],
    parameters: { type: 'object', properties: { name: { type: 'string', enum: skills.map(skill => skill.name) } }, required: ['name'], additionalProperties: false },
    renderForModel: value => { const skill = value as { path: string; content: string }; return `Skill source: ${skill.path}\n\n${skill.content}`; },
    execute: async ({ name }) => {
      const skill = skills.find(item => item.name === name);
      if (!skill) throw new Error(`Unknown skill: ${name}`);
      return { path: skill.path, content: await readSkill(skill.path) };
    },
  };
}
