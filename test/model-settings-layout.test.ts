import assert from 'node:assert/strict';
import { test } from 'node:test';
import { visiblePanel, type SettingsView } from '../apps/web/src/settings/modelDraft.ts';

test('settings show only the selected editor, including an empty catalog', () => {
  for (const state of ['configured', 'connection-only', 'empty'] as const) {
    const empty = state === 'empty';
    const hasProvider = !empty;
    const hasModel = state === 'configured';
    for (const view of ['provider', 'model', 'default'] as SettingsView[]) {
      const panels = visiblePanel(view, hasProvider, hasModel);
      assert.equal(panels.defaults, view === 'default');
      assert.equal(panels.provider, hasProvider && view === 'provider');
      assert.equal(panels.model, hasModel && view === 'model');
      assert.equal(panels.empty, empty && view !== 'default');
    }
  }
});
