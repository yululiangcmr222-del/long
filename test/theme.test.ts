import test from 'node:test';
import assert from 'node:assert/strict';

test('renderer theme mode is forwarded to the desktop bridge and persists', async () => {
  const calls: string[] = [];
  const saved = new Map<string, string>([['long-theme', 'dark']]);
  const scope = globalThis as unknown as Record<string, unknown>;
  const originals = {
    window: scope.window, document: scope.document, localStorage: scope.localStorage, BroadcastChannel: scope.BroadcastChannel,
  };
  const dataset: Record<string, string> = {};
  scope.window = {
    longTheme: { get: () => 'system', set: (value: string) => { calls.push(value); return value; } },
    addEventListener: () => {},
  };
  scope.document = { documentElement: { dataset } };
  scope.localStorage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
  scope.BroadcastChannel = undefined;
  try {
    const theme = await import(`../apps/web/src/theme.ts?desktop-theme-test=${Date.now()}`);
    theme.initTheme();
    assert.equal(theme.getThemeMode(), 'dark');
    assert.equal(theme.resolvedTheme(), 'dark');
    assert.equal(dataset.theme, 'dark');
    assert.deepEqual(calls, ['dark']);

    theme.setThemeMode('light');
    assert.equal(theme.getThemeMode(), 'light');
    assert.equal(dataset.theme, 'light');
    assert.equal(saved.get('long-theme'), 'light');
    assert.deepEqual(calls, ['dark', 'light']);
  } finally {
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete scope[key];
      else scope[key] = value;
    }
  }
});

test('desktop preference bootstraps a renderer without stored theme', async () => {
  const calls: string[] = [];
  const saved = new Map<string, string>();
  const scope = globalThis as unknown as Record<string, unknown>;
  const originals = {
    window: scope.window, document: scope.document, localStorage: scope.localStorage, BroadcastChannel: scope.BroadcastChannel,
  };
  const dataset: Record<string, string> = {};
  scope.window = {
    longTheme: { get: () => 'dark', set: (value: string) => { calls.push(value); return value; } },
    addEventListener: () => {},
  };
  scope.document = { documentElement: { dataset } };
  scope.localStorage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
  scope.BroadcastChannel = undefined;
  try {
    const theme = await import(`../apps/web/src/theme.ts?desktop-theme-bootstrap-test=${Date.now()}`);
    theme.initTheme();
    assert.equal(theme.getThemeMode(), 'dark');
    assert.equal(dataset.theme, 'dark');
    assert.equal(saved.get('long-theme'), 'dark');
    assert.deepEqual(calls, ['dark']);
  } finally {
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete scope[key];
      else scope[key] = value;
    }
  }
});
