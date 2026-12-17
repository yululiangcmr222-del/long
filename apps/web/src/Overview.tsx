import {useEffect, useRef, useState} from 'react';
import { getLocale,t } from '../../../examples/web/i18n.js';
import { compactionRows, describeContextBudget } from '../../../examples/web/session-overview.js';
import { api, type Snapshot } from './api';

export interface Summary {
  counts:{user:number;assistant:number;toolCalls:number;toolResults:number;total:number};
  usage:{input:number;output:number;total:number;cacheRead:number|null};
  hasUsage:boolean;
  compactionStats?: {recovered?:boolean;totalTokens?:number;recent:{tokensBefore:number;tokensAfter?:number;reason?:string;durationMs?:number;retries?:number;splitTurn?:boolean;completedAt?:string;lastUsage?:{totalTokens:number}}[]};
  contextBudget:{estimatedInputTokens:number;contextWindow:number;contextWindowSource:string;reservedOutputTokens:number}|null;
}
export function useBudget(snapshot:Snapshot,open:boolean,settings?:object){
  const key=JSON.stringify([snapshot.historyRevision,snapshot.session.updatedAt,snapshot.session.model,getLocale()]);
  const [requested,request]=useState<{key:string;settings?:object}>();
  const [attempt,retry]=useState(0);
  const immediate=requested?.key===key && requested.settings===settings;
  const defer=snapshot.pages>3&&!immediate&&!open;
  const [summary,setSummary]=useState<Summary>();
  const [failed,setFailed]=useState(false);
  const {id,model}=snapshot.session;
  const revision=snapshot.historyRevision;
  useEffect(()=>{
    setSummary(undefined);setFailed(false);
    if(defer)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      const params=new URLSearchParams({historyPage:'0',overview:'1',revision});
      void api<Summary>(`/api/sessions/${encodeURIComponent(id)}?${params}`,{signal:controller.signal,cache:'no-store'})
        .then(data=>{if(!controller.signal.aborted)setSummary(data);},()=>{if(!controller.signal.aborted)setFailed(true);});
    },immediate||open?0:1800);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[id,revision,model,key,settings,immediate,defer,attempt]);
  const budget=summary?.contextBudget;
  const estimate=describeContextBudget(budget);
  const format=(value:number)=>value.toLocaleString(getLocale(),{maximumFractionDigits:1});
  const label=budget&&estimate?.inputPercent!=null?t('overview.percentage',{percent:`${format(estimate.inputPercent)}%`,warning:estimate.high?t('overview.warningSuffix'):''}):t('overview.title');
  const title=budget?t('overview.hint',{input:format(budget.estimatedInputTokens),window:format(budget.contextWindow),default:budget.contextWindowSource==='default'?t('overview.default'):''}):t('overview.open');
  return {summary,failed,label,title,high:estimate?.high,load:()=>{if(!summary)request({key,settings});},retry:()=>retry(n=>n+1)};
}
export function Overview({snapshot,close,summary,failed,compact,retry}:{retry:()=>void;compact?:()=>void;snapshot:Snapshot;close:()=>void;summary?:Summary;failed:boolean}) {
  const panel=useRef<HTMLElement>(null);
  useEffect(()=>{
    const dismiss=(e:PointerEvent)=>{
      if(e.target instanceof Element&&!panel.current?.contains(e.target)&&!e.target.closest('[data-reader-overview]'))close();
    };
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();close();document.querySelector<HTMLElement>('[data-reader-overview]')?.focus();}};
    document.addEventListener('pointerdown',dismiss);
    document.addEventListener('keydown',escape,true);
    return ()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',escape,true);};
  },[]);
  const budget=summary?.contextBudget;
  const estimate=describeContextBudget(budget);
  const usage=summary?.hasUsage ? summary.usage : undefined;
  const counts=summary?.counts;
  const history=compactionRows(summary?.compactionStats);
  const percent=(n?:number|null)=>n==null?'—':`${n.toFixed(1)}%`;
  const values={estimate:budget?.estimatedInputTokens,window:budget?.contextWindow ? `${budget.contextWindow}${budget.contextWindowSource==='default'?t('overview.defaultWindow'):''}` : null,
    inputPercent:percent(estimate?.inputPercent),reserve:budget?.reservedOutputTokens,totalPercent:percent(estimate?.budgetPercent),warning:estimate?.status,
    input:usage?.input,output:usage?.output,cache:usage?.cacheRead,total:usage?.total,
    user:counts?.user,assistant:counts?.assistant,calls:counts?.toolCalls,results:counts?.toolResults,count:counts?.total,
    id:snapshot.session.id,path:snapshot.workspace?.path,model:snapshot.session.model};
  const groups:Record<string,(keyof typeof values)[]>={context:['estimate','window','inputPercent','reserve','totalPercent','warning'],tokens:['input','output','cache','total'],messages:['user','assistant','calls','results','count'],title:['id','path','model']};
  return <section id="session-overview" className="session-overview" aria-label={t('overview.title')} ref={panel}>
    {summary ? Object.entries(groups).map(([heading,keys])=><div key={heading}><h2>{t(`overview.${heading}`)}</h2><dl>{keys.flatMap(key=>[
      <dt key={key}>{t(`overview.${key}`)}</dt>,<dd key={key+'-value'}>{values[key] ?? '—'}</dd>
    ])}</dl>{heading==='context' && !snapshot.session.archivedAt && <button className="overview-compact" type="button" data-compact disabled={!compact} onClick={()=>{close();compact?.();}}>{t('activity.compact')}</button>}</div>) : <p>{t(failed?'reader.failed':'reader.loading')}{failed&&<button className="button" data-retry-budget onClick={retry}>{t('reader.retry')}</button>}</p>}
    {!!history.length && <div><h2>{t('overview.compactions')}</h2><dl>{history.flatMap(([label,value],index)=>[
      <dt key={`term-${index}`}>{label}</dt>,<dd key={`value-${index}`}>{value}</dd>
    ])}</dl></div>}
  </section>;
}
