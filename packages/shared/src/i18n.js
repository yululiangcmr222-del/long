import i18next from 'i18next';
const createInstance = () => i18next.createInstance();
import en from './locales/en.js';
import zh from './locales/zh-CN.js';

const storageKey = 'long.ui.locale';
/** @param {{getItem(key: string): string|null, setItem(key: string, value: string): void}} [storage] @param {Record<string, Record<string, string>>} [messages] */
export function createLocale(storage = undefined, messages = { en, 'zh-CN': zh }) {
  let lng = 'zh-CN';
  try { if (storage?.getItem(storageKey) === 'en') lng = 'en'; } catch { /* Blocked storage. */ }
  const engine = createInstance();
  engine.init({
    lng, supportedLngs: ['en', 'zh-CN'], fallbackLng: 'zh-CN', load: 'currentOnly',
    initAsync: false, keySeparator: false, interpolation: { escapeValue: false },
    resources: Object.fromEntries(Object.entries(messages).map(([locale, translation]) => [locale, { translation }]))
  });
  return {
    getLocale: () => engine.language,
    setLocale(value) {
      if (value !== 'en' && value !== 'zh-CN') throw new RangeError('Unsupported locale');
      const next = value;
      try { storage?.setItem(storageKey, next); } catch { /* Blocked storage. */ }
      void engine.changeLanguage(next);
    },
    onLocaleChange(listener) {
      const handler = () => listener(engine.language);
      engine.on('languageChanged', handler);
      return () => engine.off('languageChanged', handler);
    },
    t: (key, options = {}) => String(engine.t(key, options)),
  };
}

let storage;
try { storage = globalThis.window?.longLocale ?? globalThis.window?.localStorage; } catch { /* Blocked storage. */ }
export const { getLocale, setLocale, onLocaleChange, t } = createLocale(storage);
