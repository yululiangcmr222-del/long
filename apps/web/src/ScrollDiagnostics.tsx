import { useState } from 'react';
import { t } from '@long/shared/i18n';
import { Button } from './components/ui/button';

export type ScrollDiagnosticsController = {
  mark: () => void;
  exportDiagnostics: () => void;
} | null;

export function ScrollDiagnostics({ diagnostics }: { diagnostics: ScrollDiagnosticsController }) {
  const [marked, setMarked] = useState(false);
  if (!diagnostics) return null;
  return (
    <div data-scroll-diagnostics="true" className="ml-auto flex min-w-0 max-w-full items-center gap-2 overflow-auto rounded-lg border border-border bg-muted/40 px-2 py-1 text-xs">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => {
          diagnostics.mark();
          setMarked(true);
        }}
      >
        {marked ? t('settings.markedDiagnostic') : t('settings.markDiagnostic')}
      </Button>
      <Button type="button" variant="ghost" size="xs" onClick={() => diagnostics.exportDiagnostics()}>
        {t('settings.exportDiagnostic')}
      </Button>
    </div>
  );
}
