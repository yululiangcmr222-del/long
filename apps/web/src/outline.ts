import { t } from '@long/shared/i18n';

export function outlineLabel(text: string, limit = 64) {
  const label = text
    .replace(/https?:\/\/[^\s<>]+/gi, t('settings.redactedLink'))
    .replace(/\bBearer\s+\S+/gi, t('settings.redactedToken'))
    .replace(/((?:\b(?:password|passwd|token|api[_-]?key|secret)\b|密码|令牌)\s*[:=：]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;，；]+)/gi, (_match, prefix: string) => prefix + t('settings.redactedSecret'))
    .replace(/[A-Za-z0-9_+/=-]{24,}(?:\.[A-Za-z0-9_+/=-]+)*/g, t('settings.redactedId'))
    .replace(/\s+/g, ' ').trim();
  return label.length > limit ? `${label.slice(0, limit)}…` : label;
}
