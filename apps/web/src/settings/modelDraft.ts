export type ModelEntry = {
  id: string;
  name?: string;
  tokenParameter?: string;
  autoCompact?: boolean;
  maxSummaryTokens?: number;
  reserveTokens?: number;
  keepRecentTokens?: number;
  contextWindow?: number;
  maxOutputTokens?: number;
  temperature?: number;
  reasoningEffort?: string;
  [key: string]: unknown;
};

export type ProviderEntry = {
  id: string;
  name?: string;
  api?: string;
  baseUrl: string;
  apiKey?: string;
  apiKeyEnv?: string;
  hasApiKey?: boolean;
  models: ModelEntry[];
  [key: string]: unknown;
};

export type CompactionDraft = {
  autoCompact?: boolean;
  maxSummaryTokens?: number;
  reserveTokens?: number;
  keepRecentTokens?: number;
};

export type ModelDraft = {
  version: number;
  providers: ProviderEntry[];
  defaultModel: string;
  compaction?: CompactionDraft;
};

export type SettingsView = 'provider' | 'model' | 'default';

export function modelRef(provider: ProviderEntry, model: ModelEntry): string {
  return `${provider.id}/${model.id}`;
}

export function newModel(id = ''): ModelEntry {
  return { id, name: id, tokenParameter: 'max_tokens' };
}

export function providerAt(draft: ModelDraft | undefined, pi: number): ProviderEntry | undefined {
  return draft?.providers[pi];
}

export function modelAt(draft: ModelDraft | undefined, pi: number, mi: number): ModelEntry | undefined {
  return draft?.providers[pi]?.models[mi];
}

/** An untouched placeholder row: no id, no name, no settings. */
export function isEmptyDraftModel(model: ModelEntry): boolean {
  return !model.id && !model.name
    && Object.keys(model).every((key) => ['id', 'name', 'tokenParameter'].includes(key))
    && model.tokenParameter === 'max_tokens';
}

/**
 * Leaving an editor drops an untouched placeholder so cancelled model adds do
 * not leave empty rows behind. Returns true when the current model was removed.
 */
export function leaveEditor(draft: ModelDraft, pi: number, mi: number): boolean {
  const provider = providerAt(draft, pi);
  const model = modelAt(draft, pi, mi);
  if (!provider || !model || !isEmptyDraftModel(model)) return false;
  provider.models.splice(mi, 1);
  return true;
}

/** Locates the first model without an id so save can jump to it. */
export function validateDraft(draft: ModelDraft): { ok: true } | { ok: false; pi: number; mi: number } {
  for (let pi = 0; pi < draft.providers.length; pi++) {
    const invalid = draft.providers[pi]!.models.findIndex((model) => !model.id.trim());
    if (invalid >= 0) return { ok: false, pi, mi: invalid };
  }
  return { ok: true };
}

export type NavigationEntry = {
  key: string;
  title: string;
  providerIndex: number;
  modelIndex: number | null;
  provider: ProviderEntry;
};

/** Rail entries for providers and their models; keys stay stable while names change. */
export function navigationEntries(draft: ModelDraft | undefined): NavigationEntry[] {
  if (!draft) return [];
  return draft.providers.flatMap((provider, providerIndex) => [
    {
      key: `p:${providerIndex}:${provider.id}`,
      title: provider.name || provider.id,
      providerIndex,
      modelIndex: null,
      provider,
    },
    ...provider.models.map((model, modelIndex) => ({
      key: `m:${providerIndex}:${modelIndex}:${model.id}`,
      title: model.name || model.id,
      providerIndex,
      modelIndex,
      provider,
    })),
  ]);
}

export function defaultOptions(draft: ModelDraft | undefined): Array<[string, string]> {
  if (!draft) return [];
  return draft.providers.flatMap((provider) => provider.models
    .filter((model) => model.id.trim())
    .map((model): [string, string] => [
      modelRef(provider, model),
      `${provider.name} / ${model.name || model.id}`,
    ]));
}

/** Keeps `defaultModel` pointing at the edited model when its provider/model is renamed. */
export function retargetDefault(draft: ModelDraft, previous: string, next: string): void {
  if (previous && draft.defaultModel === previous) draft.defaultModel = next;
}

/** Which editor panels are visible for the current selection. */
export function visiblePanel(view: SettingsView, hasProvider: boolean, hasModel: boolean) {
  return {
    empty: !hasProvider && view !== 'default',
    provider: hasProvider && view === 'provider',
    model: hasProvider && view === 'model' && hasModel,
    defaults: view === 'default',
  };
}
