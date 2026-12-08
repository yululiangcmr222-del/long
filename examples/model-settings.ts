import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject } from '@long/ai';

export interface ModelSettings { baseUrl: string; apiKey: string; models: string[]; defaultModel: string }
export interface ModelConfig {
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
export interface ModelCatalog { version: 2; providers: ProviderConfig[]; defaultModel: string }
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
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法读取 models.json，请检查模型配置。');
    }
  }
  get value(): ModelCatalog { return structuredClone(this.current); }
  resolve(key: string) {
    // Old sessions contain bare model IDs; only unambiguous legacy IDs are accepted.
    const all = this.current.providers.flatMap((provider) => provider.models.map((model) => ({ provider, model })));
    const exact = all.find(({ provider, model }) => modelKey(provider.id, model.id) === key);
    if (exact) return structuredClone(exact);
    const matches = all.filter(({ model }) => model.id === key);
    if (matches.length !== 1) return undefined;
    const match = matches[0]!;
    return structuredClone(match);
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
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('配置必须为对象。');
  return input as Record<string, unknown>;
}
function text(value: unknown, label: string, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value)) throw new Error(`${label} 无效。`);
  return value.trim();
}
function number(value: unknown, label: string, max: number, integer = true): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < (integer ? 1 : 0) || value > max || (integer && !Number.isInteger(value))) throw new Error(`${label} 无效。`);
  return value;
}
function normalize(input: unknown, previous?: ModelCatalog): ModelCatalog {
  let data = object(input);
  if (!Array.isArray(data['providers']) && typeof data['baseUrl'] === 'string') {
    data = { version: 2, defaultModel: `default/${data['defaultModel']}`, providers: [{
      id: 'default', name: '默认连接', baseUrl: data['baseUrl'], apiKey: data['apiKey'],
      models: data['models'],
    }] };
  }
  if (!Array.isArray(data['providers']) || data['providers'].length > 30) throw new Error('最多支持 30 个 Provider。');
  if (!data['providers'].length) {
    if (data['defaultModel'] !== '') throw new Error('无连接时默认模型必须为空。');
    return { version: 2, providers: [], defaultModel: '' };
  }
  const ids = new Set<string>();
  const providers = data['providers'].map((entry): ProviderConfig => {
    const p = object(entry);
    const id = text(p['id'], 'Provider ID', 64);
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || ids.has(id)) throw new Error('Provider ID 必须唯一且只包含字母、数字、下划线或连字符。');
    ids.add(id);
    if (p['api'] !== undefined && p['api'] !== 'openai-completions') throw new Error('当前只实现 openai-completions 协议。');
    let url: URL;
    try { url = new URL(text(p['baseUrl'], 'Base URL', 2048)); } catch { throw new Error('Base URL 无效。'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Base URL 仅接受无凭证、查询参数和片段的 HTTP(S) 地址。');
    const baseUrl = url.toString().replace(/\/+$/, '');
    const old = previous?.providers.find((entry) => entry.id === id && entry.baseUrl === baseUrl);
    const replay = p['replayReasoningContent'] === undefined ? old?.replayReasoningContent : p['replayReasoningContent'];
    if (replay !== undefined && typeof replay !== 'boolean') throw new Error('replayReasoningContent 必须为布尔值。');
    const empty = p['requireEmptyReasoningContent'] === undefined ? old?.requireEmptyReasoningContent : p['requireEmptyReasoningContent'];
    if (empty !== undefined && typeof empty !== 'boolean') throw new Error('requireEmptyReasoningContent 必须为布尔值。');
    let apiKey = old?.apiKey ?? '';
    if (p['apiKey'] !== undefined) {
      if (typeof p['apiKey'] !== 'string' || /[\x00-\x1f]/.test(p['apiKey']) || p['apiKey'].length > 8192) throw new Error('API Key 格式无效。');
      apiKey = p['apiKey'].trim();
    }
    const apiKeyEnv = typeof p['apiKeyEnv'] === 'string' ? p['apiKeyEnv'].trim() : '';
    if (apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)) throw new Error('环境变量名称无效。');
    if (!Array.isArray(p['models']) || p['models'].length > 200) throw new Error('每个 Provider 最多支持 200 个模型。');
    const modelIds = new Set<string>();
    const models = p['models'].map((entry): ModelConfig => {
      const m = typeof entry === 'string' ? { id: entry } : object(entry);
      const id = text(m['id'], '模型 ID');
      if (modelIds.has(id)) throw new Error('同一 Provider 内模型 ID 不能重复。');
      modelIds.add(id);
      const model: ModelConfig = { id, name: text(m['name'] ?? id, '模型名称'), tokenParameter: 'max_tokens' };
      if (m['contextWindow'] !== undefined) model.contextWindow = number(m['contextWindow'], '上下文窗口', 100_000_000);
      if (m['maxOutputTokens'] !== undefined) model.maxOutputTokens = number(m['maxOutputTokens'], '最大输出', 10_000_000);
      if (model.contextWindow && model.maxOutputTokens && model.maxOutputTokens > model.contextWindow) throw new Error('最大输出不能超过上下文窗口。');
      if (m['temperature'] !== undefined) model.temperature = number(m['temperature'], 'Temperature', 2, false);
      if (m['reasoningEffort'] !== undefined) {
        if (!['low', 'medium', 'high'].includes(String(m['reasoningEffort']))) throw new Error('推理强度无效。');
        model.reasoningEffort = m['reasoningEffort'] as ModelConfig['reasoningEffort'] & string;
      }
      if (m['tokenParameter'] !== undefined) {
        if (!['max_tokens', 'max_completion_tokens'].includes(String(m['tokenParameter']))) throw new Error('Token 参数无效。');
        model.tokenParameter = m['tokenParameter'] as ModelConfig['tokenParameter'];
      }
      return model;
    });
    return { id, name: text(p['name'] ?? id, 'Provider 名称'), api: 'openai-completions', baseUrl, apiKey, apiKeyEnv, models, ...(replay === false ? { replayReasoningContent: false } : {}), ...(empty !== undefined ? { requireEmptyReasoningContent: empty } : {}) };
  });
  if (providers.every((p) => p.models.length === 0)) {
    if (data['defaultModel'] !== '') throw new Error('无模型时默认模型必须为空。');
    return { version: 2, providers, defaultModel: '' };
  }
  const defaultModel = text(data['defaultModel'], '默认模型', 400);
  if (!providers.some((p) => p.models.some((m) => modelKey(p.id, m.id) === defaultModel))) throw new Error('默认模型必须在模型列表中。');
  return { version: 2, providers, defaultModel };
}

/** Only validated model parameters enter the wire request; routing fields cannot be overridden. */
export function modelExtra(model: ModelConfig, thinking?: string): JsonObject {
  const extra: JsonObject = {};
  if (model.maxOutputTokens !== undefined) extra[model.tokenParameter] = model.maxOutputTokens;
  const effort = thinking === 'default' || thinking === undefined ? model.reasoningEffort : thinking;
  if (effort) extra['reasoning_effort'] = effort;
  return extra;
}
