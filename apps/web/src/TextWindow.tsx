import { useMemo, useState } from 'react';
import { splitBlocks } from './blocks';
import type { ReactNode } from 'react';
import { t } from '../../../examples/web/i18n.js';
import { windowSize, windowText } from './output';

export function TextWindow({text,live=false,format}:{text:string;live?:boolean;format?:(value:string)=>ReactNode}) {
  const formatted=!!format;
  const parts=useMemo(()=>formatted?splitBlocks(text):undefined,[text,formatted]);
  const [selected,select] = useState<number|null>(live ? null : 0);
  const last = Math.max(0,(parts?.length??Math.ceil(text.length/windowSize))-1);
  const page = Math.min(last,selected ?? last);
  const [failed,setFailed] = useState(false);
  return <div className="reader-window">
    {last>0 && <div className="reader-pages">
      <button className="button" disabled={!page} onClick={()=>select(page-1)}>{t('reader.prevPart')}</button>
      <span>{page+1} / {last+1}</span>
      <button className="button" disabled={page===last} onClick={()=>select(page+1)}>{t('reader.nextPart')}</button>
      <button className="button" data-output-last onClick={()=>select(null)}>{t('reader.lastPart')}</button>
      <button className="button" onClick={async()=>{
        try { await navigator.clipboard.writeText(text); setFailed(false); }
        catch { setFailed(true); }
      }}>{t('reader.copyAll')}</button>
      {failed && <span role="alert">{t('reader.failed')}</span>}
    </div>}
    {parts?.[page]?.markdown && format ? <div key={page} data-output-window>{format(parts[page]!.display??parts[page]!.text)}</div>
      : <pre key={page} data-output-window>{parts?.[page]?.text??windowText(text,page)}</pre>}
  </div>;
}
