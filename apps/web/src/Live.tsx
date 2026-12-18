import {prepareImage} from './image-upload';
import {capabilities} from './capabilities';
import {previewTail} from './preview-tail';
import {toolBatch,toolFoldKeys} from './tool-batch';
import type {ChatEvent} from './stream';
import type {RunFolds} from './runs';
import {toolText} from './tool-display';
import { memo, useMemo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getLocale, onLocaleChange, t } from '@long/shared/i18n';
import {AssistantHead,CopyBody,ToolTrace,ToolSummary,FileChanges,RunError} from './MessageControls';
import {Photo,ToolBody} from './Media';
import { applyEvent, useChannel, type Run, type Channel } from './runs';
import { api, type Snapshot } from './api';
import type { DraftFile } from './runs';

let nextDraftFile = 0;
import { bindFileMentions } from './shared/file-mentions.js';
import { TextWindow } from './TextWindow';
import {stablePrefix} from './blocks';
import {watchCode} from './highlight';
import {renderMarkdown} from './shared/markdown.js';
import { updateMarkdown } from './shared/update-markdown.js';

type Props = { channel:Channel; snapshot:Snapshot };

import {describeRunProgress} from './shared/run-progress.js';

function Activity({progress,lastActivity}:{progress:Run['progress'];lastActivity?:number}) {
  const [mounted]=useState(Date.now);
  const [,tick]=useState(0);
  useLayoutEffect(()=>{
    const timer=setInterval(()=>tick(n=>n+1),1000);
    return ()=>clearInterval(timer);
  },[]);
  return <div className="run-activity"><span data-phase={progress?.phase} role="status" aria-live="off">{progress?describeRunProgress(progress):t('reader.waiting')}</span><span className="run-quiet" hidden={Date.now()-(lastActivity??mounted)<12000}>{t('feedback.waiting')}</span></div>;
}

const LiveTool=memo(function LiveTool({item,folds,foldKey}:{foldKey:string;folds:RunFolds;item:NonNullable<Run['tools']>[number]}) {
  useSyncExternalStore(onLocaleChange,getLocale);
  const {call,result}=item;
  const [open,setOpen]=useState(()=>folds.opened.has(foldKey));
  return <details className="tool" data-call-id={call.id} open={open} onToggle={e=>{
    const next=e.currentTarget.open;
    if(next)folds.opened.add(foldKey);else folds.opened.delete(foldKey);
    setOpen(next);
  }}>
    <summary><ToolSummary call={call} since={item.since} pending={!result} error={result?.isError} duration={result?.durationMs}/></summary>
    {open && <ToolBody call={call} text={result?toolText(call.name,result):''} error={result?.isError}/>}
  </details>;
});

const LiveTools=memo(function LiveTools({tools,step,folds}:{folds:RunFolds;tools:NonNullable<Run['tools']>;step?:number}){
  useSyncExternalStore(onLocaleChange,getLocale);
  const keyFor=toolFoldKeys();
  return <ToolTrace initialOpen={folds.trace??true} onOpen={open=>{folds.trace=open;}} count={tools.length} steps={step} failed={tools.filter(item=>item.result?.isError).length}>
    {tools.map((item,index)=><LiveTool key={`${index}:${item.call.id}`} item={item} foldKey={keyFor(item.call.id)} folds={folds}/>)}
  </ToolTrace>;
});

function StreamingText({text}:{text:string}) {
  const complete=useRef<HTMLDivElement>(null);
  const tail=useRef<HTMLDivElement>(null);
  const committed=useRef('');
  const stops=useRef<Array<()=>void>>([]);
  function clearBlocks(){
    for(const stop of stops.current)stop();
    stops.current=[];
    committed.current='';
    complete.current?.replaceChildren();
  }
  useLayoutEffect(()=>clearBlocks,[]);
  useLayoutEffect(()=>{
    if(!text.startsWith(committed.current)){
      clearBlocks();
    }
    const pending=text.slice(committed.current.length);
    const end=stablePrefix(pending);
    if(end){
      const block=pending.slice(0,end);
      const group=document.createElement('div');
      group.innerHTML=renderMarkdown(block);
      if(group.querySelector('pre[data-lang] > code')){
        complete.current!.append(group);
        stops.current.push(watchCode(group));
      } else complete.current!.append(...group.childNodes);
      committed.current+=block;
    }
    updateMarkdown(tail.current!,pending.slice(end),{streaming:true});
  },[text]);
  return <div className="markdown"><div ref={complete}/><div ref={tail}/></div>;
}

export function Live({channel,snapshot,follow}:Props & {follow:()=>void}) {
  const local = useChannel(channel,channel.current);
  const preview = snapshot.activeRun?.preview;
  const id=local?.runId??snapshot.activeRun?.runId;
  const previous=useRef<{id:string;events:ChatEvent[];run:Run}|null>(null);
  const run=useMemo(()=>{
    if(local)return local;
    const prior=previous.current;
    const events=preview?.events??[];
    const tail=prior&&id?previewTail(prior,{id,events}):null;
    if(prior&&tail?.length===0)return prior.run;
    const replay:Run=prior&&tail?{...prior.run,progress:prior.run.progress&&{
      ...prior.run.progress,pending:new Map(prior.run.progress.pending),returned:new Set(prior.run.progress.returned),
    }}:{runId:id,prompt:typeof preview?.input.displayContent==='string'?preview.input.displayContent:preview?.input.content??'',images:preview?.input.images?.filter(x=>typeof x==='string'),attachmentNames:preview?.input.attachmentNames,text:'',reasoning:''};
    const batch=toolBatch(replay.tools);
    for(const event of tail??events)applyEvent(replay,event,batch);
    return replay;
  },[local,preview,id]);
  useLayoutEffect(()=>{
    previous.current=!local&&id&&preview?{id,events:preview.events,run}:null;
  },[id,preview,local,run]);
  useLayoutEffect(()=>{
    follow();
  },[run]);
  if (!local && !preview) return null;
  const folds=channel.folds(id,run.prompt,snapshot.offset+snapshot.messages.length);
  return <section className="reader-live">
    <article className="msg user"><div className="bubble">{run.prompt}{run.attachmentNames?.map((name,i)=><div key={`file-${i}`}>{name}</div>)}{run.images?.map((src,i)=><Photo key={i} src={src}/>)}</div><CopyBody text={run.prompt}/></article>
    <article className="msg assistant">
    <AssistantHead model={snapshot.session.model} units={run.outputUnits} startedAt={run.startedAt}/>
    {run.reasoning && <details key={id} className="reasoning" open={folds.thought??false} onToggle={e=>{folds.thought=e.currentTarget.open;}}><summary>{t('reader.reasoning')}</summary><div className="reasoning-text"><TextWindow text={run.reasoning} live/></div></details>}
    {!!run.tools?.length&&<LiveTools key={`tools:${id}`} folds={folds} tools={run.tools} step={run.progress?.step}/>}
    {(run.feedbacks??(run.feedback?[run.feedback]:[])).map((feedback,i)=><div className="steering-note" key={i} role="status">{feedback}</div>)}

    {run.text.length<24000 ? <StreamingText text={run.text}/> : <TextWindow text={run.text} live format={value=><StreamingText text={value}/>}/>}
    {!local && preview?.truncated && <p>{t('reader.partial')}</p>}
    {run.tools&&<FileChanges tools={run.tools}/>}
    {run.error && !run.tools?.some(item=>item.result?.isError) && <RunError message={run.error}/>}
    <div className="message-footer"><CopyBody text={run.text}/></div>
    <Activity progress={run.progress} lastActivity={run.lastActivity}/>
    </article>
  </section>;
}

function Recovery({channel,snapshot}:Props) {
  const recovery=useChannel(channel,channel.recovery);
  const blocked=snapshot.blockedRun;
  const saving=recovery?.pending;
  const error=recovery && recovery.runId===blocked?.runId ? recovery.error : undefined;
  if(!blocked) return null;
  const {recoveryAction:action,runId}=blocked;
  const outcomeUnknown=blocked.reason==='outcome-unknown';
  const hint=blocked.toolHint;
  const review=action==='acknowledge';
  async function recover() {
    if(saving || channel.busy() || !confirm(t(review?'feedback.confirmReview':'feedback.confirmSave')))return;
    if(action==='retry-save'||action==='acknowledge')await channel.recover(runId,action);
  }
  return <div className="reader-recovery">
    <div className="reader-recovery-row">
      <div role="alert">
        <strong>{t(outcomeUnknown?'reader.reviewTitle':'reader.saveTitle')}</strong>
        <p>{t(outcomeUnknown?'reader.reviewSummary':'reader.saveSummary')}</p>
      </div>
      {(review || action==='retry-save') && <button type="button" className="button" data-reader-recover disabled={saving} onClick={()=>void recover()}>{t(review?'reader.confirmReviewed':'feedback.retrySave')}</button>}
    </div>
    {hint && <details className="reader-recovery-details">
      <summary>{t('reader.recoveryDetails')}</summary>
      <p>{t('feedback.lastTool',{hint:typeof hint==='string'?hint:t(hint.phase==='requested'?'feedback.batchRequested':'feedback.batchReturned',{step:hint.step,batch:hint.batch})})}</p>
    </details>}
    {error && <p className="reader-recovery-error" role="alert">{error}</p>}
  </div>;
}

function SteeringQueue({channel,runId,sessionId,submitting,focus}:{channel:Props['channel'];runId:string;sessionId:string;submitting:boolean;focus:()=>void}){
  const queue=useChannel(channel,channel.steeringQueue);
  const sending=useChannel(channel,()=>channel.current()?.sendingContent);
  const visible=queue.runId===runId?[...queue.items]:[];
  if(sending)visible.push({content:sending});
  const [pending,setPending]=useState(false);
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try{
        const version=channel.queueVersion();
        const result=await api<{items:typeof visible}>(`/api/runs/steering?${new URLSearchParams({sessionId,runId})}`,{signal:controller.signal});
        if(!controller.signal.aborted)channel.reconcileSteering(runId,result.items,version);
      }catch{/* A failed read never implies withdrawal. */}
      if(!controller.signal.aborted)timer=setTimeout(poll,800);
    }
    void poll();return ()=>{controller.abort();clearTimeout(timer);};
  },[sessionId,runId,submitting,revision]);
  if(!visible.length)return null;
  return <section className="steering-queue" aria-live="polite"><div className="steering-heading">{t('feedback.queuedCount',{count:visible.length})}</div>{visible.map((item,index)=><div className="steering-item" key={item.id??index}><span className="steering-badge">{t('chat.steer')}</span><span>{item.content}</span><button type="button" className="button ghost" data-withdraw disabled={pending||!item.id} onClick={async()=>{
    setPending(true);
    if(item.id && await channel.withdraw(runId,item.id,item.content))focus();
    setPending(false);refresh(n=>n+1);
  }}><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 4 4 9l5 5M4 9h10a6 6 0 0 1 0 12h-3"/></svg>{t('reader.withdraw')}</button></div>)}</section>;
}

export function Composer({channel,snapshot,latest,options,before,submitHome,openSession}:Props & {latest:()=>void;options:React.ReactNode;before?:React.ReactNode;submitHome?:()=>void;openSession?:(id:string)=>void}) {
  const draft = useChannel(channel,()=>channel.draft);
  const picker=useRef<HTMLInputElement>(null);
  const images = useChannel(channel,()=>channel.images);
  const files = useChannel(channel,()=>channel.files);
  const loading=useChannel(channel,channel.uploading);
  const error=useChannel(channel,channel.uploadError);
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const workspaceId = snapshot.workspace?.id;
  useLayoutEffect(()=>{
    if(input.current && panel.current && workspaceId) return bindFileMentions(input.current,panel.current,()=>workspaceId,api);
  },[workspaceId,!!snapshot.session.archivedAt]);
  async function attach(files:File[]) {
    if(!can.upload || !workspaceId || !channel.beginUpload())return;
    let failure='';
    let version=channel.submission().version;
    function checkDraft(){
      if(channel.submission().version!==version)throw Error(t('reader.uploadChanged'));
    }
    try {
      if(files.length+channel.files.length>100) throw Error(t('reader.attachmentLimit'));
      for(const file of files){
        const image = /^image\/(png|jpeg|webp|gif)$/.test(file.type);
        if(!file.size || file.size>20*1024*1024) throw Error(t(image?'reader.imageSourceSize':'feedback.fileSize'));
        checkDraft();
        if(channel.busy()) break;
        let preview: string | undefined;
        let previewError='';
        if(image) {
          try{preview=(await prepareImage(file)).url;}catch(e){previewError=e instanceof Error?e.message:String(e);}
          checkDraft();
          if(channel.busy()) break;
        }
        if(!preview && channel.files.filter(asset=>asset.source).length>=4) throw Error(t('reader.fileLimit'));
        const asset:DraftFile={key:String(++nextDraftFile),name:file.name,...(preview?{preview}:{source:file})};
        channel.setFiles([...channel.files,asset]);
        version=channel.submission().version;
        if(image && !preview){
          failure=[failure,t('reader.previewFailed',{name:file.name})+' '+previewError].filter(Boolean).join('\n');
        }
      }
    } catch(e){failure=[failure,(e as Error).message].filter(Boolean).join('\n');} finally {channel.finishUpload(failure);}
  }
  const steering=useChannel(channel,()=>channel.current()?.steering || channel.remotePending());
  useLayoutEffect(()=>{
    channel.observe(snapshot.activeRun?.runId);
    return ()=>channel.observe();
  },[channel,snapshot.activeRun?.runId]);
  const activeId = useChannel(channel,()=>channel.current()?.runId);
  const busy = useChannel(channel,channel.busy);
  const compacting = useChannel(channel,channel.compacting);
  const stoppingLocal = useChannel(channel,()=>channel.current()?.stopping);
  const notice = useChannel(channel,channel.notice);
  const active = busy ? {runId:activeId} : snapshot.activeRun;
  const pendingStop=useChannel(channel,()=>channel.stopping(active?.runId));
  const stopping = stoppingLocal || pendingStop || (!busy && snapshot.activeRun?.cancelling);
  const blocked = snapshot.workspaceUnavailable || snapshot.blockedRun || snapshot.startConflict;
  const blockedOwner = snapshot.startConflict?.blockedSessionId;
  const can=capabilities({active:!!active,runId:active?.runId,stopping:!!stopping,steering:!!steering,
    text:!!draft.trim(),images:!!files.length || !!images.length,workspace:!!workspaceId,loading,blocked:!!blocked,recovery:!!snapshot.blockedRun});
  function submit() {
    if (loading || (!draft.trim() && !images.length && !files.length))return;
    if(images.reduce((size,image)=>size+image.length,0)>26_000_000){channel.finishUpload(t('reader.imageTotal'));return;}
    if(/^\/compact(?:\s|$)/.test(draft.trim())){void channel.compact(draft,!!submitHome||!!blocked||!!active);return;}
    if(active){
      if(active.runId && can.steer)void channel.steer(active.runId);
      return;
    }
    if(!can.send)return;
    if(submitHome){submitHome();return;}
    latest();
    void channel.send(draft);
  }
  if (snapshot.session.archivedAt) return null;
  return <div className="reader-footer composer">
    {before}
    {active?.runId && <SteeringQueue key={active.runId} channel={channel} runId={active.runId} sessionId={snapshot.session.id} submitting={!!steering} focus={()=>input.current?.focus()}/>}
    {error && <p role="alert">{error}</p>}
    <div className="image-previews">{files.map((file,i)=><div className="attachment-tile" key={file.key} title={file.name}>{file.preview?<Photo src={file.preview} size={64}/>:<span>{file.name}</span>}<button type="button" className="attachment-remove" onClick={()=>channel.setFiles(files.filter((_,j)=>i!==j))} title={t('feedback.removeImage')} aria-label={t('feedback.removeImage')}>×</button></div>)}</div>

    {notice && <p className="composer-notice" role="alert">{notice}</p>}
    {snapshot.blockedRun && <Recovery key={snapshot.blockedRun.runId} channel={channel} snapshot={snapshot}/>}
    {!active && !snapshot.blockedRun && !!blocked && (blockedOwner && openSession ?
      <div className="reader-recovery reader-recovery-row">
        <span role="alert">{t('reader.blockedBySession')}</span>
        <button type="button" className="button" data-open-blocking-session onClick={()=>openSession(blockedOwner)}>{t('reader.openBlockingSession')}</button>
      </div> : <p role="alert">{snapshot.startConflict?.error ?? t('reader.blocked')}</p>)}
    <form className="composer-inner" onSubmit={e => {e.preventDefault();submit();}}>
      <div className="file-mentions" ref={panel} hidden/>
      <input ref={picker} hidden type="file" multiple disabled={!can.upload} onChange={e=>{void attach(Array.from(e.target.files ?? []));e.target.value='';}}/>
      <textarea ref={input} onDragOver={e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();}}
        onDrop={e=>{if(e.dataTransfer.files.length){e.preventDefault();void attach(Array.from(e.dataTransfer.files));}}}
        onPaste={e=>{if(e.clipboardData.files.length){e.preventDefault();void attach(Array.from(e.clipboardData.files));}}} aria-label={t('reader.input')} placeholder={t('chat.input')} title={t('chat.keys')} rows={2} value={draft}
        onChange={e => channel.edit(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && !e.defaultPrevented) {
            e.preventDefault(); submit();
          }
        }}/>
      <div className="composer-toolbar"><div className="composer-options">
        <button type="button" className="icon-button attachment-trigger" title={t('reader.attachImageHint')} aria-label={t('settings.attach')} disabled={!can.upload} onClick={()=>picker.current?.click()}><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L6 21M3 16l4-4 4 4"/></svg></button>
        {options}
      </div><div className="send-actions">
      {active?.runId && <button id="send" className="button primary" title={t('chat.steerHint')} aria-label={t('chat.steerHint')} data-steer disabled={!can.steer} type="submit">{t('chat.steer')}</button>}
      {compacting ? <button id="stop" type="button" className="button danger" title={t('chat.stop')} aria-label={t('chat.stop')} onClick={()=>channel.cancelCompact()}><span aria-hidden="true"/></button> : active ? <button key="stop" id="stop" type="button" className="button danger" aria-label={t(stopping?'reader.stopping':'chat.stop')} title={t('chat.stop')} disabled={!can.stop}
        onClick={() => active.runId && void channel.stop(active.runId)}><span aria-hidden="true"/></button>
        : <button key="send" id="send" type="submit" title={t('chat.sendHint')} className="button primary" disabled={!can.send}>{t('reader.send')}<span aria-hidden="true"> ↑</span></button>}
      </div></div>
    </form>
    {(active || !blocked) && <div className="composer-foot"><span role="status">{t(active?'reader.active':'chat.ready')}</span></div>}
  </div>;
}
