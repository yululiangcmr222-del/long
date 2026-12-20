export type SettingsTab = 'general' | 'models' | 'skills';

const EVENT = 'long:open-settings';

/** Opens the settings dialog on the requested tab from anywhere in the app. */
export function openSettings(tab: SettingsTab = 'models') {
  window.dispatchEvent(new CustomEvent<SettingsTab>(EVENT, { detail: tab }));
}

export function onOpenSettings(handler: (tab: SettingsTab) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<SettingsTab>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
