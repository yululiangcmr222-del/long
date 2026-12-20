import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {ConversationOutline} from './ConversationOutline';
import type {OutlineScroll} from './outlineTypes';

import { Overview,useBudget } from './Overview';
import { startScrollDiagnostics } from './shared/scroll-diagnostics.js';
import { ScrollDiagnostics, type ScrollDiagnosticsController } from './ScrollDiagnostics';
import { t } from '@long/shared/i18n';
import { api, loadSession, recentPageStats, type Info, type Session, type Snapshot } from './api';
import { Composer } from './Composer';
import { Welcome } from './Welcome';
import { buildThreadMessages } from './aui/adapter';
import { LongThreadRuntime } from './aui/runtime';
import { LongThread } from './aui/LongThread';
import { useLiveRun } from './aui/useLiveRun';
import { useChannel, type Channel } from './runs';
import { ChartColumn, Search as SearchIcon } from 'lucide-react';
import { LongModelSelector } from './components/LongModelSelector';

const maxPages = 3;
interface Position {revision:string; pages?:Snapshot[]; numbers:number[]; top:number}
const positions = new Map<string,Position>();
// Wire estimates by cache; shared messages may be counted in both. Never export IDs.
function cacheStats(){
  let positionWireBytes=0;
  for(const entry of positions.values()){
    for(const page of entry.pages??[])positionWireBytes+=page.wireSize??0;
  }
  return {...recentPageStats(),positions:positions.size,positionWireBytes};
}

type Match = {index:number;page:number;text:string;headings?:{level:number;text:string}[]};
function highlight(text:string,query:string) {
  if(!query)return text;
  const at=text.toLowerCase().indexOf(query.toLowerCase());
  if(at<0)return text;
  return <>{text.slice(0,at)}<mark>{text.slice(at,at+query.length)}</mark>{text.slice(at+query.length)}</>;
}
function Search({snapshot,jump,scroller,pages,close}:{close:()=>void;snapshot:Snapshot;jump:(match:Match)=>void;scroller:React.RefObject<HTMLDivElement|null>;pages:Snapshot[]}) {
  const [current,setCurrent]=useState<number>();
  const results=useRef<HTMLDivElement>(null);
  const [query,setQuery] = useState('');
  const [matches,setMatches] = useState<Match[]>([]);
  const [limit,setLimit] = useState(50);
  const [next,setNext]=useState<number>();
  const [after,setAfter]=useState<number>();
  const [attempt,retry]=useState(0);
  const [failed,setFailed] = useState(false);
  useLayoutEffect(()=>{
    const controller = new AbortController();
    if(after===undefined){setLimit(50);setMatches([]);}
    setNext(undefined);setFailed(false);
    const timer = setTimeout(()=>{
      const params = new URLSearchParams({historyPage:'0',revision:snapshot.historyRevision,find:query});
      if(after!==undefined)params.set('after',String(after));
      void api<{matches:Match[];next?:number}>(`/api/sessions/${encodeURIComponent(snapshot.session.id)}?${params}`,{signal:controller.signal,cache:'no-store'})
        .then(data=>{
          if(controller.signal.aborted)return;
          setMatches(old=>after===undefined?data.matches:old.concat(data.matches));
          setNext(data.next);
        },()=>{if(!controller.signal.aborted)setFailed(true);});
    },after===undefined?180:0);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[snapshot.historyRevision,query,after,attempt]);
  useLayoutEffect(()=>{
    const el=scroller.current;
    if(query || !el || !matches.length)return;
    const rows=Array.from(el.querySelectorAll<HTMLElement>('.msg.user[data-index]'));
    let frame=0;
    function measure(){
      frame=0;
      const line=el!.getBoundingClientRect().top+el!.clientHeight*0.3;
      let lo=0,hi=rows.length;
      while(lo<hi){
        const mid=(hi+lo)>>>1;
        if(rows[mid]!.getBoundingClientRect().top<=line)lo=mid+1;
        else hi=mid;
      }
      const row=rows[Math.max(0,lo-1)];
      if(row)setCurrent(Number(row.dataset.index));
    }
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(measure);};
    const resize=new ResizeObserver(schedule);
    el.querySelectorAll('.msg').forEach(node=>resize.observe(node));
    el.addEventListener('scroll',schedule,{passive:true});
    schedule();
    return ()=>{cancelAnimationFrame(frame);resize.disconnect();el.removeEventListener('scroll',schedule);};
  },[pages,query,matches,scroller]);
  const position=query?-1:matches.findIndex(m=>m.index===current);
  const start=Math.max(0,position-Math.floor(limit/2));
  useLayoutEffect(()=>{
    const panel=results.current;
    const row=panel?.querySelector<HTMLElement>('[aria-current=location]');
    if(row && panel)panel.scrollTop=row.offsetTop-panel.clientHeight/2;
  },[position,start]);
  return <div ref={results} className="reader-results relative max-h-[25vh] overflow-auto px-5 py-2" onKeyDown={e=>{
    if(e.nativeEvent.isComposing)return;
    if(e.key==='Escape'){
      e.preventDefault();
      if(query){setAfter(undefined);setQuery('');}else close();
    }else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      const items=Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input,button'));
      const target=items[items.indexOf(e.target as HTMLElement)+(e.key==='ArrowDown'?1:-1)];
      if(target){e.preventDefault();target.focus();}
    }
  }}>
    {position>=0 && <progress className="sticky top-0 block h-1 w-full accent-primary" aria-label={t('reader.find')} value={position+1} max={matches.length}/>}
    <input className="sticky top-1 w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm outline-none focus-visible:border-ring" autoFocus type="search" placeholder={t('reader.query')} value={query} onChange={e=>{setAfter(undefined);setQuery(e.target.value);}}/>
    {failed && <p role="alert">{t('reader.failed')} <button onClick={()=>retry(n=>n+1)}>{t('reader.retry')}</button></p>}
    {start>0 && <button className="block w-full cursor-pointer rounded-md p-2 text-left text-[13px] hover:bg-accent" onClick={()=>setLimit(limit+100)}>…</button>}
    {matches.slice(start,start+limit).map(m=><button className="block w-full cursor-pointer rounded-md border-0 bg-transparent p-2 text-left text-[13px] text-inherit hover:bg-accent [&[aria-current=location]]:bg-accent [&[aria-current=location]]:font-semibold [overflow-wrap:anywhere]" aria-current={!query && m.index===current?'location':undefined} key={m.index} onClick={()=>jump(m)}>{highlight(m.text || t('reader.emptyPrompt'),query.trim())}</button>)}
    {(matches.length>start+limit||next!==undefined) && <button className="block w-full cursor-pointer rounded-md p-2 text-left text-[13px] hover:bg-accent" onClick={()=>{if(matches.length<=start+limit)setAfter(next);setLimit(limit+50);}}>…</button>}
  </div>;
}

export function History({snapshot,channel,change,info,openSession}: {snapshot:Snapshot;channel:Channel;info?:Info;openSession:(id:string)=>void;change:(id:string,patch:(Partial<Session>&{archived?:boolean})|null)=>void}) {
  const [overview,setOverview]=useState(false);
  const budget=useBudget(snapshot,overview,info);
  const [search,setSearch] = useState(false);
  const searchToggle=useRef<HTMLButtonElement>(null);
  const target = useRef<number | null>(null);
  const headingTarget=useRef<string|undefined>(undefined);
  const seekTarget=useRef<number|undefined>(undefined);
  const {session,activeRun,blockedRun,workspaceUnavailable} = snapshot;
  const busy = useChannel(channel,channel.busy);
  const [restore] = useState(() => {
    const last = positions.get(session.id);
    return last?.revision === snapshot.historyRevision ? last : undefined;
  });
  const [pages,setPages] = useState(() => restore?.pages ?? [snapshot]);
  const [error,setError] = useState('');
  const older = pages[0]!.page + 1 < snapshot.pages;
  const newer = pages.at(-1)!.page > 0;
  const lastRun=snapshot.runs?.at(-1);
  const canResume=lastRun?.finishReason==='max-steps' && !newer && !busy && !activeRun && !blockedRun && !snapshot.startConflict && !workspaceUnavailable && !session.archivedAt && pages.at(-1)?.historyRevision===snapshot.historyRevision && !snapshot.messages.slice(lastRun.messageIndex-snapshot.offset+1).some(m=>m.role==='assistant'||(m.role==='user'&&!m.internal));
  const scroller = useRef<HTMLDivElement>(null);
  const live = useLiveRun(channel, snapshot);
  const messages = useMemo(
    () => buildThreadMessages(pages, !newer && live ? { run: live.run, truncated: live.truncated, running: true } : undefined),
    [pages, newer, live?.run, live?.truncated],
  );
  useLayoutEffect(() => { if (live) follow(); }, [live?.run]);
  const outlineScroll = useMemo<OutlineScroll>(()=>({
    pause(){following.current=false;},allTurns(){setSearch(true);},
    total:snapshot.pages,
    seek:snapshot.pages>1? (ratio:number)=>void seekPage(ratio):undefined,
    turns:snapshot.pages>1?async (signal:AbortSignal,after:number)=>{
      const params=new URLSearchParams({historyPage:'0',revision:snapshot.historyRevision,find:'',outline:'1',batch:'200',after:String(after)});
      const data=await api<{matches:Match[];next?:number}>(`/api/sessions/${encodeURIComponent(session.id)}?${params}`,{signal,cache:'no-store'});
      return {next:data.next,items:data.matches.flatMap(match=>match.headings?.map(h=>({index:match.index,level:h.level,label:h.text,jump:()=>void jump(match,h.text)}))??[{index:match.index,level:0,label:match.text||t('reader.emptyPrompt'),jump:()=>void jump(match)}])};
    }:undefined,
  }),[session.id,snapshot.historyRevision,snapshot.pages]);
  const anchor = useRef<{index:string;top:number} | null>(null);
  const pending = useRef<AbortController | null>(null);
  const following = useRef(!restore);
  const [paused,setPaused]=useState(!!restore);
  const initial = useRef(restore?.pages ? restore.top : undefined);
  const previous = useRef(snapshot.historyRevision);
  const savedPages = useRef(pages);

  function follow() {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }
  async function seekPage(ratio:number){
    const position=ratio*snapshot.pages;
    const group=Math.min(snapshot.pages-1,Math.floor(position));
    await jump({index:-1,text:'',page:snapshot.pages-1-group},undefined,position-group);
  }
  async function jump(match:Match,heading?:string,seek?:number) {
    pending.current?.abort();
    const request = pending.current = new AbortController();
    try {
      const data = match.page ? await loadSession(session.id,request.signal,match.page,snapshot.historyRevision) : snapshot;
      if (request.signal.aborted) return;
      following.current = false;
      target.current = match.index;
      headingTarget.current=heading;
      seekTarget.current=seek;
      setSearch(false); setError(''); setPages([data]);
    } catch { if(!request.signal.aborted)setError(t('reader.changed')); }
    finally { if(pending.current===request)pending.current=null; }
  }
  useLayoutEffect(()=>{
    if(!restore || restore.pages)return;
    const controller=pending.current=new AbortController();
    void Promise.all(restore.numbers.map(page=>page===0?snapshot:
      loadSession(session.id,controller.signal,page,restore.revision))).then(restored=>{
      if(controller.signal.aborted)return;
      initial.current=restore.top;
      setPages(restored);
    },()=>{if(!controller.signal.aborted)setError(t('reader.changed'));})
      .finally(()=>{if(pending.current===controller)pending.current=null;});
    return ()=>controller.abort();
  },[]);
  function latest() {
    target.current = null;
    pending.current?.abort();
    pending.current = null;
    anchor.current = null;
    following.current = true;
    setPaused(false);
    setError('');
    setPages([snapshot]);
  }
  useLayoutEffect(() => {
    if (previous.current !== snapshot.historyRevision) {
      pending.current?.abort();
      pending.current=null;
      anchor.current=null;
      target.current=null;
      previous.current = snapshot.historyRevision;
      if (following.current) latest();
      else if(!newer&&pages.length===1&&pages[0]?.offset===snapshot.offset){
        setPages([snapshot]);
      }else setError(t('reader.changed'));
    }
  },[snapshot.historyRevision]);

  async function move(direction:number) {
    if (pages[0]!.historyRevision!==previous.current || pending.current || anchor.current || (direction < 0 ? !older : !newer)) return;
    const request = pending.current = new AbortController();
    const next = direction < 0 ? pages[0]!.page + 1 : pages.at(-1)!.page - 1;
    try {
      const page = next === 0 && snapshot.historyRevision === pages[0]!.historyRevision ? snapshot :
        await loadSession(session.id,request.signal,next,pages[0]!.historyRevision);
      if (request.signal.aborted) return;
      if (direction < 0) {
        const node = scroller.current!.querySelector<HTMLElement>('.msg[data-index]');
        if (node) anchor.current = {index:node.dataset.index!,top:node.getBoundingClientRect().top};
      }
      following.current = false;
      setError('');
      setPages(direction < 0 ? [page,...pages].slice(0,maxPages) : [...pages,page].slice(-maxPages));
    } catch (e) {
      if (!request.signal.aborted) setError(t(e instanceof Error && e.message === '409' ? 'reader.changed':'reader.failed'));
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  const [diagnostics,setDiagnostics]=useState<ScrollDiagnosticsController>(null);
  useLayoutEffect(() => {
    const el = scroller.current!;
    const diagnostics=startScrollDiagnostics(el,()=>({follow:following.current,pages:savedPages.current.length,cache:cacheStats()}));
    setDiagnostics(()=>diagnostics);
    positions.delete(session.id);
    return () => {
      diagnostics?.dispose();
      setDiagnostics(null);
      pending.current?.abort();
      if (!following.current) {
        const retained = savedPages.current;
        // Keep only small wire pages. Large transcripts restore by page number instead.
        const cacheable=retained.reduce((sum,page)=>sum+(page.wireSize??Infinity),0)<=2_000_000;
        positions.set(session.id,{revision:retained[0]!.historyRevision,pages:cacheable?retained:undefined,
          numbers:retained.map(page=>page.page),top:el.scrollTop});
        if (positions.size > 3) positions.delete(positions.keys().next().value!);
      }
    };
  },[]);
  useLayoutEffect(() => {
    const el = scroller.current!;
    savedPages.current = pages;
    let frame = 0;
    let attempts = 0;
    let stable = 0;
    let disposed = false;

    // assistant-ui applies external-store messages after this commit, so the
    // anchor is resolved on the first frame where the new page is in the DOM.
    const settle = (): boolean => {
      const saved = anchor.current;
      if (target.current !== null) {
        const row = el.querySelector(`[data-index="${target.current}"],[data-indices~="${target.current}"]`);
        if (!row) return false;
        if (seekTarget.current !== undefined) el.scrollTop = seekTarget.current * (el.scrollHeight - el.clientHeight);
        else {
          const heading = headingTarget.current && Array.from(row.querySelectorAll('h1,h2,h3')).find((node) => node.textContent?.startsWith(headingTarget.current!));
          (heading || row).scrollIntoView({ block: 'center' });
        }
        target.current = null;
        anchor.current = null;
        return true;
      }
      if (saved) {
        const node = el.querySelector<HTMLElement>(`.msg[data-index="${saved.index}"]`);
        if (!node) return false;
        const delta = node.getBoundingClientRect().top - saved.top;
        // Keep correcting until the anchor rests: late commits (images, code
        // highlighting, streamed parts) can still shift the rows above it.
        if (Math.abs(delta) < 0.5) {
          if (++stable >= 2) { anchor.current = null; return true; }
          return false;
        }
        stable = 0;
        el.scrollTop += delta;
        return false;
      }
      if (initial.current !== undefined) { el.scrollTop = initial.current; initial.current = undefined; return true; }
      follow();
      return true;
    };

    const tick = () => {
      if (disposed) return;
      if (!settle()) {
        if (attempts++ < 90) frame = requestAnimationFrame(tick);
        else { anchor.current = null; target.current = null; }
        return;
      }
      if (following.current && attempts === 0) {
        attempts = 1;
        frame = requestAnimationFrame(() => { if (!disposed && following.current) follow(); });
      }
    };
    tick();

    const observer = new IntersectionObserver(entries => {
      if (disposed) return;
      for (const entry of entries) {
        if (!entry.isIntersecting || el.scrollHeight <= el.clientHeight) continue;
        const top = entry.target === el.firstElementChild;
        const distance = top ? el.scrollTop : el.scrollHeight-el.scrollTop-el.clientHeight;
        if (distance < 200) void move(top ? -1 : 1);
      }
    }, {root:el, rootMargin:'120px 0px'});
    el.querySelectorAll('.reader-edge').forEach(node => observer.observe(node));
    return () => { disposed = true; cancelAnimationFrame(frame); observer.disconnect(); };
  }, [pages]);

  return <>
    <div className="reader-info topbar relative z-[5] flex min-h-12 items-center gap-2 overflow-visible border-b border-border bg-card pl-4 pr-12 max-[900px]:min-h-[52px] [@media(max-height:480px)]:min-h-11 [@media(max-height:480px)]:py-1">
      <ScrollDiagnostics diagnostics={diagnostics} />
      <div className="brand-text mr-auto flex min-w-0 flex-1 items-center"><h1 className="m-0 min-w-0 truncate text-[15px] font-medium leading-tight"><strong className="font-[inherit]">{session.title}</strong></h1></div>
      <button id="context-budget" className="context-budget ml-auto grid size-8 flex-none place-items-center rounded-lg border-0 bg-transparent p-0 text-muted-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground data-[level=high]:text-destructive" data-reader-overview onMouseEnter={budget.load} onFocus={budget.load} data-level={budget.high?'high':undefined} aria-label={budget.label} title={budget.title} aria-expanded={overview} aria-controls="session-overview" onClick={()=>{budget.load();setOverview(!overview);}}><ChartColumn className="size-4" aria-hidden="true"/></button>
      {overview && <Overview retry={budget.retry} compact={busy||activeRun||blockedRun||workspaceUnavailable||snapshot.startConflict?undefined:()=>void channel.compact()} summary={budget.summary} failed={budget.failed} key={snapshot.historyRevision} snapshot={snapshot} close={()=>setOverview(false)}/>}
      <button className="icon-button grid size-8 flex-none place-items-center rounded-lg border-0 bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground" data-reader-search ref={searchToggle} aria-label={t('reader.find')} title={t('reader.find')} aria-expanded={search} onClick={()=>setSearch(!search)}><SearchIcon className="size-4" aria-hidden="true"/></button>
      {session.archivedAt && <span className="flex-none text-[13px] text-muted-foreground">{t('reader.mode')}</span>}
      {workspaceUnavailable && <span className="flex-none text-[13px] text-muted-foreground">{t('reader.unavailable')}</span>}
      {error && !busy && <button className="inline-flex h-7 items-center rounded-md border border-border px-2 text-xs" onClick={() => {latest();channel.refresh();}}>{t('reader.refresh')}</button>}
      {(busy || activeRun) && <span className="visually-hidden">{t('reader.active')}</span>}
      {!!blockedRun && <span className="flex-none text-[13px] text-muted-foreground">{t('reader.blocked')}</span>}
      {error && <span role="alert">{error}</span>}
    </div>
    <ConversationOutline scroller={scroller} scroll={outlineScroll} revision={`${session.id}:${snapshot.historyRevision}`} />
    {search && <Search key={snapshot.historyRevision} close={()=>{setSearch(false);searchToggle.current?.focus();}} snapshot={snapshot} jump={jump} scroller={scroller} pages={pages}/>}
    <div className={"messages min-h-0 flex-1 overflow-auto overflow-anchor-auto px-[max(20px,calc((100%-var(--max-width))/2))] pb-6 pt-[clamp(16px,3vw,32px)] max-[900px]:px-4 max-[640px]:px-4" + (!snapshot.messages.length && !busy && !activeRun ? " !mt-auto !flex !basis-auto !flex-col items-center justify-center !overflow-visible !pb-2 !pt-6" : "")} ref={scroller} tabIndex={0} aria-label={session.title}
      onWheel={e=>{if(e.deltaY<0&&!e.ctrlKey&&e.currentTarget.scrollTop>0)following.current=false;}}
      onScroll={e => {
        const el = e.currentTarget;
        following.current = !newer && el.scrollHeight-el.scrollTop-el.clientHeight <= 8;
        setPaused(!following.current);
      }}>
      {!snapshot.messages.length && !busy && !activeRun && <Welcome onPick={prompt=>{channel.edit(prompt);requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.reader-footer textarea')?.focus());}}/>}
      {older && <button className="reader-edge mx-auto my-3 inline-flex h-8 items-center rounded-lg border border-border bg-background px-3 text-[13px] font-medium hover:bg-accent" onClick={() => void move(-1)}>{t('reader.older')}</button>}
      <LongThreadRuntime messages={messages} running={busy || !!activeRun}>
        <LongThread />
      </LongThreadRuntime>
      {newer && <button className="reader-edge mx-auto my-3 inline-flex h-8 items-center rounded-lg border border-border bg-background px-3 text-[13px] font-medium hover:bg-accent" onClick={() => void move(1)}>{t('reader.newer')}</button>}
      {canResume&&<div className="msg assistant mx-auto mb-8 flex w-full max-w-[var(--max-width)] flex-col gap-3"><p>{t('feedback.limit',{count:lastRun.steps??0})}</p>
        <button data-resume className="inline-flex h-8 items-center self-start rounded-lg border border-border px-3 text-[13px] hover:bg-accent" onClick={()=>{latest();void channel.send(t('feedback.continuePrompt'),true);}}>{t('feedback.resume')}</button></div>}
    </div>
    {(newer||paused) && <div className="jump-wrap relative z-[2] flex flex-none justify-center px-4 pb-2"><button id="jump-bottom" className="absolute bottom-3 inline-flex h-7 items-center rounded-full border border-border bg-card px-3 text-xs shadow-md hover:bg-accent" onClick={latest}>{t('reader.latest')}</button></div>}
    {session.archivedAt && <button className="mx-4 mb-2 inline-flex h-8 items-center self-center rounded-lg border border-border px-3 text-[13px] hover:bg-accent disabled:opacity-50" data-reader-archive disabled={!!activeRun||busy} onClick={()=>change(session.id,{archived:false})}>{t('settings.resumeChat')}</button>}
    <Composer channel={channel} snapshot={snapshot} latest={latest} openSession={openSession} options={<LongModelSelector
      info={info}
      model={session.model}
      thinking={session.thinking}
      disabled={busy||!!activeRun}
      choose={model=>change(session.id,{model})}
      setThinking={thinking=>change(session.id,{thinking})}
    />}/>
  </>;
}
