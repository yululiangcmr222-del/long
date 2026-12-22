import { useMemo } from 'react';
import {
  ModelSelectorContent,
  ModelSelectorList,
  ModelSelectorRoot,
  ModelSelectorSearch,
  ModelSelectorTrigger,
  useModelSelectorEfforts,
  type ModelOption,
} from '@/components/model-selector.aui';
import { ProviderIcon } from '../providerIcons';
import { openSettings } from '../settingsBus';
import { cn } from '../lib/utils';
import { t } from '@long/shared/i18n';
import type { Info } from '../api';

const EFFORTS = [
  { id: 'default', name: 'Default' },
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
];

/** Effort control rendered inside the official model popover. */
function EffortControl() {
  const { efforts, effort, setEffort } = useModelSelectorEfforts();
  if (!efforts?.length) return null;
  return (
    <div className="flex items-center justify-between gap-2 border-t border-border px-2 py-1.5" data-slot="model-selector-effort">
      <span className="text-muted-foreground text-xs">{t('settings.effort')}</span>
      <div className="flex items-center gap-0.5" role="radiogroup" aria-label={t('settings.effort')}>
        {efforts.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={effort === option.id}
            data-checked={effort === option.id || undefined}
            data-effort={option.id}
            className={cn(
              'rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
              effort === option.id && 'bg-accent font-medium text-accent-foreground',
            )}
            onClick={() => setEffort(option.id)}
          >
            {option.name}
          </button>
        ))}
      </div>
    </div>
  );
}

// Keeps the catalog across transient /api/info failures so an open popover
// never unmounts mid-interaction.
let lastInfo: Info | undefined;

type Props = {
  info?: Info;
  model?: string;
  thinking?: string;
  disabled?: boolean;
  choose: (model: string) => void;
  setThinking: (thinking: string) => void;
};

/** assistant-ui model selector wired to Long's catalog, effort and settings entry. */
export function LongModelSelector({ info: infoProp, model, thinking, disabled, choose, setThinking }: Props) {
  if (infoProp) lastInfo = infoProp;
  const info = infoProp ?? lastInfo;
  const catalog = info?.modelCatalog ?? [];
  // Order and identity stay stable across snapshot refreshes so an open popover
  // never reorders its rows under the pointer.
  const signature = [catalog.map((entry) => [entry.key, entry.name, entry.providerName].join('|')).join(';'), (info?.models ?? []).join(';'), info?.model ?? ''].join('#');
  const models = useMemo<ModelOption[]>(() => {
    if (catalog.length) {
      return [...catalog]
        .sort((a, b) => (a.providerName || a.key).localeCompare(b.providerName || b.key) || (a.name || a.id).localeCompare(b.name || b.id))
        .map((entry) => ({
          id: entry.key,
          name: entry.name || entry.id,
          description: entry.providerName,
          icon: <ProviderIcon modelKey={entry.key} providerName={entry.providerName} className="size-3.5" />,
          keywords: [entry.id, entry.providerName],
          efforts: EFFORTS,
        }));
    }
    const keys = info?.models?.length ? info.models : [info?.model ?? 'default'];
    return keys.map((key) => ({
      id: key,
      name: key,
      description: key.split('/')[0],
      icon: <ProviderIcon modelKey={key} className="size-3.5" />,
      efforts: EFFORTS,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  if (!info) return null;

  const requested = model ?? info.model;
  const selected = models.some((entry) => entry.id === requested)
    ? requested
    : catalog.find((entry) => entry.id === requested)?.key ?? requested;

  return (
    <div className={cn('flex min-w-0 items-center', disabled && 'pointer-events-none opacity-50')} data-model-selector data-value={selected}>
      <ModelSelectorRoot
        models={models}
        value={selected}
        onValueChange={(value) => { if (!disabled) choose(value); }}
        effort={thinking ?? 'default'}
        onEffortChange={(value) => { if (!disabled) setThinking(value); }}
      >
        <ModelSelectorTrigger
          variant="ghost"
          size="sm"
          aria-disabled={disabled || undefined}
          data-disabled={disabled || undefined}
          className="max-w-[200px]"
        />
        <ModelSelectorContent align="end" className="w-72">
          <ModelSelectorSearch placeholder={t('settings.searchModel')} />
          <ModelSelectorList />
          <EffortControl />
          <div className="border-t border-border p-1">
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => openSettings('models')}
            >
              {t('settings.configureModels')}
            </button>
          </div>
        </ModelSelectorContent>
      </ModelSelectorRoot>
    </div>
  );
}
