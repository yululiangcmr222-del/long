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

export function railScrollTop(pointerY: number, top: number, height: number, scrollHeight: number, clientHeight: number) {
  const travel = Math.max(0, height - 44);
  const ratio = travel > 0 ? Math.max(0, Math.min(1, (pointerY - top - 22) / travel)) : 0;
  return ratio * Math.max(0, scrollHeight - clientHeight);
}

export function currentOutlineIndex(entries: Array<{ target: Element }>, top: number) {
  let low = 0, high = entries.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (entries[mid]!.target.getBoundingClientRect().top <= top) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}
