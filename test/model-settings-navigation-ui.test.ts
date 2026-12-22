import assert from 'node:assert/strict';
import test from 'node:test';
import {
  leaveEditor,
  navigationEntries,
  type ModelDraft,
} from '../apps/web/src/settings/modelDraft.ts';

function draft(): ModelDraft {
  return {
    version: 2,
    defaultModel: '',
    providers: [
      { id: 'alpha', name: 'Alpha', baseUrl: 'https://a.invalid', models: [{ id: 'a', name: 'A' }] },
      { id: 'beta', name: 'Beta', baseUrl: 'https://b.invalid', models: [{ id: 'b', name: 'B' }] },
    ],
  };
}

test('navigation entries point at providers and models with stable keys across renames', () => {
  const value = draft();
  const before = navigationEntries(value);
  assert.deepEqual(before.map((entry) => entry.title), ['Alpha', 'A', 'Beta', 'B']);
  value.providers[0]!.name = 'Alpha 2';
  value.providers[0]!.models[0]!.name = 'A 2';
  const after = navigationEntries(value);
  assert.deepEqual(after.map((entry) => entry.title), ['Alpha 2', 'A 2', 'Beta', 'B']);
  assert.deepEqual(after.map((entry) => entry.key), before.map((entry) => entry.key));
  assert.deepEqual(after.map((entry) => [entry.providerIndex, entry.modelIndex]), [[0, null], [0, 0], [1, null], [1, 0]]);
});

test('selecting another entry drops an untouched placeholder model first', () => {
  const value: ModelDraft = {
    version: 2,
    defaultModel: '',
    providers: [{ id: 'p', baseUrl: 'https://x.invalid', models: [{ id: '', name: '', tokenParameter: 'max_tokens' }, { id: 'real', name: 'real' }] }],
  };
  assert.equal(leaveEditor(value, 0, 0), true);
  assert.equal(value.providers[0]!.models.length, 1);
  assert.equal(value.providers[0]!.models[0]!.id, 'real');
  assert.equal(leaveEditor(value, 0, 0), false);
});
