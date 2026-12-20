import { useSyncExternalStore } from 'react';
import { Select } from './components/ui/select';
import { getLocale, onLocaleChange, setLocale, t } from '@long/shared/i18n';
import { getThemeMode, onThemeChange, setThemeMode } from './theme';

function useAppearanceSettings() {
  const theme = useSyncExternalStore(onThemeChange, getThemeMode);
  const locale = useSyncExternalStore(onLocaleChange, getLocale);
  return { theme, locale };
}

const ROW = 'general-row flex min-h-[68px] items-center gap-4 px-[18px] py-3.5 max-[760px]:flex-wrap max-[760px]:gap-3 max-[760px]:px-4';
const CARD = 'general-card overflow-hidden rounded-xl border border-border/75 bg-background shadow-[0_1px_2px_rgb(0_0_0/3%)]';
const LABEL = 'general-section-label mb-2 pl-0.5 text-xs font-medium text-muted-foreground';
const ROW_MAIN = 'general-row-main min-w-0 flex-1';
const THEME_BTN = 'h-8 rounded-md border-0 bg-transparent px-3 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-sm';

export function AppearanceSettings() {
  const { theme, locale } = useAppearanceSettings();
  return (
    <div className="settings-general-body h-full w-full max-w-[760px] overflow-auto px-7 pb-7 pt-6 max-[760px]:px-3.5 max-[760px]:pb-5 max-[760px]:pt-2">
      <div className={LABEL}>{t('settings.appearance')}</div>
      <div className={CARD}>
        <div className={ROW}>
          <div className={ROW_MAIN}><strong className="block text-sm font-semibold leading-snug">{t('settings.theme')}</strong><span className="mt-0.5 block text-[13px] leading-normal text-muted-foreground">{t('settings.themeHelp')}</span></div>
          <div className="general-row-ctl flex flex-none items-center gap-2">
            <div className="theme-seg inline-flex min-h-9 items-center gap-0.5 rounded-lg bg-muted p-0.5" role="group" aria-label={t('settings.theme')}>
              <button className={THEME_BTN} type="button" data-theme-mode="system" aria-pressed={theme === 'system'} onClick={() => setThemeMode('system')}>{t('settings.themeSystem')}</button>
              <button className={THEME_BTN} type="button" data-theme-mode="light" aria-pressed={theme === 'light'} onClick={() => setThemeMode('light')}>{t('settings.themeLight')}</button>
              <button className={THEME_BTN} type="button" data-theme-mode="dark" aria-pressed={theme === 'dark'} onClick={() => setThemeMode('dark')}>{t('settings.themeDark')}</button>
            </div>
          </div>
        </div>
        <div className={ROW}>
          <div className={ROW_MAIN}><strong className="block text-sm font-semibold leading-snug">{t('settings.language')}</strong><span className="mt-0.5 block text-[13px] leading-normal text-muted-foreground">{t('settings.languageHelp')}</span></div>
          <div className="general-row-ctl flex flex-none items-center gap-2">
            <Select
              id="ui-locale"
              className="h-9 min-w-[170px] border-border-strong bg-transparent px-3.5 pr-8 text-sm focus-visible:border-muted focus-visible:ring-3 focus-visible:ring-muted/40"
              value={locale}
              onValueChange={value => setLocale(value === 'en' ? 'en' : 'zh-CN')}
              ariaLabel={t('language.label')}
              options={[
                { value: 'zh-CN', label: t('language.chinese') },
                { value: 'en', label: t('language.english') },
              ]}
            />
          </div>
        </div>
      </div>
      <div className={`${LABEL} mt-6`}>{t('settings.appearancePreview')}</div>
      <div className={`${CARD} general-preview-card px-5 py-[18px]`}>
        <div className="theme-preview flex h-[130px] overflow-hidden rounded-[10px] border border-border bg-muted/40" aria-hidden="true">
          <div className="tp-side flex w-[86px] flex-col gap-[7px] border-r border-border bg-muted/40 p-3 [&>i]:block [&>i]:h-1.5 [&>i]:rounded-sm [&>i]:bg-foreground/15 [&>i:first-child]:w-7 [&>i:first-child]:bg-foreground/75"><i /><i /><i /><i /></div>
          <div className="tp-main flex flex-1 flex-col gap-[9px] bg-background p-3.5 [&>i]:block [&>i]:h-2 [&>i]:rounded [&>i]:bg-foreground/10 [&>i:first-child]:w-[42%] [&>i:nth-child(2)]:w-[72%]"><i /><i /><div className="tp-card mt-auto h-[34px] rounded-lg border border-border bg-background shadow-sm" /></div>
        </div>
      </div>
      <div className={`${LABEL} mt-6`}>{t('settings.about')}</div>
      <div className={CARD}>
        <div className={ROW}><div className={ROW_MAIN}><strong className="block text-sm font-semibold leading-snug">Long</strong><span className="mt-0.5 block text-[13px] leading-normal text-muted-foreground">{t('settings.modeLocal')}</span></div></div>
        <div className={ROW}><div className={ROW_MAIN}><strong className="block text-sm font-semibold leading-snug">{t('settings.version')}</strong><span className="mt-0.5 block text-[13px] leading-normal text-muted-foreground">0.1.0</span></div></div>
      </div>
    </div>
  );
}
