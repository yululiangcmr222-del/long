import { t } from '@long/shared/i18n';
import type { EditDiffData } from './diffModel';

export function EditDiffView({ diff }: { diff: EditDiffData }) {
  return (
    <div className="edit-diff max-h-[440px] overflow-auto border-t border-border focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary [contain:layout_paint]" tabIndex={0} role="region" aria-label={t('activity.diff')}>
      <div className="edit-diff-grid grid min-w-[560px] grid-cols-[minmax(280px,1fr)_minmax(280px,1fr)] font-mono text-[11px] leading-normal">
        <div className="edit-diff-heading border-b border-border bg-card px-2 py-1 text-muted-foreground">{t('activity.before')}</div>
        <div className="edit-diff-heading border-b border-border bg-card px-2 py-1 text-muted-foreground">{t('activity.after')}</div>
        {diff.rows.map((row, index) => {
          if (row.kind === 'gap') {
            return (
              <div className="edit-diff-gap col-span-full border-y border-border bg-card px-2 py-0.5 text-muted-foreground" key={index}>
                {Number.isSafeInteger(row.unchangedLines)
                  ? t('feedback.unchangedLines', { lines: row.unchangedLines })
                  : row.oldText}
              </div>
            );
          }
          const changed = row.kind === 'change';
          const oldChanged = changed && row.oldLine !== null;
          const newChanged = changed && row.newLine !== null;
          return (
            <div key={index} className="contents">
              <div className={`edit-diff-cell grid grid-cols-[4ch_2ch_minmax(0,1fr)] border-r border-border px-2${oldChanged ? ' edit-diff-old bg-[color-mix(in_srgb,#e5484d_12%,var(--surface))]' : ''}`}>
                <span className="edit-diff-line select-none pr-1 text-right text-muted-foreground">{row.oldLine === null ? '' : String(row.oldLine)}</span>
                <span className={`edit-diff-sign select-none pr-1 text-right text-muted-foreground${oldChanged ? ' text-[#c9373c]' : ''}`}>{oldChanged ? '−' : ''}</span>
                <code className="edit-diff-code whitespace-pre-wrap bg-transparent p-0 [font:inherit] text-foreground [border:0] [overflow-wrap:anywhere]">{row.oldText ?? ''}</code>
              </div>
              <div className={`edit-diff-cell grid grid-cols-[4ch_2ch_minmax(0,1fr)] border-r border-border px-2${newChanged ? ' edit-diff-new bg-[color-mix(in_srgb,#30a46c_14%,var(--surface))]' : ''}`}>
                <span className="edit-diff-line select-none pr-1 text-right text-muted-foreground">{row.newLine === null ? '' : String(row.newLine)}</span>
                <span className={`edit-diff-sign select-none pr-1 text-right text-muted-foreground${newChanged ? ' text-[#23834f]' : ''}`}>{newChanged ? '+' : ''}</span>
                <code className="edit-diff-code whitespace-pre-wrap bg-transparent p-0 [font:inherit] text-foreground [border:0] [overflow-wrap:anywhere]">{row.newText ?? ''}</code>
              </div>
            </div>
          );
        })}
        {diff.eof && diff.eof.before !== diff.eof.after && (
          <div className="edit-diff-gap col-span-full border-y border-border bg-card px-2 py-0.5 text-muted-foreground">{t(diff.eof.after ? 'activity.newlineAdded' : 'activity.newlineRemoved')}</div>
        )}
        {!diff.rows.length && !diff.truncated && !diff.eof && <div className="edit-diff-gap col-span-full border-y border-border bg-card px-2 py-0.5 text-muted-foreground">{t('activity.unchanged')}</div>}
        {diff.truncated && <div className="edit-diff-gap col-span-full border-y border-border bg-card px-2 py-0.5 text-muted-foreground">{t('activity.truncated')}</div>}
      </div>
    </div>
  );
}
