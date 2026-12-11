import { AsyncLocalStorage } from 'node:async_hooks';
import { createLocale } from './web/i18n.js';

const contexts = new AsyncLocalStorage<'en' | 'zh-CN'>();
const zh = createLocale();
const en = createLocale();
en.setLocale('en');
/** Request-local translation: never mutate a shared locale during concurrent requests. */
export function withRequestLocale<T>(header: string | string[] | undefined, action: () => T): T {
  return contexts.run(header === 'en' ? 'en' : 'zh-CN', action);
}
export function serverText(key: string, options: Record<string, unknown> = {}): string {
  return String((contexts.getStore() === 'en' ? en : zh).t(key, options));
}

/** Application error whose rendered text can be retranslated by key and options. */
function renderOption(value: unknown): unknown {
  if (value instanceof LocalizedError) return serverText(value.localeKey, renderOptions(value.localeOptions));
  if (value instanceof Error) return value.message;
  if (Array.isArray(value)) return value.map(renderOption).join('; ');
  if (value && typeof value === 'object') {
    const issue = value as { messageKey?: unknown; messageOptions?: Record<string, unknown> };
    if (typeof issue.messageKey === 'string') return serverText(issue.messageKey, renderOptions(issue.messageOptions ?? {}));
    return renderOptions(value as Record<string, unknown>);
  }
  return value;
}
function renderOptions(options: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(options).map(([key, value]) => [key, renderOption(value)]));
}
export class LocalizedError extends Error {
  readonly localeKey: string;
  readonly localeOptions: Record<string, unknown>;
  constructor(key: string, options: Record<string, unknown> = {}, cause?: unknown) {
    super(serverText(key, renderOptions(options)), cause === undefined ? undefined : { cause });
    this.name = 'LocalizedError';
    this.localeKey = key;
    this.localeOptions = options;
  }
}
export function localizedError(key: string, options: Record<string, unknown> = {}, cause?: unknown): LocalizedError {
  return new LocalizedError(key, options, cause);
}

function serializeOption(value: unknown): unknown {
  if (value instanceof LocalizedError) return { errorKey: value.localeKey, errorOptions: serializeOptions(value.localeOptions) };
  if (value instanceof Error) return value.message;
  if (Array.isArray(value)) return value.map(serializeOption);
  if (value && typeof value === 'object') {
    const issue = value as { messageKey?: unknown; messageOptions?: Record<string, unknown> };
    if (typeof issue.messageKey === 'string') return { errorKey: issue.messageKey, errorOptions: serializeOptions(issue.messageOptions ?? {}) };
    return serializeOptions(value as Record<string, unknown>);
  }
  return value;
}
function serializeOptions(options: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(options).map(([key, value]) => [key, serializeOption(value)]));
}

/** JSON error body: rendered text for display plus semantic metadata for in-place retranslation. */
export function errorPayload(error: unknown): { error: string; errorKey?: string; errorOptions?: Record<string, unknown> } {
  if (error instanceof LocalizedError) {
    return { error: serverText(error.localeKey, renderOptions(error.localeOptions)), errorKey: error.localeKey, errorOptions: serializeOptions(error.localeOptions) };
  }
  return { error: error instanceof Error ? error.message : String(error) };
}
