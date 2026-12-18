import { t } from './i18n.js';

function resolveValue(value, translate) {
  if (Array.isArray(value)) return value.map(item => resolveValue(item, translate)).join('; ');
  if (value && typeof value === 'object' && typeof value.errorKey === 'string') return translate(value.errorKey, resolveErrorOptions(value.errorOptions ?? {}, translate));
  return value;
}
/** Resolve nested structured error options into translated text. */
export function resolveErrorOptions(options = {}, translate = t) {
  return Object.fromEntries(Object.entries(options).map(([key, value]) => [key, resolveValue(value, translate)]));
}
export function runErrorNotice(result, translate = t) {
  const error = result.errorKey ? translate(result.errorKey, resolveErrorOptions(result.errorOptions, translate)) : result.error;
  return translate('feedback.runError', { error });
}

/** Render an API or external error; structured errors retranslate, external text stays verbatim. */
export function errorMessage(error, translate = t) {
  const key = error && typeof error === 'object' ? (typeof error.localeKey === 'string' ? error.localeKey : typeof error.messageKey === 'string' ? error.messageKey : null) : null;
  if (key) return translate(key, resolveErrorOptions((error.localeKey ? error.localeOptions : error.messageOptions) ?? {}, translate));
  return error && typeof error.message === 'string' ? error.message : String(error);
}
/**
 * Build an Error from a JSON error body, retaining semantic metadata when present.
 * @returns {Error & { localeKey?: string, localeOptions?: Record<string, unknown> }}
 */
export function apiError(payload, fallback) {
  const error = new Error(payload?.error ?? fallback);
  if (typeof payload?.errorKey === 'string') {
    error.localeKey = payload.errorKey;
    error.localeOptions = payload.errorOptions ?? {};
  }
  return error;
}
