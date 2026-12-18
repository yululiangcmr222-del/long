import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bindTranslatedText } from '../apps/web/src/shared/tool-locale.js';
import { t } from '@long/shared/i18n';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../apps/web/src/shared/model-settings.js', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('  function leaveEditor()'), source.indexOf('  function renderNavigation()'));

test('leaving an untouched model removes only the empty draft, not real IDs or edited metadata', () => {
  for (const m of [
    { id: '', name: '', tokenParameter: 'max_tokens' },
    { id: 'model-id', name: 'model-id', tokenParameter: 'max_tokens' },
    { id: '', name: '', tokenParameter: 'max_tokens', temperature: 0 },
  ]) {
    const p = { models: [m] };
    runInNewContext(`${helpers}\nleaveEditor();`, { capture() {}, provider: () => p, model: () => m, mi: 0 });
    assert.equal(p.models.length, m.id === '' && !('temperature' in m) ? 0 : 1);
  }
});

test('save locates unfinished models in other providers before sending the catalog', () => {
  const context = { t, bindTranslatedText,
    draft: { providers: [{ models: [{ id: '' }] }, { models: [{ id: 'valid' }] }] },
    pi: 1, mi: 0, view: 'provider', error: { textContent: '', dataset: {} },
    capture() {}, render() {}, $: () => ({ focus() {} }),
  };
  assert.equal(runInNewContext(`${helpers}\nvalidateDraft();`, context), false);
  assert.equal(context.pi, 0);
  assert.equal(context.view, 'model');
  assert.match(context.error.textContent, /模型 ID/);
});
