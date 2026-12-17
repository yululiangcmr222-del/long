import { getLocale } from '../../../examples/web/i18n.js';
import type { ChatEvent } from './stream.ts';
import type { HistoryMessage } from './history.ts';

export interface Workspace { id: string; name: string; path:string; projectRoot?:string; projectName?:string; branch?:string|null; checkoutRoot?:string; unavailable?: boolean }
export interface CatalogModel {key:string; id:string; name:string; providerName:string; contextWindow?:number}
export interface Info {model:string; models:string[]; sandbox:string; modelCatalog?:CatalogModel[]}
export class LocalTreeChanges extends Error {}
export class ApiError extends Error {readonly status:number;constructor(message:string,status:number){super(message);this.status=status;}}
export async function api<T = unknown>(path:string, options:RequestInit = {}):Promise<T> {
  const response = await fetch(path, {...options,headers:{'content-type':'application/json','x-long-locale':getLocale(),...options.headers}});
  const payload = await response.json().catch(() => ({}));
  if (response.status===400 && payload.localTreeChanges===true) throw new LocalTreeChanges(payload.error);
  if (!response.ok) throw new ApiError(payload.error ?? `HTTP ${response.status}`,response.status);
  return payload;
}
export function mutate<T=unknown>(path:string,method:string,body?:unknown) {
  return api<T>(path,{method,body:JSON.stringify(body)});
}
export interface Session {
  id: string; title: string; updatedAt?:string; workspaceId: string; executionWorkspaceId?: string; archivedAt?: string;
  model?:string; thinking?:string; running?:boolean;
}
export interface Snapshot {
  wireSize?:number;
  session: Session;
  workspace?:Workspace | null;
  messages: HistoryMessage[];
  runs?: Array<{messageIndex:number;at?:string;model?:string;durationMs?:number;steps?:number;finishReason?:string;error?:string;usage?:{inputTokens:number;outputTokens:number;cacheReadTokens?:number}}>;
  historyRevision: string;
  page: number;
  pages: number;
  offset: number;
  startConflict?: {error?:string;temporary?:boolean;blockedSessionId?:string} | null;
  activeRun?: { runId: string; cancelling?:boolean; preview?:{input:HistoryMessage; events:ChatEvent[]; truncated:boolean} } | null;
  recoveryPending?:boolean;
  blockedRun?: {reason:string;runId:string;recoveryAction?:string|null;toolHint?:string|{phase:string;step:number;batch:number}} | null;
  workspaceUnavailable?: boolean;
}

async function get<T>(path: string, signal: AbortSignal, onSize?:(bytes:number)=>void): Promise<T> {
  const response = await fetch(path, { signal, cache: 'no-store', headers:{'x-long-locale':getLocale()} });
  if (!response.ok) throw new Error(String(response.status));
  onSize?.(Number(response.headers.get('content-length')));
  return response.json();
}

export async function loadSidebar(signal: AbortSignal) {
  const [{ workspaces }, { sessions, unreadable }] = await Promise.all([
    get<{ workspaces: Workspace[] }>('/api/workspaces', signal),
    get<{ sessions: Session[]; unreadable?: string[] }>('/api/sessions?scope=registered&includeArchived=true', signal),
  ]);
  return { workspaces, sessions, unreadable };
}

// Reuse only immutable messages. Workspace, model, runs and availability always come from the server.
const recent=new Map<string,Pick<Snapshot,'historyRevision'|'messages'|'offset'|'wireSize'>>();
export function recentPageStats(){
  let recentWireBytes=0;
  for(const page of recent.values())recentWireBytes+=page.wireSize??0;
  return {recentEntries:recent.size,recentWireBytes};
}
export async function loadSession(id: string, signal: AbortSignal, page=0, revision?:string): Promise<Snapshot> {
  const params = new URLSearchParams({historyPage:String(page),deferMedia:'1'});
  if (revision) params.set('revision', revision);
  const cached=page===0 ? recent.get(id) : undefined;
  if(cached)params.set('knownPage',cached.historyRevision);
  let size=0;
  const result = await get<Snapshot>(`/api/sessions/${encodeURIComponent(id)}?${params}`, signal,bytes=>{size=bytes;});
  if (result.page !== page || result.session.id !== id) throw Error('Page mismatch');
  const reused=result.messages===undefined && cached && cached.historyRevision===result.historyRevision && cached.offset===result.offset;
  if(reused && cached)result.messages=cached.messages;
  if(!Array.isArray(result.messages))throw Error('Page mismatch');
  result.wireSize=reused && cached ? cached.wireSize : size||undefined;
  if(page===0 && !signal.aborted){
    recent.delete(id);
    if(!result.activeRun && !result.blockedRun && (reused || (size>0 && size<=2_000_000))){
      recent.set(id,{historyRevision:result.historyRevision,messages:result.messages,offset:result.offset,wireSize:result.wireSize});
      if(recent.size>3)recent.delete(recent.keys().next().value!);
    }
  }
  return result;
}

export async function pollSession(previous:Snapshot,signal:AbortSignal):Promise<Snapshot> {
  const active=previous.activeRun;
  const id=previous.session.id;
  if(active?.preview){
    const {events}=active.preview;
    // Only a trailing delta can grow. Use UTF-16 offsets, matching JS slice on both ends.
    const last=events.at(-1);
    const growing=last?.type==='text-delta'||last?.type==='reasoning-delta';
    const cursor=events.length-(growing?1:0);
    const textOffset=growing ? last.text?.length ?? 0 : 0;
    const params=new URLSearchParams({historyPage:'0',previewRun:active.runId,cursor:String(cursor),textOffset:String(textOffset)});
    try {
      const delta=await get<{runId:string;cursor:number;textOffset?:number;events:ChatEvent[];truncated:boolean;cancelling:boolean}>(`/api/sessions/${encodeURIComponent(id)}?${params}`,signal);
      if(delta.runId===active.runId && delta.cursor===cursor && Array.isArray(delta.events)){
        // Older servers omit textOffset and return a complete event instead.
        if(delta.textOffset){
          const first=delta.events[0];
          if(!growing || delta.textOffset!==textOffset || first?.type!==last.type || typeof first.text!=='string')return loadSession(id,signal);
          first.text=last.text+first.text;
        }
        const unchanged=growing ? delta.events.length===1 && delta.events[0]?.type===last.type && delta.events[0]?.text===last.text : !delta.events.length;
        const preview=unchanged && active.preview.truncated===delta.truncated ? active.preview :
          {...active.preview,truncated:delta.truncated,events:unchanged?events:events.slice(0,cursor).concat(delta.events)};
        if(preview===active.preview && active.cancelling===delta.cancelling)return previous;
        return {...previous,activeRun:{...active,cancelling:delta.cancelling,preview}};
      }
    }catch(error){
      if(signal.aborted || !(error instanceof Error) || error.message!=='409')throw error;
    }
  }
  return loadSession(id,signal);
}

export function latestOnly<T>(accept: (value: T) => void, fail: () => void) {
  let current: AbortController | undefined;
  function cancel() {
    current?.abort();
    current = undefined;
  }
  return {
    cancel,
    async run(load: (signal: AbortSignal) => Promise<T>,background=false) {
      if(background && current)return;
      cancel();
      const request = current = new AbortController();
      try {
        const result = await load(request.signal);
        if (current === request) accept(result);
      } catch {
        if (current === request) fail();
      } finally {
        if(current===request)current=undefined;
      }
    },
  };
}
