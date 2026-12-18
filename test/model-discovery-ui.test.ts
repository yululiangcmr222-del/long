import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeDiscoveredModels } from '../apps/web/src/shared/model-discovery.js';

test('discovered models populate and select a real returned ID while preserving metadata', () => {
  const existing = { id: 'existing', name: 'My model', tokenParameter: 'max_tokens', contextWindow: 8192 };
  const provider = { models: [{ id: 'model-id', name: 'model-id', tokenParameter: 'max_tokens' }, existing] };
  const result = mergeDiscoveredModels(provider, ['new-model', 'existing', 'new-model']);
  assert.equal(result.added, 1);
  assert.equal(provider.models[result.selected]?.id, 'existing');
  assert.equal(provider.models[1], existing);
  assert.equal(provider.models[2]?.id, 'new-model');
});

test('discovery selects the newly added model instead of leaving placeholder fields', () => {
  const provider = { models: [{ id: 'model-id', name: 'model-id', tokenParameter: 'max_tokens' }] };
  const result = mergeDiscoveredModels(provider, ['deepseek-chat']);
  assert.equal(result.selected, 1);
  assert.equal(provider.models[result.selected]?.name, 'deepseek-chat');
});

test('discovery bounds additions, reports omissions and handles empty results', () => {
  const provider = { models: [{ id: 'a', name: 'a', tokenParameter: 'max_tokens' }] };
  assert.deepEqual(mergeDiscoveredModels(provider, ['b', 'c'], 2), { added: 1, selected: 1, omitted: 1 });
  assert.deepEqual(mergeDiscoveredModels(provider, []), { added: 0, selected: -1, omitted: 0 });
});
