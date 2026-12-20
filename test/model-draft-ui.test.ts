import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultOptions,
  leaveEditor,
  newModel,
  retargetDefault,
  validateDraft,
  type ModelDraft,
} from '../apps/web/src/settings/modelDraft.ts';

const draft = (models: Record<string, unknown>[]): ModelDraft => ({
  version: 2,
  defaultModel: '',
  providers: [{ id: 'p', name: 'P', baseUrl: 'https://example.invalid/v1', models: models as never }],
});

test('leaving an untouched model removes only the empty draft, not real IDs or edited metadata', () => {
  for (const model of [
    { id: '', name: '', tokenParameter: 'max_tokens' },
    { id: 'model-id', name: 'model-id', tokenParameter: 'max_tokens' },
    { id: '', name: '', tokenParameter: 'max_tokens', temperature: 0 },
  ]) {
    const value = draft([model]);
    leaveEditor(value, 0, 0);
    assert.equal(value.providers[0]!.models.length, model.id === '' && !('temperature' in model) ? 0 : 1);
  }
});

test('save locates unfinished models in other providers before sending the catalog', () => {
  const value: ModelDraft = {
    version: 2,
    defaultModel: '',
    providers: [
      { id: 'a', baseUrl: 'https://a.invalid', models: [newModel('')] },
      { id: 'b', baseUrl: 'https://b.invalid', models: [newModel('valid')] },
    ],
  };
  const result = validateDraft(value);
  assert.deepEqual(result, { ok: false, pi: 0, mi: 0 });
});

test('valid catalog keeps every model and lists default options', () => {
  const value: ModelDraft = {
    version: 2,
    defaultModel: 'p/m1',
    providers: [{ id: 'p', name: 'Provider', baseUrl: 'https://x.invalid/v1', models: [newModel('m1'), { id: 'm2', name: 'Model 2' }] }],
  };
  assert.deepEqual(validateDraft(value), { ok: true });
  assert.deepEqual(defaultOptions(value), [['p/m1', 'Provider / m1'], ['p/m2', 'Provider / Model 2']]);
});

test('renaming a provider or model retargets the default selection', () => {
  const value: ModelDraft = {
    version: 2,
    defaultModel: 'p/m1',
    providers: [{ id: 'p', name: 'Provider', baseUrl: 'https://x.invalid/v1', models: [newModel('m1')] }],
  };
  retargetDefault(value, 'p/m1', 'p2/m1');
  assert.equal(value.defaultModel, 'p2/m1');
  retargetDefault(value, 'p/m1', 'p2/m1');
  assert.equal(value.defaultModel, 'p2/m1');
});
