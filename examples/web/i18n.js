import { createInstance } from './vendor/i18next.js';
import en from './locales/en.js';
import zh from './locales/zh-CN.js';

const storageKey = 'long.ui.locale';
/** @param {{getItem(key: string): string|null, setItem(key: string, value: string): void}} [storage] @param {Record<string, Record<string, string>>} [messages] */
export function createLocale(storage, messages = { en, 'zh-CN': zh }) {
  let lng = 'zh-CN';
  try { if (storage?.getItem(storageKey) === 'en') lng = 'en'; } catch { /* Blocked storage. */ }
  const engine = createInstance();
  engine.init({
    lng, supportedLngs: ['en', 'zh-CN'], fallbackLng: 'zh-CN', load: 'currentOnly',
    initAsync: false, keySeparator: false, interpolation: { escapeValue: false },
    resources: Object.fromEntries(Object.entries(messages).map(([locale, translation]) => [locale, { translation }])),
  });
  return {
    getLocale: () => engine.language,
    setLocale(value) {
      if (value !== 'en' && value !== 'zh-CN') throw new RangeError('Unsupported locale');
      try { storage?.setItem(storageKey, value); } catch { /* In-memory switching still works. */ }
      engine.changeLanguage(value);
    },
    onLocaleChange(listener) {
      engine.on('languageChanged', listener);
      return () => engine.off('languageChanged', listener);
    },
    t: (key, options) => engine.t(key, options),
  };
}
let storage;
try { storage = globalThis.window?.longLocale ?? globalThis.window?.localStorage; } catch { /* Storage may be blocked. */ }
export const { getLocale, setLocale, onLocaleChange, t } = createLocale(storage);
