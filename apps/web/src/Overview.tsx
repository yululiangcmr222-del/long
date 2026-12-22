import {useEffect, useRef, useState} from 'react';
import { getLocale,t } from '@long/shared/i18n';
import { describeContextBudget } from '@long/shared/session-overview';
import { X as XIcon } from 'lucide-react';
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

type CompactionItem=NonNullable<Summary['compactionStats']>['recent'][number];

function timeLabel(value:string|undefined,locale:string,year=true){
  if(!value)return undefined;
  const date=new Date(value);
  if(Number.isNaN(date.getTime()))return {text:value};
  try{
    return {
      text:new Intl.DateTimeFormat(locale,year
        ?{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}
        :{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(date),
      title:new Intl.DateTimeFormat(locale,{dateStyle:'full',timeStyle:'medium'}).format(date),
    };
  }catch{return {text:value};}
}

function compactionGain(item:CompactionItem,formatTokens:(value?:number|null)=>string){
  const {tokensBefore:before,tokensAfter:after}=item;
  return before>0&&typeof after==='number'&&Number.isFinite(after)
    ?t('overview.compactGain',{before:formatTokens(before),after:formatTokens(after),percent:(100*(before-after)/before).toFixed(1)})
    :`${formatTokens(before)} → —`;
}

function compactionMeta(item:CompactionItem,formatTokens:(value?:number|null)=>string){
  const parts:string[]=[];
  if(Number.isFinite(item.durationMs))parts.push(t('overview.compactDuration',{seconds:((item.durationMs??0)/1000).toFixed(1)}));
  if(item.retries)parts.push(t('overview.compactRetries',{count:item.retries}));
  if(item.splitTurn)parts.push(t('overview.compactSplit'));
  if(item.lastUsage?.totalTokens)parts.push(t('overview.compactUsage',{tokens:formatTokens(item.lastUsage.totalTokens)}));
  return parts.join(' · ');
}

export function Overview({snapshot,close,summary,failed,compact,retry}:{retry:()=>void;compact?:()=>void;snapshot:Snapshot;close:()=>void;summary?:Summary;failed:boolean}) {
  const panel=useRef<HTMLElement>(null);
  const [expanded,setExpanded]=useState(false);
  useEffect(()=>{
    const dismiss=(e:PointerEvent)=>{
      if(e.target instanceof Element&&!panel.current?.contains(e.target)&&!e.target.closest('[data-reader-overview]'))close();
    };
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();close();document.querySelector<HTMLElement>('[data-reader-overview]')?.focus();}};
    document.addEventListener('pointerdown',dismiss);
    document.addEventListener('keydown',escape,true);
    return ()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',escape,true);};
  },[]);
  const locale=getLocale();
  const budget=summary?.contextBudget;
  const estimate=describeContextBudget(budget);
  const usage=summary?.hasUsage ? summary.usage : undefined;
  const counts=summary?.counts;
  const stats=summary?.compactionStats;
  const history=stats?.recent ?? [];
  const hasHistory=history.length>0;
  const wide=expanded&&hasHistory;
  const formatTokens=(value?:number|null)=>value==null?'—':Math.round(value).toLocaleString(locale);
  const percent=(n?:number|null)=>n==null?'—':`${n.toFixed(1)}%`;
  const clampedPercent=estimate?.budgetPercent==null?0:Math.max(0,Math.min(100,estimate.budgetPercent));
  const closeAndRestore=()=>{close();document.querySelector<HTMLElement>('[data-reader-overview]')?.focus();};
  const tokenItems=[['input',usage?.input],['output',usage?.output],['cache',usage?.cacheRead],['total',usage?.total]] as const;
  const messageItems=[['user',counts?.user],['assistant',counts?.assistant],['calls',counts?.toolCalls],['results',counts?.toolResults],['count',counts?.total]] as const;
  const totalUsage=stats?.totalTokens&&stats.totalTokens>0?t('overview.compactUsage',{tokens:formatTokens(stats.totalTokens)}):'—';
  const recovered=stats?.recovered?<p role="status" className="mb-2 mt-0 rounded-md border border-destructive/25 bg-destructive/5 px-2.5 py-2 text-[11px] leading-4 text-destructive"><span className="font-medium">{t('overview.compactStatus')}</span><span className="mx-1" aria-hidden="true">·</span>{t('overview.compactRecovered')}</p>:null;

  const contextCard=<div className="rounded-lg border border-border/80 bg-muted/30 p-3">
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className={`text-2xl font-semibold leading-7 tracking-tight tabular-nums ${estimate?.high?'text-destructive':''}`}>{percent(estimate?.budgetPercent)}</span>
      <span className="text-[11px] leading-4 text-muted-foreground">{t('overview.totalPercent')}</span>
      {expanded
        ?<span className="ml-auto text-[11px] leading-4 text-muted-foreground">{t('overview.inputPercent')} <span className="font-medium text-foreground tabular-nums">{percent(estimate?.inputPercent)}</span></span>
        :estimate?.high&&<span className="ml-auto rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium leading-4 text-destructive">{estimate.status}</span>}
    </div>
    <div className="relative mt-2 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={t('overview.totalPercent')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clampedPercent)} aria-valuetext={estimate?.budgetPercent==null?t('overview.unknown'):percent(estimate.budgetPercent)}>
      <div className={`h-full rounded-full ${estimate?.high?'bg-destructive':'bg-foreground/75'}`} style={{width:`${clampedPercent}%`}}/>
    </div>
    {expanded?<dl className="m-0 mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5">
      <div className="min-w-0"><dt className="text-[11px] leading-4 text-muted-foreground">{t('overview.estimate')}</dt><dd className="m-0 text-[13px] font-medium leading-5 tabular-nums">{formatTokens(budget?.estimatedInputTokens)}</dd></div>
      <div className="min-w-0"><dt className="text-[11px] leading-4 text-muted-foreground">{t('overview.window')}</dt><dd className="m-0 text-[13px] font-medium leading-5 tabular-nums">{formatTokens(budget?.contextWindow)}{budget?.contextWindowSource==='default'&&<>{' '}<span className="inline-block whitespace-nowrap text-[10px] font-normal text-muted-foreground @max-[459px]:block @max-[459px]:whitespace-normal">{t('overview.defaultWindow').trimStart()}</span></>}</dd></div>
      <div className="min-w-0"><dt className="text-[11px] leading-4 text-muted-foreground">{t('overview.reserve')}</dt><dd className="m-0 text-[13px] font-medium leading-5 tabular-nums">{formatTokens(budget?.reservedOutputTokens)}</dd></div>
      <div className="min-w-0"><dt className="text-[11px] leading-4 text-muted-foreground">{t('overview.warning')}</dt><dd className={`m-0 text-[13px] font-medium leading-5 ${estimate?.high?'text-destructive':''}`}>{estimate?.status??'—'}</dd></div>
    </dl>:<div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] leading-4 text-muted-foreground">
      <span className="inline-flex flex-wrap items-baseline gap-x-1"><span>{t('overview.estimate')}</span><span className="whitespace-nowrap font-medium text-foreground tabular-nums">{formatTokens(budget?.estimatedInputTokens)}</span></span>
      <span className="inline-flex flex-wrap items-baseline gap-x-1"><span>{t('overview.reserve')}</span><span className="whitespace-nowrap font-medium text-foreground tabular-nums">{formatTokens(budget?.reservedOutputTokens)}</span></span>
      <span className="inline-flex flex-wrap items-baseline gap-x-1"><span>{t('overview.window')}</span><span className="whitespace-nowrap font-medium text-foreground tabular-nums">{formatTokens(budget?.contextWindow)}</span>{budget?.contextWindowSource==='default'&&<span className="text-[10px]">{t('overview.defaultWindow').trimStart()}</span>}</span>
    </div>}
  </div>;

  const leftColumn=<div className="min-h-0 min-w-0 overflow-y-auto overscroll-contain p-4">
    {contextCard}
    <section className="mt-4 min-w-0">
      <h3 className="mb-2 text-xs font-semibold leading-4">{t('overview.tokens')}</h3>
      <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-2">
        {tokenItems.map(([key,value])=><div className="min-w-0" key={key}><dt className="text-[11px] leading-4 text-muted-foreground">{t(`overview.${key}`)}</dt><dd className="m-0 text-[13px] font-medium leading-5 tabular-nums [overflow-wrap:anywhere]">{formatTokens(value)}</dd></div>)}
      </dl>
    </section>
    <section className="mt-3 min-w-0">
      <h3 className="mb-1.5 text-xs font-semibold leading-4">{t('overview.messages')}</h3>
      <dl className="m-0 flex flex-wrap gap-x-4 gap-y-1">
        {messageItems.map(([key,value])=><div className="inline-flex items-baseline gap-1.5 whitespace-nowrap" key={key}><dt className="text-[11px] leading-4 text-muted-foreground">{t(`overview.${key}`)}</dt><dd className="m-0 text-[13px] font-medium leading-5 tabular-nums">{formatTokens(value)}</dd></div>)}
      </dl>
    </section>
    <section className="mt-4 min-w-0 border-t border-border/70 pt-3">
      <h3 className="mb-2 text-xs font-semibold leading-4">{t('overview.title')}</h3>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
        <dt className="whitespace-nowrap text-[11px] leading-4 text-muted-foreground">{t('overview.id')}</dt><dd className="m-0 min-w-0 font-mono text-[11px] leading-4 [overflow-wrap:anywhere]">{snapshot.session.id}</dd>
        <dt className="whitespace-nowrap text-[11px] leading-4 text-muted-foreground">{t('overview.path')}</dt><dd className="m-0 min-w-0 font-mono text-[11px] leading-4 [overflow-wrap:anywhere]">{snapshot.workspace?.path??'—'}</dd>
        <dt className="whitespace-nowrap text-[11px] leading-4 text-muted-foreground">{t('overview.model')}</dt><dd className="m-0 min-w-0 font-mono text-[11px] leading-4 [overflow-wrap:anywhere]">{snapshot.session.model??'—'}</dd>
      </dl>
    </section>
  </div>;

  return <section id="session-overview" className={`session-overview @container absolute right-3 top-[calc(100%+6px)] z-10 flex max-h-[min(100dvh_-_76px,620px)] flex-col overflow-hidden rounded-xl border border-border bg-popover text-[13px] text-popover-foreground shadow-[0_12px_36px_rgb(0_0_0/16%)] ${wide?'w-[min(1024px,calc(100%-24px))]':'w-[min(600px,calc(100%-24px))]'}`} aria-label={t('overview.title')} ref={panel}>
    <header className="flex flex-none flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-border/70 px-4 py-2.5 @max-[420px]:gap-x-1 @max-[420px]:px-3">
      <h2 className="mr-auto text-[13px] font-semibold leading-5">{t('overview.context')}</h2>
      {summary&&!snapshot.session.archivedAt&&<button className="overview-compact inline-flex h-7 w-auto items-center rounded-md border border-border bg-transparent px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 @max-[420px]:px-1.5" type="button" data-compact disabled={!compact} onClick={()=>{close();compact?.();}}>{t('activity.compact')}</button>}
      {summary&&<button className="inline-flex h-7 w-auto items-center rounded-md border-0 bg-transparent px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground @max-[420px]:px-1.5" type="button" data-overview-details-toggle aria-expanded={expanded} aria-controls="overview-details" onClick={()=>setExpanded(value=>!value)}>{t(expanded?'overview.hideDetails':'overview.details')}</button>}
      <button className="grid size-7 flex-none place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground hover:bg-muted hover:text-foreground" type="button" data-overview-close aria-label={t('reader.close')} title={t('reader.close')} onClick={closeAndRestore}><XIcon className="size-4" aria-hidden="true"/></button>
    </header>
    {!summary
      ?<p className="m-0 flex flex-wrap items-center gap-2 p-4 text-muted-foreground">{t(failed?'reader.failed':'reader.loading')}{failed&&<button className="ml-2 inline-flex h-7 items-center rounded-md border border-border px-2 text-xs" data-retry-budget onClick={retry}>{t('reader.retry')}</button>}</p>
      :expanded
        ?<div id="overview-details" className={`min-h-0 flex-1 ${hasHistory?'grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] overflow-hidden @max-[759px]:block @max-[759px]:overflow-y-auto':'overflow-y-auto'}`}>
          {leftColumn}
          {hasHistory&&<section className="flex min-h-0 min-w-0 flex-col border-l border-border/70 p-4 @max-[759px]:block @max-[759px]:border-l-0 @max-[759px]:border-t" aria-labelledby="overview-compactions-title" data-overview-compactions>
            <div className="mb-3 flex flex-none flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 id="overview-compactions-title" className="m-0 text-xs font-semibold leading-4">{t('overview.compactions')}</h3>
              <p className="m-0 text-[11px] leading-4 text-muted-foreground">{t('overview.compactTotal')} <span aria-hidden="true">·</span> <span className="tabular-nums">{totalUsage}</span></p>
            </div>
            {recovered}
            <ol className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1.5 overflow-y-auto overscroll-contain p-0 pr-1" data-overview-history>
              {history.map((item,index)=>{
                const label=['manual','threshold','overflow'].includes(item.reason??'')?item.reason:'legacy';
                const completed=timeLabel(item.completedAt,locale);
                const meta=compactionMeta(item,formatTokens);
                return <li key={`${item.completedAt??''}-${index}`} className="rounded-lg border border-border/70 bg-muted/30 px-2.5 py-2" data-overview-compaction>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="shrink-0 rounded border border-border/80 bg-background px-1.5 py-0.5 text-[10px] font-medium leading-4 text-muted-foreground">{t(`overview.${label}`)}</span>
                      <span className="text-xs font-medium leading-5 tabular-nums [overflow-wrap:anywhere]">{compactionGain(item,formatTokens)}</span>
                    </div>
                    {completed&&<time dateTime={item.completedAt} title={completed.title} className="ml-auto shrink-0 whitespace-nowrap text-[11px] leading-4 tabular-nums text-muted-foreground">{completed.text}</time>}
                  </div>
                  {!!meta&&<p className="m-0 mt-1 text-[11px] leading-4 tabular-nums text-muted-foreground [overflow-wrap:anywhere]">{meta}</p>}
                </li>;
              })}
            </ol>
          </section>}
        </div>
        :<div id="overview-details" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
          {contextCard}
          {hasHistory&&<section className="mt-4 min-w-0">
            <h3 className="mb-2 text-xs font-semibold leading-4">{t('overview.compactions')}</h3>
            {recovered}
            <ol className="m-0 list-none divide-y divide-border/60 rounded-lg border border-border/70 bg-muted/20 p-0" data-overview-recent>
              {history.slice(0,3).map((item,index)=>{
                const completed=timeLabel(item.completedAt,locale,false);
                return <li key={`${item.completedAt??''}-${index}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-3 py-2" data-overview-recent-item>
                  {completed&&<time dateTime={item.completedAt} title={completed.title} className="shrink-0 text-[11px] leading-4 tabular-nums text-muted-foreground">{completed.text}</time>}
                  <span className="min-w-0 text-xs leading-5 tabular-nums [overflow-wrap:anywhere]">{compactionGain(item,formatTokens)}</span>
                </li>;
              })}
            </ol>
          </section>}
        </div>}
  </section>;
}
