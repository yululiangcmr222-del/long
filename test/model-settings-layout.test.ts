import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { bindTranslatedAttribute } from '../apps/web/src/shared/tool-locale.js';
import { t } from '@long/shared/i18n';
import { runInNewContext } from 'node:vm';

test('settings show only the selected editor, including an empty catalog', () => {
  const source = readFileSync(new URL('../apps/web/src/shared/model-settings.js', import.meta.url), 'utf8');
  const render = source.slice(source.indexOf('  function render()'), source.indexOf('  function renderDefaults()'));
  for (const state of ['configured', 'connection-only', 'empty']) {
    const empty = state === 'empty';
    const noModel = state !== 'configured';
    for (const view of ['provider', 'model', 'default']) {
      const nodes = new Map<string, any>();
      const $ = (id: string) => {
        if (!nodes.has(id)) nodes.set(id, { hidden: false, querySelectorAll: () => [] });
        return nodes.get(id);
      };
      runInNewContext(`${render}\nrender();`, {
        $, t, bindTranslatedAttribute, view, editable: true, saving: false,
        provider: () => empty ? undefined : { id: 'one', name: 'One', models: [{}] },
        model: () => noModel ? undefined : { id: 'model' },
        key: { dataset: {}, setAttribute() {} }, renderNavigation() {}, renderDefaults() {},
      });
      assert.equal($('settings-default-panel').hidden, view !== 'default');
      assert.equal($('settings-provider-panel').hidden, empty || view !== 'provider');
      assert.equal($('settings-model-panel').hidden, noModel || view !== 'model');
      assert.equal($('settings-empty').hidden, !empty || view === 'default');
    }
  }
});
