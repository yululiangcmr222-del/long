import { useSyncExternalStore } from 'react';
import { getLocale, t } from '@long/shared/i18n';
import { readEvents, type ChatEvent } from './stream';

import {mutate,ApiError} from './api';
import { requestCompact } from '@long/shared/compact-request';
import {trimIdle} from './idle';
import type {ToolCall} from './stream';
import {createRunProgress,updateRunProgress} from './shared/run-progress.js';
export type DraftFile = { key: string; name: string; source?: File; preview?: string };
export type RunFolds={trace?:boolean;thought?:boolean;opened:Set<string>};
export interface Run {
  startedAt?:number;
  outputUnits?:number;
  lastActivity?:number;
  progress?:ReturnType<typeof createRunProgress>;
  images?:string[];
  attachmentNames?:string[];
  tools?:Array<{call:ToolCall;since?:number;result?:ChatEvent['result']}>;
  sendingContent?:string;
  steering?:boolean;
  feedback?:string;
  feedbacks?:string[];
  prompt:string;
  runId?:string;
  stopping?:boolean;
  text:string;
  reasoning:string;
  tool?:string;
  error?:string;
  notice?:string;
}

import {toolBatch} from './tool-batch';

export function applyEvent(run:Run, event:ChatEvent, batch:ReturnType<typeof toolBatch>) {
  run.lastActivity=Date.now();
  const progress=run.progress??=createRunProgress();
  if(event.type==='run-start')progress.phase='waiting';
  if((event.type!=='tool-call'||event.call) && (event.type!=='tool-result'||event.result?.call)){
    updateRunProgress(progress,event);
  }
  if(run.startedAt!==undefined&&(event.type==='text-delta'||event.type==='reasoning-delta')){
    let units=run.outputUnits??0;
    for(const c of event.text??'')units+=c.codePointAt(0)!>127?1:0.25;
    run.outputUnits=units;
  }
  switch (event.type) {
    case 'run-start': run.runId = event.runId; break;
    case 'step-start': if (run.text) run.text += '\n\n'; break;
    case 'text-delta': run.text += event.text ?? ''; break;
    case 'reasoning-delta': run.reasoning += event.text ?? ''; break;
    case 'tool-call':
      if(event.call)run.tools=batch.add(event.call,Date.now());
      break;
    case 'tool-result': {
      const result=event.result;
      if(!result?.call)break;
      run.tools=batch.finish({...result,call:result.call});
      break;
    }
    case 'steer': {

      run.feedback=t(event.applied?'feedback.steeringApplied':'feedback.steeringSkipped',{content:event.content});
      run.feedbacks=[...(run.feedbacks??[]),run.feedback!];
      break;
    }
    case 'error': run.error = event.detail ?? t('reader.error'); break;
    case 'done':
      if (!run.text) run.text = event.result?.text ?? '';
      if (event.result?.error) run.error = event.result.error;
      if (event.result?.aborted) run.notice = t('reader.cancelled');
  }
}

const headers = () => ({'content-type':'application/json','x-long-locale':getLocale()});

// An in-flight POST belongs to its session, not the selected React component.
const updates = typeof window!=='undefined' && 'BroadcastChannel' in window ? new BroadcastChannel('long-session-refresh') : null;
export function notifySession(id:string) { updates?.postMessage(id); }
// BroadcastChannel does not echo to its sender. Keep the owner's sidebar current too.
const localUpdates=new Set<(id:string)=>void>();
export function runChanged(id:string){
  notifySession(id);
  for(const reload of localUpdates)reload(id);
}
export function onSessionUpdate(reload:(id:string)=>void) {
  const receive=(event:MessageEvent)=>{if(typeof event.data==='string')reload(event.data);};
  localUpdates.add(reload);
  updates?.addEventListener('message',receive);
  return ()=>{localUpdates.delete(reload);updates?.removeEventListener('message',receive);};
}
function createChannel(id:string) {
  let uploading=false;
  let uploadError='';
  let remotePending=false;
  type Instruction={id?:string;content:string};
  let queue:{runId:string;items:Instruction[]}={runId:'',items:[]};
  let queueVersion=0;
  const consumedDuringSend=new Set<string>();
  function updateQueue(runId:string,items:Instruction[]){queue={runId,items};queueVersion++;}
  function removeQueued(runId:string,key:string){
    if(queue.runId===runId)updateQueue(runId,queue.items.filter(item=>item.id!==key));
  }
  function accepted(runId:string,content:string,key?:string){
    if(!key){notice=t('reader.withdrawUnsupported');return;}
    if(consumedDuringSend.has(key))return;
    const previous=queue.runId===runId?queue.items:[];
    updateQueue(runId,[...previous.filter(item=>item.id!==key),{id:key,content}]);
  }
  const cancelling=new Set<string>();
  let recovery:{runId:string;pending:boolean;error?:string}|undefined;
  let compacting:AbortController|undefined;
  let remoteId:string|undefined;
  const listeners = new Set<()=>void>();
  let live:Run | undefined;
  let lastFolds:{id?:string;folds:RunFolds;prompt:string;base:number}|undefined;
  let notice = '';
  let revision = 0;
  let draftVersion = 0;

  let frame = 0;
  let batch:ReturnType<typeof toolBatch>|undefined;
  function publish() {
    batch=undefined;
    cancelAnimationFrame(frame);
    frame = 0;
    view = live ? {...live} : undefined;
    for (const listener of listeners) listener();
  }
  let view: Run | undefined;
  return {
    retention(){
      return {draft:this.draft || (this.files.length?'attachments':''),images:this.images,uploading,busy:!!live||!!compacting,subscribed:listeners.size>0,
        pending:remotePending || cancelling.size>0 || !!recovery?.pending,failure:!!uploadError};
    },
    draft:'',
    files:[] as DraftFile[],
    submission(){return {draft:this.draft,images:this.images,files:[...this.files],version:draftVersion};},
    setFiles(files:DraftFile[]){this.files=files;this.images=files.flatMap(f=>f.preview?[f.preview]:[]);this.edit(this.draft);},
    consume(version:number,withImages=false){
      if(version!==draftVersion)return;
      if(withImages){this.images=[];this.files=[];}
      this.edit('');
    },
    images:[] as string[],
    uploading:()=>uploading,
    uploadError:()=>uploadError,
    beginUpload(){
      if(uploading || live || compacting || remoteId)return false;
      uploading=true;
      uploadError='';
      publish();
      return true;
    },
    finishUpload(error=''){
      uploading=false;
      uploadError=error;
      publish();
    },
    attach(images:string[]) { this.images=images; this.edit(this.draft); },
    edit(text:string) {
      draftVersion++;
      this.draft = text;
      for (const listener of listeners) listener();
    },
    subscribe(listener:()=>void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    current:()=>view,
    folds(id:string|undefined,prompt:string,base:number){
      if(!lastFolds||lastFolds.id!==id||lastFolds.prompt!==prompt)lastFolds={id,prompt,base,folds:{opened:new Set()}};
      return lastFolds.folds;
    },
    takeFolds(base:number,prompt:string){
      if(live||!lastFolds||lastFolds.base!==base||lastFolds.prompt!==prompt)return;
      const folds=lastFolds.folds;
      lastFolds=undefined;
      return folds;
    },
    busy:()=>!!view||!!compacting,
    compacting:()=>!!compacting,
    cancelCompact(){compacting?.abort();},
    async compact(command?:string,blocked=false){
      if(compacting)return;
      if(blocked||live||uploading||remoteId||(command&&(this.images.length||this.files.length))){
        notice=t('activity.compactUnavailable');publish();return;
      }
      const submitted=draftVersion;
      const controller=compacting=new AbortController();
      notice=t('activity.compacting');publish();notifySession(id);
      try {
        const result=await requestCompact(`/api/sessions/${encodeURIComponent(id)}/compact`,command?.trim().slice(8).trim(),
          controller.signal,(progress:string)=>{notice=progress;publish();});
        if(command===this.draft)this.consume(submitted);
        notice=t('activity.compactResult',{before:result.tokensBefore,after:result.tokensAfter,seconds:(result.durationMs/1000).toFixed(1)});
      }catch(e){notice=controller.signal.aborted?t('reader.cancelled'):(e as Error).message;}
      finally{compacting=undefined;this.refresh();runChanged(id);}
    },
    notice:()=>notice,
    revision:()=>revision,
    refresh() { revision++; publish(); },
    recovery:()=>recovery,
    async recover(runId:string,action:'retry-save'|'acknowledge'){
      if(this.busy() || recovery?.pending)return;
      recovery={runId,pending:true};
      publish();
      notifySession(id);
      try {
        await mutate(`/api/runs/${action}`,'POST',{sessionId:id,runId,confirmed:true});
        recovery=undefined;
      } catch(e){
        recovery={runId,pending:false,error:(e as Error).message};
      } finally {
        this.refresh();
        runChanged(id);
      }
    },
    remotePending:()=>remotePending,
    steeringQueue:()=>queue,
    queueVersion:()=>queueVersion,
    reconcileSteering(runId:string,items:Instruction[],version:number){
      if(version!==queueVersion || remotePending || live?.steering || (live?.runId??remoteId)!==runId)return;
      if(queue.runId===runId && items.length===queue.items.length && items.every((item,i)=>item.id===queue.items[i]?.id && item.content===queue.items[i]?.content))return;
      updateQueue(runId,items);publish();
    },
    observe(runId?:string) {remoteId=runId; },
    async send(prompt:string,resume=false) {
      if ((!prompt.trim() && !this.images.length && !this.files.length) || live || compacting || uploading) return;
      uploadError='';
      const submitted=this.submission();
      const images = resume?[]:submitted.images;
      const message=prompt;
      const files=resume?[]:submitted.files;
      const attachments:string[]=[];
      const progress=createRunProgress();
      progress.phase='connecting';
      const run:Run = {prompt:message,images,attachmentNames:resume?[]:submitted.files.map(f=>f.name),text:'',reasoning:'',progress,startedAt:performance.now()};
      live = run;
      if(!resume)this.consume(submitted.version,true);
      const cleared=draftVersion;
      const restore=()=>{
        if(resume || cleared!==draftVersion)return;
        this.images=images;
        this.edit(prompt);
        this.files=submitted.files;
      };
      notice = '';
      publish();
      let receivedHeaders=false;
      let sendingChat=false;
      try {
        for(const file of files){
          if(!file.source)continue;
          const data=await new Promise<string>((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(String(reader.result).split(',')[1]!);
            reader.onerror=()=>reject(Error(t('feedback.fileRead')));
            reader.readAsDataURL(file.source!);
          });
          const result=await mutate<{id:string}>('/api/uploads','POST',{sessionId:id,name:file.name,data});
          attachments.push(result.id);
        }
        sendingChat=true;
        const response = await fetch('/api/chat',{method:'POST',headers:headers(),body:JSON.stringify({sessionId:id,message,images,attachments})});
        receivedHeaders=true;
        if (!response.ok) {
          restore();
          notice = (await response.json()).error ?? `HTTP ${response.status}`;
          return;
        }
        if (!response.body) throw Error('No SSE');
        let savedError=false;
        await readEvents(response.body, event => {
          applyEvent(run,event,batch??=toolBatch(run.tools));
          if(event.type==='done')savedError=!!event.result?.error;
          if(event.type==='run-start')runChanged(id);
          if(event.type==='steer' && event.instructionId && run.runId){
            if(run.steering)consumedDuringSend.add(event.instructionId);
            removeQueued(run.runId,event.instructionId);
          }
          if (!frame) frame = requestAnimationFrame(publish);
        });
        // A completed result is already persisted; its error belongs to the reply.
        notice = run.notice ?? (run.error && !savedError ? run.error : '');
      } catch (error) {
        // A failed chat connection is ambiguous: retain input but never replay the POST.
        if(!receivedHeaders)restore();
        notice = sendingChat ? run.notice ?? run.error ?? t('reader.lost') : (error as Error).message;
      } finally {
        live = undefined;
        runChanged(id);
        this.refresh();
      }
    },
    async withdraw(runId:string,instructionId:string,content:string){
      try{
        const result=await mutate<{content:string}>('/api/runs/steer-withdraw','POST',{sessionId:id,runId,id:instructionId});
        removeQueued(runId,instructionId);
        this.edit(this.draft ? `${this.draft}\n${result.content}` : result.content);
        notice='';publish();return true;
      }catch(e){
        if(e instanceof ApiError && e.status===409){removeQueued(runId,instructionId);notice=e.message;publish();return false;}
        this.edit(this.draft ? `${this.draft}\n${content}` : content);
        notice=t('reader.withdrawUncertain')+' '+(e as Error).message;publish();return false;
      }
    },
    async steer(runId:string) {
      const run=live;
      const submitted=draftVersion;
      const original=this.draft;
      const content=original.trim();
      if(!run){
        if(remotePending || remoteId!==runId || !content || this.images.length || this.files.length)return;
        remotePending=true;
        notice='';
        publish();
        try {
          const response=await mutate<{id?:string}>('/api/runs/steer','POST',{sessionId:id,runId,content});
          if(!live && remoteId===runId){accepted(runId,content,response.id);this.consume(submitted);}
        } catch(e){
          if(!live && remoteId===runId)notice=(e as Error).message;
        } finally {
          remotePending=false;
          this.refresh();
        }
        return;
      }
      if(run.runId!==runId || run.stopping || run.steering || !content || this.images.length || this.files.length)return;
      run.steering=true;
      consumedDuringSend.clear();
      run.sendingContent=content;
      notice='';
      publish();
      try {
        const response=await mutate<{id?:string}>('/api/runs/steer','POST',{sessionId:id,runId,content});
        if(live===run){
          accepted(runId,content,response.id);
          this.consume(submitted);
        }
      } catch(e) {
        if(live!==run)return;
        notice=(e as Error).message;
      } finally {
        delete run.sendingContent;
        run.steering=false;
        if(live===run)publish();
      }
    },
    stopping:(runId?:string)=>!!runId && cancelling.has(runId),
    async stop(runId:string) {
      const run = live;
      if (cancelling.has(runId) || (run ? run.runId !== runId || run.stopping : remoteId!==runId)) return;
      cancelling.add(runId);
      if (run) run.stopping = true;
      publish();
      try {
        const response = await fetch('/api/runs/cancel',{method:'POST',headers:headers(),body:JSON.stringify({sessionId:id,runId})});
        if (!response.ok) throw Error(String(response.status));
      } catch {
        if (live !== run || (!run && remoteId!==runId)) return;
        if (run) run.stopping = false;
        notice = t('reader.cancelFailed');
      } finally {
        cancelling.delete(runId);
        if(!run && !live && remoteId===runId)this.refresh();
        else publish();
      }
    },
  };
}
export type Channel = ReturnType<typeof createChannel>;
const channels = new Map<string,Channel>();
updates?.addEventListener('message',event=>{
  const channel=channels.get(event.data);
  if(channel && !channel.busy())channel.refresh();
});
export function channelFor(id:string) {
  const existing=channels.get(id);
  const channel=existing ?? createChannel(id);
  if(existing)channels.delete(id);
  channels.set(id,channel);
  if(!existing)trimIdle(channels,12,item=>item.retention());
  return channel;
}
export function useChannel<T>(channel:Channel, get:()=>T) {
  return useSyncExternalStore(channel.subscribe,get);
}
