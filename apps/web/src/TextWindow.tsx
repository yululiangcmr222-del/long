import { useMemo, useState } from 'react';
import { splitBlocks } from './blocks';
import type { ReactNode } from 'react';
import { t } from '@long/shared/i18n';
import { windowSize, windowText } from './output';
import { Button } from './components/ui/button';

export function TextWindow({text,live=false,format}:{text:string;live?:boolean;format?:(value:string)=>ReactNode}) {
  const formatted=!!format;
  const parts=useMemo(()=>formatted?splitBlocks(text):undefined,[text,formatted]);
  const [selected,select] = useState<number|null>(live ? null : 0);
  const last = Math.max(0,(parts?.length??Math.ceil(text.length/windowSize))-1);
  const page = Math.min(last,selected ?? last);
  const [failed,setFailed] = useState(false);
  return <div className="reader-window min-w-0 max-w-full">
    {last>0 && <div className="reader-pages flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={!page} onClick={()=>select(page-1)}>{t('reader.prevPart')}</Button>
      <span className="text-xs text-muted-foreground">{page+1} / {last+1}</span>
      <Button type="button" variant="outline" size="sm" disabled={page===last} onClick={()=>select(page+1)}>{t('reader.nextPart')}</Button>
      <Button type="button" variant="outline" size="sm" data-output-last onClick={()=>select(null)}>{t('reader.lastPart')}</Button>
      <Button type="button" variant="outline" size="sm" onClick={async()=>{
        try { await navigator.clipboard.writeText(text); setFailed(false); }
        catch { setFailed(true); }
      }}>{t('reader.copyAll')}</Button>
      {failed && <span role="alert" className="text-xs text-destructive">{t('reader.failed')}</span>}
    </div>}
    {parts?.[page]?.markdown && format ? <div key={page} data-output-window>{format(parts[page]!.display??parts[page]!.text)}</div>
      : <pre key={page} data-output-window className="m-0 max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-[10px] border border-border bg-muted/50 px-3 py-2 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">{parts?.[page]?.text??windowText(text,page)}</pre>}
  </div>;
}
