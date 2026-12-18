import {memo,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {getLocale,onLocaleChange,t} from '@long/shared/i18n';
import type {Snapshot} from './api';
import type {ToolCall} from './stream';
import {durationLabel} from './tool-display';
import {describeToolWait,describeToolTarget} from './shared/run-progress.js';

function Waiting({since}:{since?:number}){
  const [start]=useState(Date.now);
  const [,tick]=useState(0);
  useEffect(()=>{const timer=setInterval(()=>tick(n=>n+1),1000);return ()=>clearInterval(timer);},[]);
  return <span className="tool-status" data-state="pending" title={t('feedback.waitHint')}>{describeToolWait(Date.now()-(since??start))}</span>;
}
export function ToolSummary({call,error,pending,duration,missing,since}:{call?:ToolCall;error?:boolean;pending?:boolean;duration?:number;missing?:boolean;since?:number}){
  const target=call?describeToolTarget(call):'';
  const status=missing?t('tools.noResult'):t(`tools.${error?'error':'done'}${duration?'Timed':''}`,{duration:durationLabel(duration??0)});
  return <><span className="tool-name">{call?.name??t('reader.tool')}</span><span className="tool-target" hidden={!target} title={target}>{target}</span>{pending?<Waiting since={since}/>:<span className="tool-status" data-state={missing?'missing':error?'error':'ok'}>{status}</span>}</>;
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
  return <details className="file-changes" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{t('tools.changed',{count:files.size})}</summary>
    {open&&<><ul>{Array.from(files,([path,{name,to}])=><li key={path}>{`${t(`feedback.${name}`)}  ${path}${to!==undefined?` → ${to}`:''}`}</li>)}</ul><small>{t('feedback.changes')}</small></>}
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
  return <details className="run-error" ref={ref} open>
    <summary><strong>{t('reader.runFailed')}</strong></summary>
    <div className="run-error-detail" role="alert">{message}</div>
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
  return parts.length?<div className="stats" title={t('feedback.usage')}>{parts.map(part=><span key={part}>{part}</span>)}</div>:null;
}

export function ToolTrace({count,failed,steps,duration,children,initialOpen=false,onOpen}:{initialOpen?:boolean;onOpen?:(open:boolean)=>void;count:number;failed:number;steps?:number;duration?:number;children:React.ReactNode}){
  const [open,setOpen]=useState(initialOpen);
  const parts=[steps&&t('tools.steps',{count:steps}),t('tools.calls',{count}),failed&&t('tools.failures',{count:failed}),duration!=null&&t('tools.duration',{duration:durationLabel(duration)})];
  return <details className="tool-trace" open={open} onToggle={e=>{setOpen(e.currentTarget.open);onOpen?.(e.currentTarget.open);}}><summary>{parts.filter(Boolean).join(' · ')}</summary>{(open||initialOpen)&&<div className="tools">{children}</div>}</details>;
}

export function AssistantHead({run,units,startedAt,model}:{model?:string;run?:Stats;units?:number;startedAt?:number}){
  const tokens=run?.usage?.outputTokens??(units?Math.ceil(units):undefined);
  const elapsed=run?.durationMs??(startedAt===undefined?0:performance.now()-startedAt);
  const at=run?.at?Date.parse(run.at):NaN;
  return <div className="assistant-head"><img className="avatar" src="/long-pal.svg" alt=""/><span className="who">Long</span><span className="meta">{run?.model??model} {Number.isFinite(at)&&new Date(at).toLocaleString(getLocale())}</span>
    {tokens!==undefined&&<span className="throughput" title={t(run?'feedback.reportedSpeed':'feedback.estimatedSpeed')}>↓ {tokens.toLocaleString(getLocale())}{elapsed>0&&<span className="throughput-speed">{(tokens*1000/elapsed).toFixed(1)} t/s</span>}</span>}
  </div>;
}

export function CopyBody({text}:{text:string}){
  const [feedback,setFeedback]=useState('');
  const [pending,setPending]=useState(false);
  useEffect(()=>{
    if(!feedback)return;
    const timer=setTimeout(()=>setFeedback(''),1500);
    return ()=>clearTimeout(timer);
  },[feedback]);
  if(!text.trim())return null;
  return <button type="button" className="message-copy" aria-label={t('feedback.copyBody')} title={t('feedback.copyBody')} disabled={pending} onClick={async()=>{
    setPending(true);setFeedback('');
    try{await navigator.clipboard.writeText(text);setFeedback(t('feedback.copied'));}
    catch{setFeedback(t('feedback.copyFailed'));}
    finally{setPending(false);}
  }}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/></svg><span role="status">{feedback}</span></button>;
}
