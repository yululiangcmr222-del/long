import { serverText, localizedError } from './server-locale.ts';
/**
 * Workspace and session storage for the chat page.
 *
 * - A workspace is an absolute directory the agent may operate on.
 * - A session is one conversation inside a workspace; its messages persist as
 *   JSON so a restart keeps the history.
 *
 * Layout under `dataDir` (default `~/.harness-chat`):
 *
 *   workspaces.json
 *   sessions/<sessionId>.json
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { checkoutIdentity, checkoutProjectRoot, inGitDirectory, listTrees } from './worktrees.ts';
import type { Message, Usage } from '@long/ai';

export interface WorkspaceInfo {
  projectRoot?: string;
  id: string;
  /** Absolute, symlink-resolved path. */
  path: string;
  /** Display name, usually the last path segment. */
  name: string;
}

export interface SessionMeta {
  /** Explicit execution directory for root-owned sessions; absent on legacy sessions. */
  cwd?: string;
  id: string;
  workspaceId: string;
  title: string;
  /** Model for this session; defaults to the server default when absent. */
  model?: string;
  thinking?: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  messageCount: number;
}

export interface SessionRecord extends SessionMeta {
  messages: Message[];
  compaction?: import('./context-compaction.ts').CompactionRecord;
  /**
   * One entry per finished run, oldest first, so the UI can re-render the
   * token/duration line under each answer after a reload.
   */
  runs?: RunStats[];
}

/** Accounting for one agent run, attached to the answer it produced. */
export interface RunStats {
  /** Index in `messages` of the answer (last assistant message) of this run. */
  messageIndex: number;
  /** Model that produced this answer; sessions can switch models mid-history. */
  model?: string;
  /** Model turns executed in the run. */
  steps: number;
  usage: Usage;
  /** Wall clock time from request start to the final event. */
  durationMs: number;
  finishReason: string;
  aborted?: boolean;
  error?: string;
  errorKey?: string;
  errorOptions?: Record<string, unknown>;
  /** ISO timestamp of the run. */
  at: string;
}

/** Accept only well-formed persisted stats; older session files have none. */
function parseRunStats(value: unknown): RunStats[] {
  if (!Array.isArray(value)) return [];
  const stats: RunStats[] = [];
  for (const entry of value) {
    // Read through `unknown` fields instead of a `Partial<RunStats>` cast: the
    // file is user-editable data, so every field has to be checked anyway.
    const candidate = asRecord(entry);
    if (candidate === undefined) continue;
    const usage = asRecord(candidate['usage']);
    if (usage === undefined) continue;

    const messageIndex = candidate['messageIndex'];
    const steps = candidate['steps'];
    const durationMs = candidate['durationMs'];
    const finishReason = candidate['finishReason'];
    const inputTokens = usage['inputTokens'];
    const outputTokens = usage['outputTokens'];
    const totalTokens = usage['totalTokens'];
    if (
      typeof messageIndex !== 'number' ||
      typeof steps !== 'number' ||
      typeof durationMs !== 'number' ||
      typeof finishReason !== 'string' ||
      typeof inputTokens !== 'number' ||
      typeof outputTokens !== 'number' ||
      typeof totalTokens !== 'number'
    ) {
      continue;
    }

    const cacheReadTokens = usage['cacheReadTokens'];
    const model = candidate['model'];
    const at = candidate['at'];
    const normalized: RunStats = {
      messageIndex,
      ...(typeof model === 'string' && model !== '' ? { model } : {}),
      steps,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens,
        ...(typeof cacheReadTokens === 'number' ? { cacheReadTokens } : {}),
      },
      durationMs,
      finishReason,
      at: typeof at === 'string' ? at : new Date().toISOString(),
    };
    if (candidate['aborted'] === true) normalized.aborted = true;
    if (typeof candidate['error'] === 'string') normalized.error = candidate['error'];
    if (normalized.error && typeof candidate['errorKey'] === 'string') {
      normalized.errorKey = candidate['errorKey'];
      normalized.errorOptions = asRecord(candidate['errorOptions']) ?? {};
    }
    stats.push(normalized);
  }
  return stats;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Stable id for a directory; survives restarts and symlink-free paths. */
export function workspaceId(path: string): string {
  return createHash('sha1').update(path.toLowerCase()).digest('hex').slice(0, 12);
}

const SESSION_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Registered workspace roots, persisted to `workspaces.json`. */
export class WorkspaceRegistry {
  private readonly indexPath: string | undefined;
  private readonly roots = new Map<string, WorkspaceInfo>();
  private readonly unavailable = new Set<string>();
  private readonly hidden = new Map<string, WorkspaceInfo>();
  private readonly retired = new Map<string, WorkspaceInfo>();
  private currentId(path: string): string {
    let id = workspaceId(path);
    while (this.retired.has(id)) id = workspaceId(id);
    return id;
  }
  private readonly identities = new Map<string,string>();
  private readonly projects = new Map<string,string>();
  private changes: Promise<unknown> = Promise.resolve();
  private legacySource: string | undefined;
  private migration: {fromVersion: number; backup: string} | undefined;
  private migrating = false;
  private readonly migrationPending = new Set<string>();

  private change<T>(action: () => Promise<T>): Promise<T> {
    const next = this.changes.catch(() => undefined).then(async () => {
      const previous = new Map(this.roots);
      try { return await action(); }
      catch (error) { this.roots.clear(); for (const [id, root] of previous) this.roots.set(id, root); throw error; }
    });
    this.changes = next;
    return next;
  }

  constructor(dataDir: string | undefined) {
    this.indexPath = dataDir === undefined ? undefined : join(dataDir, 'workspaces.json');
  }

  /** Load saved roots plus the given defaults (duplicates collapse by real path). */
  async load(defaultPaths: readonly string[]): Promise<void> {
    const saved = await this.readSaved();
    if (this.legacySource !== undefined && this.indexPath) {
      const backup = `${this.indexPath}.v0-${randomUUID()}.bak`;
      await writeFile(backup, this.legacySource, {encoding:'utf8', mode:0o600, flag:'wx'});
      this.migration = {fromVersion:0, backup};
      this.migrating = true;
    }
    for (const path of new Set(saved)) {
      try {
        // A saved path alone cannot prove which checkout owned its sessions.
        const id = this.currentId(path);
        if (!this.identities.has(id) && (this.projects.has(path) || await inGitDirectory(path))) {
          this.retired.set(id, {id, path, name:basename(path), projectRoot:this.projects.get(path)});
          if (this.migrating) this.migrationPending.add(id);
          continue;
        }
        await this.add(path, { persist: false });
      }
      catch (error) {
        this.unavailable.add(path);
        console.warn(`工作区不可用：${path}`, error instanceof Error ? error.message : String(error));
      }
    }
    // Retry only explicitly recorded legacy migration candidates, never ordinary retired records.
    for (const id of this.migrationPending) {
      try { await this.recoverLegacy(id); }
      catch (error) { console.warn(`旧工作区迁移待重试：${id}`, error instanceof Error ? error.message : String(error)); }
    }
    // Defaults fill gaps only. Compare directory locations, never infer ownership from them.
    const recorded = new Set([...saved, ...[...this.hidden.values(), ...this.retired.values()].map(w => w.path)]);
    const location = (path: string) => realpath(path).catch(() => resolve(path));
    const known = new Set(await Promise.all([...recorded].map(location)));
    for (const path of defaultPaths) {
      const key = await location(path);
      if (known.has(key)) continue;
      try { await this.add(key, { persist: false }); known.add(key); }
      catch (error) { console.warn(`工作区不可用：${path}`, error instanceof Error ? error.message : String(error)); }
    }
    this.migrating = false;
    await this.persist();
  }

  list(): WorkspaceInfo[] {
    return [...this.roots.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async rememberProject(path: string, root: string): Promise<void> {
    if (this.projects.get(path) === root) return;
    await this.change(async () => {
      if (this.projects.get(path) === root || !this.roots.has(this.currentId(path))) return;
      const previous = this.projects.get(path);
      this.projects.set(path, root);
      try { await this.persist(); }
      catch (error) { if (previous === undefined) this.projects.delete(path); else this.projects.set(path,previous); throw error; }
    });
  }

  private unavailableRoots(): WorkspaceInfo[] {
    return [...this.unavailable].map(path => ({ id: this.currentId(path), path, name: basename(path), projectRoot: this.projects.get(path) }));
  }

  historyRoots(): WorkspaceInfo[] {
    return [...this.retired.values(), ...this.unavailableRoots().filter(w => !this.roots.has(w.id))];
  }

  async retireCheckouts(matches: (path:string) => boolean, remove: () => Promise<void>): Promise<void> {
    await this.change(async () => {
      const affected = [...this.list(), ...this.hidden.values(), ...this.unavailableRoots()].filter(w => matches(w.path));
      const previouslyUnavailable = new Set(this.unavailable);
      const previouslyHidden = new Set(this.hidden.keys());
      for (const w of affected) {
        this.retired.set(w.id, {...w, projectRoot:this.projects.get(w.path)});
        this.roots.delete(w.id);
        this.hidden.delete(w.id);
        this.unavailable.delete(w.path);
      }
      // Save the history identities before deleting any files. A crash must fail closed.
      try { await this.persist(); await remove(); }
      catch (error) {
        for (const w of affected) {
          this.retired.delete(w.id);
          if (previouslyUnavailable.has(w.path)) this.unavailable.add(w.path);
          else (previouslyHidden.has(w.id) ? this.hidden : this.roots).set(w.id,w);
        }
        await this.persist();
        throw error;
      }
    });
  }

  async rootWorkspaceId(path: string): Promise<string | undefined> {
    const canonical = await realpath(path).catch(() => resolve(path));
    const matches = [...this.roots.values()].filter(w => workspaceId(w.path) === workspaceId(canonical));
    if (matches.length === 1) return matches[0]!.id;
    if (matches.length) return undefined;
    const history = this.historyRoots().filter(w => workspaceId(w.path) === workspaceId(canonical));
    return history.length === 1 ? history[0]!.id : undefined;
  }

  isHidden(id: string): boolean { return this.hidden.has(id); }

  get(id: string): WorkspaceInfo | undefined {
    return this.roots.get(id);
  }

  async status(id: string): Promise<{ available: boolean; reason?: 'missing-directory' | 'identity-mismatch' | 'identity-unreadable' | 'retired' | 'unregistered'; canRecoverLegacy?: boolean; recoveryError?: string }> {
    const w = this.get(id) ?? this.historyRoots().find(root => root.id === id);
    if (!w) return { available: false, reason: 'unregistered' };
    try {
      if (!(await stat(w.path)).isDirectory()) return { available: false, reason: 'missing-directory' };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return { available: false, reason: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing-directory' : 'identity-unreadable' };
    }
    if (!this.get(id)) {
      try { await this.validateLegacyRecovery(id); return { available:false, reason:'retired', canRecoverLegacy:true }; }
      catch (error) { return { available:false, reason:'retired', canRecoverLegacy:false, recoveryError:error instanceof Error ? error.message : String(error) }; }
    }
    const expected = this.identities.get(id);
    if (!expected) return { available: true };
    try {
      return await checkoutIdentity(w.path) === expected
        ? { available: true }
        : { available: false, reason: 'identity-mismatch' };
    } catch {
      return { available: false, reason: 'identity-unreadable' };
    }
  }

  async available(id: string): Promise<boolean> {
    return (await this.status(id)).available;
  }

  private async validateLegacyRecovery(id: string) {
      const old = this.retired.get(id);
      if (!old) throw localizedError('server.notRecoverable');
      const path = await realpath(old.path);
      if (!(await stat(path)).isDirectory()) throw localizedError('server.originalMissing');
      if (workspaceId(path) !== workspaceId(old.path)) throw localizedError('server.locationChanged');
      if (id !== workspaceId(path) || [...this.retired.values()].some(w => w.id !== id && workspaceId(w.path) === workspaceId(path))) {
        throw localizedError('server.multipleIdentities');
      }
      if ([...this.roots.values(), ...this.hidden.values()].some(w => workspaceId(w.path) === workspaceId(path))) {
        throw localizedError('server.alreadyBound');
      }
      const expected = this.identities.get(id);
      if (expected && await checkoutIdentity(path).catch(() => undefined) !== expected) throw localizedError('server.identityChanged');
      const actualProject = await checkoutProjectRoot(path);
      // Without project metadata, require a checkout root (never adopt an ancestor).
      const recordedProject = old.projectRoot ? await realpath(old.projectRoot) : this.migrationPending.has(id) ? actualProject : await realpath((await listTrees(path))[0]!.path);
      if (workspaceId(actualProject) !== workspaceId(recordedProject)) throw localizedError('server.projectChanged');
      // Read-only eligibility must not create marker files.
      const marker = await checkoutIdentity(path).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !expected) return undefined;
        throw error;
      });
      return {old, path, expected, marker};
  }

  /** Explicit user confirmation is required: a path alone cannot prove ownership. */
  async recoverLegacy(id: string): Promise<WorkspaceInfo> {
    return this.change(async () => {
      const {old, path, expected} = await this.validateLegacyRecovery(id);
      const identity = await checkoutIdentity(path, true);
      if (!identity) throw localizedError('server.gitUnknown');
      const workspace = { ...old, path };
      const previousProject = this.projects.get(path);
      const pendingMigration = this.migrationPending.delete(id);
      this.retired.delete(id);
      this.roots.set(id, workspace);
      if (identity) this.identities.set(id, identity);
      if (old.projectRoot) this.projects.set(path, old.projectRoot);
      try { await this.persist(); }
      catch (error) {
        this.retired.set(id, old);
        if (pendingMigration) this.migrationPending.add(id);
        if (!expected) this.identities.delete(id);
        if (previousProject === undefined) this.projects.delete(path); else this.projects.set(path, previousProject);
        throw error;
      }
      return workspace;
    });
  }

  /** Register a directory (must exist). Returns the existing entry when known. */
  async add(input: string, options: { persist?: boolean } = {}): Promise<WorkspaceInfo> {
    return this.change(async () => {
    const absolute = resolve(input);
    const info = await stat(absolute);
    if (!info.isDirectory()) throw localizedError('server.notDirectory', { path: absolute });

    const real = await realpath(absolute);
    const previousId = this.currentId(real);
    let id = previousId;
    const expected = this.identities.get(id);
    // Restoring the registry must never silently accept a replacement checkout.
    const identity = expected && options.persist === false ? expected : await checkoutIdentity(real, true);
    const previousHidden = this.hidden.get(id);
    const unverified = !expected && identity && (this.unavailable.has(real) || previousHidden);
    if ((expected && expected !== identity) || unverified) {
      const old = this.roots.get(id) ?? previousHidden ?? {id, path:real, name:basename(real)};
      if (old.path !== real) throw localizedError('server.workspaceIdConflict', { path: real });
      this.retired.set(id, {...old, projectRoot:this.projects.get(real)});
      this.roots.delete(id);
      this.hidden.delete(id);
      id = this.currentId(real);
    }
    const existing = this.roots.get(id);
    if (existing !== undefined) {
      if (existing.path !== real) throw localizedError('server.workspacePathsConflict', { path: real, other: existing.path });
      if (expected || !identity) return existing;
    }
    for (const path of this.unavailable) {
      if (workspaceId(path) === id && path !== real) throw localizedError('server.workspaceSavedConflict', { path });
    }

    const workspace: WorkspaceInfo = { id, path: real, name: basename(real) || real };
    this.roots.set(id, workspace);
    if (identity) this.identities.set(id, identity);
    this.hidden.delete(id);
    try { if (options.persist !== false) await this.persist(); }
    catch (error) {
      if (id !== previousId) this.retired.delete(previousId);
      if (!expected || id !== previousId) this.identities.delete(id);
      if (previousHidden) this.hidden.set(previousId, previousHidden);
      throw error;
    }
    this.unavailable.delete(real);
    return workspace;
    });
  }

  /** Drop a workspace from the index (session files on disk are kept). */
  async remove(id: string): Promise<'missing' | 'last' | 'removed'> {
    return this.change(async () => {
      if (!await this.available(id)) return 'missing';
      const others = [...this.roots.keys()].filter(other => other !== id);
      if (!(await Promise.all(others.map(other => this.available(other)))).some(Boolean)) return 'last';
      this.hidden.set(id, this.roots.get(id)!);
      this.roots.delete(id);
      try { await this.persist(); } catch (error) { this.hidden.delete(id); throw error; }
      return 'removed';
    });
  }

  private async readSaved(): Promise<string[]> {
    if (this.indexPath === undefined) return [];
    let parsed: unknown;
    let source: string;
    try {
      source = await readFile(this.indexPath, 'utf8');
      parsed = JSON.parse(source);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw localizedError('server.workspaceIndexRead', {}, error);
    }
    if (Array.isArray(parsed)) this.legacySource = source;
    else {
      const envelope = asRecord(parsed);
      if (envelope?.['schemaVersion'] !== 1) throw localizedError('server.workspaceSchema');
      const migration = asRecord(envelope['migration']);
      if (migration?.['fromVersion'] === 0 && typeof migration['backup'] === 'string') this.migration = {fromVersion:0, backup:migration['backup']};
      parsed = envelope['workspaces'];
    }
    if (!Array.isArray(parsed)) throw localizedError('server.workspaceIndexArray');
    return parsed.flatMap((entry, index) => {
      const path = typeof entry === 'string' ? entry : asRecord(entry)?.['path'];
      if (typeof path !== 'string' || !path.trim()) throw localizedError('server.workspaceIndexPath', { index: index + 1 });
      const project = asRecord(entry)?.['projectRoot'];
      const retiredId = asRecord(entry)?.['retiredId'];
      if (typeof retiredId === 'string') {
        if (asRecord(entry)?.['migrationPending'] === true) this.migrationPending.add(retiredId);
        const identity = asRecord(entry)?.['checkoutIdentity'];
        if (typeof identity === 'string') this.identities.set(retiredId, identity);
        this.retired.set(retiredId,{path,id:retiredId,name:basename(path),...(typeof project === 'string' ? {projectRoot:project} : {})});
        return [];
      }
      if (typeof project === 'string') this.projects.set(path, project);
      const identity = asRecord(entry)?.['checkoutIdentity'];
      const ownerId = asRecord(entry)?.['ownerId'];
      if (typeof identity === 'string' && typeof ownerId === 'string') this.identities.set(ownerId, identity);
      const hiddenId = asRecord(entry)?.['hiddenId'];
      if (typeof hiddenId === 'string') {
        this.hidden.set(hiddenId,{id:hiddenId,path,name:basename(path)});
        return [];
      }
      return path;
    });
  }

  private async persist(): Promise<void> {
    if (this.indexPath === undefined || this.migrating) return;
    await mkdir(join(this.indexPath, '..'), { recursive: true });
    const temporary = `${this.indexPath}.${randomUUID()}.tmp`;
    try {
      const ownership = (id: string) => this.identities.has(id) ? {ownerId:id, checkoutIdentity:this.identities.get(id)} : {};
      const active = [...new Set([...this.list().map(w => w.path), ...this.unavailable])].map(path => this.projects.has(path) || this.identities.has(this.currentId(path)) ? {path, projectRoot:this.projects.get(path), ...ownership(this.currentId(path))} : path);
      const retired = [...this.retired.values()].map(({id,path,projectRoot}) => ({retiredId:id,path,projectRoot,...ownership(id),...(this.migrationPending.has(id) ? {migrationPending:true} : {})}));
      await writeFile(temporary, JSON.stringify({schemaVersion:1, migration:this.migration, workspaces:[...active,...retired,...[...this.hidden.values()].map(w => ({hiddenId:w.id,path:w.path,projectRoot:this.projects.get(w.path),...ownership(w.id)}))]}, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await rename(temporary, this.indexPath);
    } finally { await rm(temporary, { force: true }).catch(() => undefined); }
  }
}

/** Sessions as JSON files, one per conversation. */
export class SessionStore {
  private readonly directory: string;

  private readonly resolveRootOwner?: (path: string) => Promise<string | undefined>;

  constructor(dataDir: string, resolveRootOwner?: (path: string) => Promise<string | undefined>) {
    this.resolveRootOwner = resolveRootOwner;
    this.directory = join(dataDir, 'sessions');
  }

  async list(workspaceIdValue: string | undefined, onUnreadable?: (id: string) => void): Promise<SessionMeta[]> {
    await mkdir(this.directory, { recursive: true });
    const files = await readdir(this.directory);

    const metas: SessionMeta[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const id = file.slice(0, -'.json'.length);
      const record = await this.read(id).catch(error => {
        if (!onUnreadable) throw error; // Destructive callers require a complete inventory.
        onUnreadable(id);
        return undefined;
      });
      if (record !== undefined && (workspaceIdValue === undefined || record.workspaceId === workspaceIdValue)) metas.push(toMeta(record));
    }
    return metas.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async create(workspaceIdValue: string, title = '新对话', model?: string, cwd?: string): Promise<SessionRecord> {
    const now = new Date().toISOString();
    const record: SessionRecord = {
      id: randomUUID(),
      workspaceId: workspaceIdValue,
      ...(cwd !== undefined ? { cwd } : {}),
      title,
      ...(model !== undefined ? { model } : {}),
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      messages: [],
      runs: [],
    };
    await this.save(record);
    return record;
  }

  async get(id: string): Promise<SessionRecord | undefined> {
    if (!SESSION_ID.test(id)) return undefined;
    return this.read(id);
  }

  async save(record: SessionRecord, touch = true): Promise<void> {
    if (!SESSION_ID.test(record.id)) throw localizedError('server.invalidSessionId');
    if (touch) record.updatedAt = new Date().toISOString();
    record.messageCount = record.messages.length;
    const contents = JSON.stringify(record, null, 2);
    await mkdir(this.directory, { recursive: true });
    const target = join(this.directory, `${record.id}.json`);
    const temporary = join(this.directory, `${record.id}.${randomUUID()}.tmp`);
    try {
      // Same-directory rename keeps readers on either the old or the new JSON.
      // This is atomic replacement, not a power-loss durability guarantee.
      await writeFile(temporary, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      // Windows readers/antivirus can briefly deny replacement. Retry without
      // deleting the target (delete + rename would reintroduce a missing window).
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(temporary, target);
          break;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '') || attempt >= 6) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
        }
      }
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  async update(id: string, patch: { title?: string; model?: string; thinking?: string; archived?: boolean }): Promise<SessionRecord | undefined> {
    const record = await this.get(id);
    if (record === undefined) return undefined;
    if (patch.title !== undefined) record.title = patch.title;
    if (patch.model !== undefined) record.model = patch.model;
    if (patch.thinking !== undefined) record.thinking = patch.thinking;
    if (patch.archived === true) record.archivedAt ??= new Date().toISOString();
    if (patch.archived === false) delete record.archivedAt;
    await this.save(record, patch.title !== undefined || patch.model !== undefined || patch.thinking !== undefined);
    return record;
  }

  async rename(id: string, title: string): Promise<SessionRecord | undefined> {
    const record = await this.get(id);
    if (record === undefined) return undefined;
    record.title = title;
    await this.save(record);
    return record;
  }

  async delete(id: string): Promise<boolean> {
    if (!SESSION_ID.test(id)) return false;
    await rm(join(this.directory, `${id}.json`), { force: true });
    return true;
  }

  private async read(id: string): Promise<SessionRecord | undefined> {
    if (!SESSION_ID.test(id)) return undefined;
    try {
      const parsed: unknown = JSON.parse(await readFile(join(this.directory, `${id}.json`), 'utf8'));
      if (parsed === null || typeof parsed !== 'object') throw localizedError('server.invalidSessionRecord');
      const record = parsed as Partial<SessionRecord> & { projectRoot?: unknown };
      // Legacy sessions may identify their project without an explicit checkout.
      // Only an explicit absolute project root is evidence of ownership; never
      // infer it from whichever directory the UI happens to have selected.
      const owner = typeof record.workspaceId === 'string' && record.workspaceId.trim()
        ? record.workspaceId
        : (record.workspaceId === undefined || record.workspaceId === '') &&
          typeof record.projectRoot === 'string' && isAbsolute(record.projectRoot)
          ? this.resolveRootOwner ? await this.resolveRootOwner(record.projectRoot) : workspaceId(record.projectRoot) : undefined;
      if (record.id !== id || !owner) throw localizedError('server.invalidSessionIdentity');
      if (record.cwd !== undefined && (typeof record.cwd !== 'string' || !isAbsolute(record.cwd))) throw localizedError('server.invalidSessionCwd');
      if (record.messages !== undefined && !Array.isArray(record.messages)) throw localizedError('server.invalidSessionMessages');
      return {
        id: record.id,
        workspaceId: owner,
        ...(record.cwd !== undefined ? {cwd:record.cwd} : {}),
        title: typeof record.title === 'string' && record.title !== '' ? record.title : '新对话',
        ...(typeof record.model === 'string' && record.model !== '' ? { model: record.model } : {}),
        ...(typeof record.thinking === 'string' ? { thinking: record.thinking } : {}),
        createdAt: typeof record.createdAt === 'string' ? record.createdAt : new Date().toISOString(),
        updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : new Date().toISOString(),
        ...(typeof record.archivedAt === 'string' && Number.isFinite(Date.parse(record.archivedAt)) ? { archivedAt: record.archivedAt } : {}),
        messageCount: Array.isArray(record.messages) ? record.messages.length : 0,
        messages: Array.isArray(record.messages) ? (record.messages as Message[]) : [],
        runs: parseRunStats(record.runs),
        ...(record.compaction ? { compaction: record.compaction } : {}),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw localizedError('server.sessionRead', { id }, error);
    }
  }
}

export function toMeta(record: SessionRecord): SessionMeta {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    ...(record.cwd !== undefined ? {cwd:record.cwd} : {}),
    title: record.title,
    ...(record.model !== undefined ? { model: record.model } : {}),
    ...(record.thinking !== undefined ? { thinking: record.thinking } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.archivedAt !== undefined ? { archivedAt: record.archivedAt } : {}),
    messageCount: record.messageCount,
  };
}

/** Title from the first user message, trimmed for the sidebar. */
export function deriveTitle(messages: readonly Message[]): string {
  const first = messages.find((message) => message.role === 'user');
  if (first === undefined) return '新对话';
  const text = first.content.replace(/\s+/g, ' ').trim() || (first.images?.length ? '图片消息' : '新对话');
  return text.length <= 40 ? text : `${text.slice(0, 40)}…`;
}
