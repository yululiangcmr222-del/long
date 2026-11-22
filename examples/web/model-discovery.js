/** Merge discovered IDs without losing metadata on configured models. */
export function mergeDiscoveredModels(provider, ids, limit = 200) {
  const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))];
  let added = 0;
  for (const id of unique) {
    if (provider.models.some((model) => model.id === id)) continue;
    if (provider.models.length >= limit) break;
    provider.models.push({ id, name: id, tokenParameter: 'max_tokens' });
    added++;
  }
  const selected = provider.models.findIndex((model) => unique.includes(model.id));
  return { added, selected, omitted: unique.filter((id) => !provider.models.some((model) => model.id === id)).length };
}
