export type ThemeMode = 'system' | 'light' | 'dark';

declare global {
  interface Window { longTheme?: { get: () => ThemeMode; set: (value: ThemeMode) => ThemeMode | null } }
}

const KEY = 'long-theme';
const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('long-theme') : null;
const listeners = new Set<(mode: ThemeMode) => void>();
let mode: ThemeMode = 'system';
let started = false;

function normalize(value: string | null): ThemeMode {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function getThemeMode(): ThemeMode { return mode; }

export function resolvedTheme(): 'light' | 'dark' {
  if (mode === 'system') return media?.matches ? 'dark' : 'light';
  return mode;
}

export function applyTheme() {
  document.documentElement.dataset.theme = resolvedTheme();
  // Keep the native window frame (including the Windows title bar/border) in
  // step with the renderer. In system mode main uses nativeTheme 'system'.
  try { window.longTheme?.set(mode); } catch { /* The browser client has no desktop bridge. */ }
}

function notify() {
  for (const listener of listeners) listener(mode);
}

export function onThemeChange(listener: (mode: ThemeMode) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setThemeMode(next: ThemeMode, broadcast = true) {
  mode = next;
  try { localStorage.setItem(KEY, next); } catch { /* Storage may be disabled. */ }
  applyTheme();
  notify();
  if (broadcast) channel?.postMessage(next);
}

export function initTheme() {
  if (started || typeof document === 'undefined') return;
  started = true;
  let stored: string | null = null;
  try { stored = localStorage.getItem(KEY); } catch { /* Storage may be disabled. */ }
  let desktopMode: ThemeMode | undefined;
  try { desktopMode = window.longTheme?.get(); } catch { /* Browser or unavailable preload. */ }
  mode = normalize(stored ?? desktopMode ?? null);
  if (stored === null && desktopMode) {
    try { localStorage.setItem(KEY, mode); } catch { /* Keep the desktop preference in memory. */ }
  }
  applyTheme();
  media?.addEventListener('change', () => {
    if (mode !== 'system') return;
    applyTheme();
    notify();
  });
  window.addEventListener('storage', event => {
    if (event.key !== KEY) return;
    mode = normalize(event.newValue);
    applyTheme();
    notify();
  });
  channel?.addEventListener('message', event => {
    mode = normalize(event.data);
    applyTheme();
    notify();
  });
}
