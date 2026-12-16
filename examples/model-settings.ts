import { localizedError, LocalizedError } from './server-locale.ts';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject } from '@long/ai';

export interface ModelSettings { baseUrl: string; apiKey: string; models: string[]; defaultModel: string }
interface CompactionSettings {
  reserveTokens?: number;
  keepRecentTokens?: number;
  autoCompact?: boolean;
  maxSummaryTokens?: number;
}
export interface ModelConfig extends CompactionSettings {
  id: string; name: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  temperature?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  tokenParameter: 'max_tokens' | 'max_completion_tokens';
}
export interface ProviderConfig {
  id: string; name: string; api: 'openai-completions'; baseUrl: string;
  replayReasoningContent?: boolean;
  requireEmptyReasoningContent?: boolean;
  apiKey: string; apiKeyEnv: string; models: ModelConfig[];
}
export interface ModelCatalog { version: 2; compaction?: CompactionSettings; providers: ProviderConfig[]; defaultModel: string }
export const modelKey = (provider: string, model: string): string => `${provider}/${model}`;

/** Provider-scoped credentials, atomic persistence and legacy single-connection migration. */
export class ModelSettingsStore {
  private current: ModelCatalog;
  private queue: Promise<unknown> = Promise.resolve();
  private directory: string;
  constructor(directory: string, defaults?: ModelSettings) {
    this.directory = directory;
    this.current = defaults ? normalize(defaults) : { version: 2, providers: [], defaultModel: '' };
  }
  async load(): Promise<void> {
    try {
      this.current = normalize(JSON.parse(await readFile(join(this.directory, 'models.json'), 'utf8')));
    } catch (error) {
      if (error instanceof LocalizedError && error.localeKey === 'server.modelCompactionBudget') throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw localizedError('server.configRead');
    }
  }
  get value(): ModelCatalog { return structuredClone(this.current); }
  resolve(key: string) {
    // Old sessions contain bare model IDs; only unambiguous legacy IDs are accepted.
    const all = this.current.providers.flatMap((provider) => provider.models.map((model) => ({ provider, model })));
    const exact = all.find(({ provider, model }) => modelKey(provider.id, model.id) === key);
    const matches = exact ? [exact] : all.filter(({ model }) => model.id === key);
    if (matches.length !== 1) return undefined;
    const { provider, model } = matches[0]!;
    // Resolve only at use time: saving an editor draft must not freeze inherited values.
    return structuredClone({ provider, model: { ...this.current.compaction, ...model } });
  }
  credential(provider: ProviderConfig): string {
    return provider.apiKey || (provider.apiKeyEnv ? process.env[provider.apiKeyEnv] ?? '' : '');
  }
  publicView() {
    return { ...this.value, providers: this.current.providers.map(({ apiKey, ...p }) => ({
      ...structuredClone(p), hasApiKey: apiKey !== '', credentialAvailable: this.credential({ ...p, apiKey }) !== '',
    })) };
  }
  save(input: unknown): Promise<void> {
    const operation = this.queue.then(async () => {
      const next = normalize(input, this.current);
      await mkdir(this.directory, { recursive: true });
      const temporary = join(this.directory, `.models-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        await rename(temporary, join(this.directory, 'models.json'));
        this.current = next;
      } finally { await rm(temporary, { force: true }); }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw localizedError('server.configObject');
  return input as Record<string, unknown>;
}
function text(value: unknown, label: string | LocalizedError, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value)) throw localizedError('server.invalidField', { label });
  return value.trim();
}
function number(value: unknown, label: string | LocalizedError, max: number, integer = true): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < (integer ? 1 : 0) || value > max || (integer && !Number.isInteger(value))) throw localizedError('server.invalidField', { label });
  return value;
}
function compactionSettings(source: Record<string, unknown>): CompactionSettings {
  const result: CompactionSettings = {};
  if (source['autoCompact'] !== undefined) {
    if (typeof source['autoCompact'] !== 'boolean') throw localizedError('server.compactSettings');
    result.autoCompact = source['autoCompact'];
  }
  for (const field of ['reserveTokens', 'keepRecentTokens', 'maxSummaryTokens'] as const) {
    if (source[field] !== undefined) result[field] = number(source[field], localizedError('server.contextLabel'), 100_000_000);
  }
  return result;
}
function normalize(input: unknown, previous?: ModelCatalog): ModelCatalog {
  let data = object(input);
  const defaults = data['compaction'] === undefined ? {} : compactionSettings(object(data['compaction']));
  const global = Object.keys(defaults).length ? { compaction: defaults } : {};
  if (!Array.isArray(data['providers']) && typeof data['baseUrl'] === 'string') {
    data = { version: 2, defaultModel: `default/${data['defaultModel']}`, providers: [{
      id: 'default', name: '默认连接', baseUrl: data['baseUrl'], apiKey: data['apiKey'],
      models: data['models'],
    }] };
  }
  if (!Array.isArray(data['providers']) || data['providers'].length > 30) throw localizedError('server.providerLimit');
  if (!data['providers'].length) {
    if (data['defaultModel'] !== '') throw localizedError('server.emptyProviderDefault');
    return { version: 2, ...global, providers: [], defaultModel: '' };
  }
  const ids = new Set<string>();
  const providers = data['providers'].map((entry): ProviderConfig => {
    const p = object(entry);
    const id = text(p['id'], localizedError('server.providerIdLabel'), 64);
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || ids.has(id)) throw localizedError('server.providerId');
    ids.add(id);
    if (p['api'] !== undefined && p['api'] !== 'openai-completions') throw localizedError('server.protocol');
    let url: URL;
    try { url = new URL(text(p['baseUrl'], localizedError('server.baseUrlLabel'), 2048)); } catch { throw localizedError('server.baseUrl'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw localizedError('server.baseUrlFormat');
    const baseUrl = url.toString().replace(/\/+$/, '');
    const old = previous?.providers.find((entry) => entry.id === id && entry.baseUrl === baseUrl);
    const replay = p['replayReasoningContent'] === undefined ? old?.replayReasoningContent : p['replayReasoningContent'];
    if (replay !== undefined && typeof replay !== 'boolean') throw localizedError('server.replayBoolean');
    const empty = p['requireEmptyReasoningContent'] === undefined ? old?.requireEmptyReasoningContent : p['requireEmptyReasoningContent'];
    if (empty !== undefined && typeof empty !== 'boolean') throw localizedError('server.emptyBoolean');
    let apiKey = old?.apiKey ?? '';
    if (p['apiKey'] !== undefined) {
      if (typeof p['apiKey'] !== 'string' || /[\x00-\x1f]/.test(p['apiKey']) || p['apiKey'].length > 8192) throw localizedError('server.keyFormat');
      apiKey = p['apiKey'].trim();
    }
    const apiKeyEnv = typeof p['apiKeyEnv'] === 'string' ? p['apiKeyEnv'].trim() : '';
    if (apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)) throw localizedError('server.envName');
    if (!Array.isArray(p['models']) || p['models'].length > 200) throw localizedError('server.modelLimit');
    const modelIds = new Set<string>();
    const models = p['models'].map((entry): ModelConfig => {
      const m = typeof entry === 'string' ? { id: entry } : object(entry);
      const id = text(m['id'], localizedError('server.modelIdLabel'));
      if (modelIds.has(id)) throw localizedError('server.duplicateModel');
      modelIds.add(id);
      const model: ModelConfig = { id, name: text(m['name'] ?? id, localizedError('server.modelNameLabel')), tokenParameter: 'max_tokens' };
      if (m['contextWindow'] !== undefined) model.contextWindow = number(m['contextWindow'], localizedError('server.contextLabel'), 100_000_000);
      if (m['maxOutputTokens'] !== undefined) model.maxOutputTokens = number(m['maxOutputTokens'], localizedError('server.outputLabel'), 10_000_000);
      if (model.contextWindow && model.maxOutputTokens && model.maxOutputTokens > model.contextWindow) throw localizedError('server.outputWindow');
      const window = model.contextWindow ?? 131_072;
      Object.assign(model, compactionSettings(m));
      const effective = { ...defaults, ...model };
      const reserve = Math.max(model.maxOutputTokens ?? 0, effective.reserveTokens ?? Math.min(16384, Math.floor(window / 4)));
      if (reserve >= window || (effective.maxSummaryTokens ?? 0) > window ||
          (effective.keepRecentTokens !== undefined && effective.keepRecentTokens >= window - reserve)) {
        throw localizedError('server.modelCompactionBudget', { model: modelKey(p['id'] as string, id), window, reserve });
      }
      if (m['temperature'] !== undefined) model.temperature = number(m['temperature'], localizedError('server.temperatureLabel'), 2, false);
      if (m['reasoningEffort'] !== undefined) {
        if (!['low', 'medium', 'high'].includes(String(m['reasoningEffort']))) throw localizedError('server.effort');
        model.reasoningEffort = m['reasoningEffort'] as ModelConfig['reasoningEffort'] & string;
      }
      if (m['tokenParameter'] !== undefined) {
        if (!['max_tokens', 'max_completion_tokens'].includes(String(m['tokenParameter']))) throw localizedError('server.tokenParameter');
        model.tokenParameter = m['tokenParameter'] as ModelConfig['tokenParameter'];
      }
      return model;
    });
    return { id, name: text(p['name'] ?? id, localizedError('server.providerNameLabel')), api: 'openai-completions', baseUrl, apiKey, apiKeyEnv, models, ...(replay === false ? { replayReasoningContent: false } : {}), ...(empty !== undefined ? { requireEmptyReasoningContent: empty } : {}) };
  });
  if (providers.every((p) => p.models.length === 0)) {
    if (data['defaultModel'] !== '') throw localizedError('server.emptyModelDefault');
    return { version: 2, ...global, providers, defaultModel: '' };
  }
  const defaultModel = text(data['defaultModel'], localizedError('server.defaultLabel'), 400);
  if (!providers.some((p) => p.models.some((m) => modelKey(p.id, m.id) === defaultModel))) throw localizedError('server.defaultModel');
  return { version: 2, ...global, providers, defaultModel };
}

/** Only validated model parameters enter the wire request; routing fields cannot be overridden. */
export function modelExtra(model: ModelConfig, thinking?: string): JsonObject {
  const extra: JsonObject = {};
  if (model.maxOutputTokens !== undefined) extra[model.tokenParameter] = model.maxOutputTokens;
  const effort = thinking === 'default' || thinking === undefined ? model.reasoningEffort : thinking;
  if (effort) extra['reasoning_effort'] = effort;
  return extra;
}
