import {memo,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import { ProviderIcon } from './providerIcons';
import {getLocale,onLocaleChange,t} from '@long/shared/i18n';
import type {Snapshot} from './api';
import type {ToolCall} from './stream';
import {durationLabel} from './tool-display';
import {describeToolWait,describeToolTarget} from './shared/run-progress.js';
import { Copy } from 'lucide-react';

function Waiting({since}:{since?:number}){
  const [start]=useState(Date.now);
  const [,tick]=useState(0);
  useEffect(()=>{const timer=setInterval(()=>tick(n=>n+1),1000);return ()=>clearInterval(timer);},[]);
  return <span className="tool-status inline-flex items-center gap-2 text-[13px] text-primary tabular-nums" data-state="pending" title={t('feedback.waitHint')}><span className="size-2.5 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden="true"/>{describeToolWait(Date.now()-(since??start))}</span>;
}
export function ToolSummary({call,error,pending,duration,missing,since}:{call?:ToolCall;error?:boolean;pending?:boolean;duration?:number;missing?:boolean;since?:number}){
  const target=call?describeToolTarget(call):'';
  const status=missing?t('tools.noResult'):t(`tools.${error?'error':'done'}${duration?'Timed':''}`,{duration:durationLabel(duration??0)});
  return <><span className="tool-name shrink-0 font-mono text-foreground">{call?.name??t('reader.tool')}</span><span className="tool-target min-w-0 truncate font-mono text-xs text-muted-foreground select-text" hidden={!target} title={target}>{target}</span>{pending?<Waiting since={since}/>:<span className={`tool-status ml-auto shrink-0 text-[13px]${error?' text-destructive':''}`} data-state={missing?'missing':error?'error':'ok'}>{status}</span>}</>;
}

export const FileChanges=memo(function FileChanges({tools}:{tools:Array<{call?:ToolCall;result?:{isError?:boolean}}>}){
  useSyncExternalStore(onLocaleChange,getLocale);
  const [open,setOpen]=useState(false);
  const files=new Map<string,{name:string;to?:string}>();
  for(const {call,result} of tools){
    if(!call||!result||result.isError||!['edit','delete','move','write'].includes(call.name))continue;
    const args=call.arguments as {path?:unknown;from?:unknown;to?:unknown}|undefined;
    const move=call.name==='move';
    const path=move?args?.from:args?.path;
    if(typeof path!=='string'||!path||(move&&typeof args?.to!=='string'))continue;
    files.set(path,{name:call.name,to:move ? args?.to as string : undefined});
  }
  if(!files.size)return null;
  return <details className="file-changes text-[13px] text-muted-foreground" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="w-fit cursor-pointer">{t('tools.changed',{count:files.size})}</summary>
    {open&&<><ul className="my-2 list-none p-0">{Array.from(files,([path,{name,to}])=><li className="py-1 font-mono [overflow-wrap:anywhere]" key={path}>{`${t(`feedback.${name}`)}  ${path}${to!==undefined?` → ${to}`:''}`}</li>)}</ul><small className="text-xs">{t('feedback.changes')}</small></>}
  </details>;
});

// Error details start expanded so the message is visible without an extra click; users can still fold them.
export function RunError({message}:{message:string}){
  const ref=useRef<HTMLDetailsElement>(null);
  const shown=useRef(message);
  useEffect(()=>{
    if(shown.current===message)return;
    shown.current=message;
    if(ref.current)ref.current.open=true;
  },[message]);
  return <details className="run-error mt-1 max-w-full text-[13px] text-muted-foreground [overflow-wrap:anywhere]" ref={ref} open>
    <summary className="cursor-pointer"><strong>{t('reader.runFailed')}</strong></summary>
    <div className="run-error-detail my-1 max-h-64 max-w-[760px] overflow-auto whitespace-pre-wrap border-l-2 border-destructive/45 bg-destructive/5 p-2 text-destructive [overflow-wrap:anywhere]" role="alert">{message}</div>
  </details>;
}

type Stats=NonNullable<Snapshot['runs']>[number];
const endings=new Map([['length','feedback.length'],['max-steps','feedback.steps'],['content-filter','feedback.filter'],['aborted','feedback.aborted'],['error','feedback.error']]);
let compactFormat:Intl.NumberFormat|undefined;
let compactLocale:string|undefined;
export function RunUsage({run}:{run:Stats}){
  const locale=getLocale();
  if(!compactFormat || locale!==compactLocale){
    compactFormat=new Intl.NumberFormat(locale,{notation:'compact',maximumFractionDigits:1});
    compactLocale=locale;
  }
  const format=compactFormat;
  const count=(n:number)=>Number.isFinite(n)&&n>=0?format.format(n):'—';
  const usage=run.usage;
  const parts=usage?[`↑ ${count(usage.inputTokens)}`,`↓ ${count(usage.outputTokens)}`]:[];
  if(usage?.cacheReadTokens&&usage.cacheReadTokens>0)parts.push(`R ${count(usage.cacheReadTokens)}`);
  const key=endings.get(run.finishReason??'');
  if(key && !(run.finishReason==='error' && run.error))parts.push(t(key));
  return parts.length?<div className="stats flex flex-wrap items-center gap-2 text-xs tabular-nums text-muted-foreground [&>span+span]:before:mr-2 [&>span+span]:before:content-['·'] [&>span+span]:before:opacity-60" title={t('feedback.usage')}>{parts.map(part=><span key={part}>{part}</span>)}</div>:null;
}

export function AssistantHead({run,units,startedAt,model}:{model?:string;run?:Stats;units?:number;startedAt?:number}){
  const tokens=run?.usage?.outputTokens??(units?Math.ceil(units):undefined);
  const elapsed=run?.durationMs??(startedAt===undefined?0:performance.now()-startedAt);
  const at=run?.at?Date.parse(run.at):NaN;
  const displayModel=String(run?.model??model??'').split('/').pop()??'';
  const stamp=Number.isFinite(at)?new Date(at).toLocaleString(getLocale(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
  return <div className="assistant-head ml-auto flex min-h-7 items-center justify-end gap-2 text-xs text-muted-foreground">
    <span className="meta inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><ProviderIcon modelKey={run?.model??model} className="pi size-3.5 shrink-0"/><span className="truncate">{displayModel}{stamp?` · ${stamp}`:''}</span></span>
    {tokens!==undefined&&<span className="throughput shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground" title={t(run?'feedback.reportedSpeed':'feedback.estimatedSpeed')}>↓ {tokens.toLocaleString(getLocale())}{elapsed>0&&<span className="throughput-speed ml-2 inline-block text-muted-foreground">{(tokens*1000/elapsed).toFixed(1)} t/s</span>}</span>}
  </div>;
}

export function CopyBody({text,revealed}:{text:string;revealed?:boolean}){
  const [feedback,setFeedback]=useState('');
  const [pending,setPending]=useState(false);
  useEffect(()=>{
    if(!feedback)return;
    const timer=setTimeout(()=>setFeedback(''),1500);
    return ()=>clearTimeout(timer);
  },[feedback]);
  if(!text.trim())return null;
  return <button type="button" className={`message-copy inline-flex h-7 items-center justify-center gap-1 rounded-md border-0 bg-transparent px-1.5 text-xs text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 ${revealed?'opacity-100':'opacity-0 group-hover:opacity-100'}`} aria-label={t('feedback.copyBody')} title={t('feedback.copyBody')} disabled={pending} onClick={async()=>{
    setPending(true);setFeedback('');
    try{await navigator.clipboard.writeText(text);setFeedback(t('feedback.copied'));}
    catch{setFeedback(t('feedback.copyFailed'));}
    finally{setPending(false);}
  }}><Copy width={16} height={16} aria-hidden="true"/><span role="status" className="empty:hidden">{feedback}</span></button>;
}
