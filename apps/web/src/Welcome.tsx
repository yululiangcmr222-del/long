import { t } from '@long/shared/i18n';
import { CircleCheck, Folder, Sparkles } from 'lucide-react';
import { Mark } from './Logo';
import { cn } from './lib/utils';

export const SUGGESTIONS = [
  { title: 'home.suggestion.explore.title', body: 'home.suggestion.explore.body', prompt: 'home.suggestion.explore.prompt' },
  { title: 'home.suggestion.review.title', body: 'home.suggestion.review.body', prompt: 'home.suggestion.review.prompt' },
  { title: 'home.suggestion.tests.title', body: 'home.suggestion.tests.body', prompt: 'home.suggestion.tests.prompt' },
] as const;

const CARD_ICONS = [Folder, Sparkles, CircleCheck];

export function WelcomeHero() {
  return <section className="empty reader-home mx-auto flex w-full max-w-[var(--max-width)] flex-col items-center justify-center gap-1.5 text-center text-muted-foreground">
    <Mark className="welcome-mark mb-3.5 size-12 text-foreground"/>
    <div className="welcome-copy"><h2 className="m-0 text-[26px] font-semibold leading-[1.3] tracking-[-0.4px] text-foreground">{t('chat.welcome')}</h2><p className="mt-1.5 text-[13px] text-muted-foreground">{t('home.hint')}</p></div>
  </section>;
}

export function HomeSuggestions({ onPick, after = false }: { onPick?: (prompt: string) => void; after?: boolean }) {
  return <section
    className={cn(
      'home-suggestions mx-auto grid w-full grid-cols-1 gap-2 sm:grid-cols-3',
      after
        ? 'home-after mb-auto mt-6 px-[max(20px,calc((100%_-_672px)/2))]'
        : 'mt-6 max-w-[672px] px-4',
    )}
    aria-label={t('home.suggestions')}
  >
    {SUGGESTIONS.map((item, index) => {
      const Icon = CARD_ICONS[index];
      return <button
        key={item.title}
        type="button"
        className="suggestion-card group flex flex-col items-start gap-1 rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:bg-accent"
        onClick={() => onPick?.(t(item.prompt))}
      >
        <Icon aria-hidden="true" strokeWidth={1.8} className="card-ic mb-1 size-4 text-muted-foreground"/>
        <strong className="text-sm font-medium leading-normal">{t(item.title)}</strong>
        <span className="text-xs leading-normal text-muted-foreground">{t(item.body)}</span>
      </button>;
    })}
  </section>;
}

export function Welcome({ onPick }: { onPick?: (prompt: string) => void }) {
  return <>
    <WelcomeHero />
    <HomeSuggestions onPick={onPick} />
  </>;
}
