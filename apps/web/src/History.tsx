import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Overview,useBudget } from './Overview';
import { startScrollDiagnostics } from './shared/scroll-diagnostics.js';
import { ScrollDiagnostics, type ScrollDiagnosticsController } from './ScrollDiagnostics';
import { t } from '@long/shared/i18n';
import { api, loadSession, recentPageStats, type Info, type Session, type Snapshot } from './api';
import { Composer } from './Composer';
import { Welcome } from './Welcome';
import { liveToMessages, pageToMessages } from './aui/adapter';
import { LongThreadRuntime } from './aui/runtime';
import { LongThread } from './aui/LongThread';
import { useLiveRun } from './aui/useLiveRun';
import { useChannel, type Channel } from './runs';
import { ChartColumn, FilesIcon, Search as SearchIcon, X as XIcon } from 'lucide-react';
import { LongModelSelector } from './components/LongModelSelector';
import { ConversationMapAui } from './components/assistant-ui/elements/conversation-map.aui';
import { TooltipIconButton } from './components/assistant-ui/elements/tooltip-icon-button';
import { Workbench } from './Workbench';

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
  return <>{text.slice(0,at)}<mark className="rounded-[2px] bg-foreground/[0.12] px-0.5 text-foreground">{text.slice(at,at+query.length)}</mark>{text.slice(at+query.length)}</>;
}
function Search({snapshot,jump,scroller,pages,close}:{close:()=>void;snapshot:Snapshot;jump:(match:Match)=>void;scroller:React.RefObject<HTMLDivElement|null>;pages:Snapshot[]}) {
  const [current,setCurrent]=useState<number>();
  const results=useRef<HTMLDivElement>(null);
  const header=useRef<HTMLDivElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const [query,setQuery] = useState('');
  const [matches,setMatches] = useState<Match[]>([]);
  const [limit,setLimit] = useState(50);
  const [next,setNext]=useState<number>();
  const [after,setAfter]=useState<number>();
  const [attempt,retry]=useState(0);
  const [failed,setFailed] = useState(false);
  const [settled,setSettled] = useState(false);
  useLayoutEffect(()=>{
    const controller = new AbortController();
    if(after===undefined){setLimit(50);setMatches([]);}
    setNext(undefined);setFailed(false);setSettled(false);
    const timer = setTimeout(()=>{
      const params = new URLSearchParams({historyPage:'0',revision:snapshot.historyRevision,find:query});
      if(after!==undefined)params.set('after',String(after));
      void api<{matches:Match[];next?:number}>(`/api/sessions/${encodeURIComponent(snapshot.session.id)}?${params}`,{signal:controller.signal,cache:'no-store'})
        .then(data=>{
          if(controller.signal.aborted)return;
          setMatches(old=>after===undefined?data.matches:old.concat(data.matches));
          setNext(data.next);
          setSettled(true);
        },()=>{if(!controller.signal.aborted){setFailed(true);setSettled(true);}});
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
    if(row && panel){
      // Start the list at the active row, just below the pinned header, so no
      // row is left half hidden under it.
      const pinned=header.current?.offsetHeight ?? 0;
      panel.scrollTop=row.offsetTop-pinned-4;
    }
  },[position,start]);
  const searching=!!query;
  const browsing=position>=0;
  return <div ref={results} className="reader-results relative max-h-[25vh] overflow-y-auto border-b border-border bg-background" onKeyDown={e=>{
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
    <div className="mx-auto w-full max-w-[calc(var(--max-width)+2.5rem)] px-5 pb-1.5 max-[900px]:px-4">
      <div ref={header} className="sticky top-0 z-10 -mx-5 flex flex-col gap-2 border-b border-border/70 bg-background px-5 pt-3 pb-2 max-[900px]:-mx-4 max-[900px]:px-4">
        {browsing && <progress className="reader-progress block h-0.5 w-full appearance-none overflow-hidden rounded-full bg-border [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-foreground/45 [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-border [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-foreground/45" aria-label={t('reader.find')} value={position+1} max={matches.length}/>}
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true"/>
          <input ref={input} className="h-9 w-full rounded-lg border border-border bg-muted/50 pr-10 pl-9 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:bg-background focus-visible:ring-3 focus-visible:ring-ring/30 [&::-webkit-search-cancel-button]:hidden" autoFocus type="search" aria-label={t('reader.query')} placeholder={t('reader.query')} value={query} onChange={e=>{setAfter(undefined);setQuery(e.target.value);}}/>
          {query && <button type="button" className="absolute top-1/2 right-1.5 grid size-7 -translate-y-1/2 place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label={t('reader.clearQuery')} title={t('reader.clearQuery')} onClick={()=>{setAfter(undefined);setQuery('');input.current?.focus();}}><XIcon className="size-3.5" aria-hidden="true"/></button>}
        </div>
        <div className="flex min-h-4 items-center justify-between gap-3 text-[11px] leading-4 text-muted-foreground">
          <span aria-live="polite">
            {searching ? (matches.length>0 ? t('reader.results',{count:matches.length})+(next!==undefined?'+':'') : settled && !failed ? t('reader.noMatch') : '') : t('activity.outline')}
          </span>
          {browsing && <span className="tabular-nums">{position+1} / {matches.length}</span>}
        </div>
      </div>
      <div className="flex flex-col gap-0.5 pt-0.5 pb-1">
        {failed && <p role="alert" className="m-0 flex items-center gap-2 px-3 py-1.5 text-[13px]">{t('reader.failed')} <button className="inline-flex h-7 items-center rounded-md border border-border px-2 text-xs hover:bg-muted" onClick={()=>retry(n=>n+1)}>{t('reader.retry')}</button></p>}
        {start>0 && <button className="block h-8 w-full cursor-pointer rounded-lg border-0 bg-transparent px-3 text-center text-[13px] text-muted-foreground hover:bg-muted" onClick={()=>setLimit(limit+100)}>…</button>}
        {matches.slice(start,start+limit).map((m,index)=><button className="flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-3 py-1.5 text-left text-[13px] leading-5 text-foreground hover:bg-muted [&[aria-current=location]]:bg-muted [&[aria-current=location]]:font-medium" aria-current={!query && m.index===current?'location':undefined} key={m.index} onClick={()=>jump(m)}>{searching
          ? <span className="min-w-0 line-clamp-3 [overflow-wrap:anywhere]">{highlight(m.text || t('reader.emptyPrompt'),query.trim())}</span>
          : <><span className="w-5 shrink-0 text-right text-[11px] leading-5 tabular-nums text-muted-foreground" aria-hidden="true">{start+index+1}</span><span className="min-w-0 truncate">{m.text || t('reader.emptyPrompt')}</span></>}</button>)}
        {(matches.length>start+limit||next!==undefined) && <button className="block h-8 w-full cursor-pointer rounded-lg border-0 bg-transparent px-3 text-center text-[13px] text-muted-foreground hover:bg-muted" onClick={()=>{if(matches.length<=start+limit)setAfter(next);setLimit(limit+50);}}>…</button>}
      </div>
    </div>
  </div>;
}

export function History({snapshot,channel,change,info,openSession}: {snapshot:Snapshot;channel:Channel;info?:Info;openSession:(id:string)=>void;change:(id:string,patch:(Partial<Session>&{archived?:boolean})|null)=>void}) {
  const [overview,setOverview]=useState(false);
  const budget=useBudget(snapshot,overview,info);
  const [search,setSearch] = useState(false);
  const searchToggle=useRef<HTMLButtonElement>(null);
  const [workbench,setWorkbench] = useState(()=>{try{return localStorage.getItem('long-workbench-open')==='1';}catch{return false;}});
  useEffect(()=>{try{localStorage.setItem('long-workbench-open',workbench?'1':'0');}catch{/* Optional. */}},[workbench]);
  const target = useRef<number | null>(null);
  const headingTarget=useRef<string|undefined>(undefined);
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
  // Persisted history objects must stay stable while only the live run is
  // streaming. assistant-ui caches conversions by message identity, and the
  // conversation map reuses summaries/projections by the same identity.
  const persistedMessages = useMemo(() => pages.flatMap(pageToMessages), [pages]);
  const liveMessages = useMemo(
    () => !newer && live?.run
      ? liveToMessages(live.run, pages.at(-1)!, { truncated: live.truncated, running: true })
      : [],
    [pages, newer, live?.run, live?.truncated],
  );
  const messages = useMemo(
    () => liveMessages.length ? [...persistedMessages, ...liveMessages] : persistedMessages,
    [persistedMessages, liveMessages],
  );
  useLayoutEffect(() => { if (live) follow(); }, [live?.run]);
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
  async function jump(match:Match,heading?:string) {
    pending.current?.abort();
    const request = pending.current = new AbortController();
    try {
      const data = match.page ? await loadSession(session.id,request.signal,match.page,snapshot.historyRevision) : snapshot;
      if (request.signal.aborted) return;
      following.current = false;
      target.current = match.index;
      headingTarget.current=heading;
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
        const heading = headingTarget.current && Array.from(row.querySelectorAll('h1,h2,h3')).find((node) => node.textContent?.startsWith(headingTarget.current!));
        (heading || row).scrollIntoView({ block: 'center' });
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
        const top = (entry.target as HTMLElement).dataset.readerEdge === 'older';
        const distance = top ? el.scrollTop : el.scrollHeight-el.scrollTop-el.clientHeight;
        if (distance < 200) void move(top ? -1 : 1);
      }
    }, {root:el, rootMargin:'120px 0px'});
    el.querySelectorAll('.reader-edge').forEach(node => observer.observe(node));
    return () => { disposed = true; cancelAnimationFrame(frame); observer.disconnect(); };
  }, [pages]);

  return <LongThreadRuntime messages={messages} running={busy || !!activeRun} viewport={scroller}>
    <div className="flex min-h-0 min-w-0 flex-1">
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className={`reader-info topbar relative ${overview?'z-20':'z-[5]'} flex min-h-12 items-center gap-2 overflow-visible border-b border-border bg-background pl-12 pr-4 max-[900px]:min-h-[52px] [@media(max-height:480px)]:min-h-11 [@media(max-height:480px)]:py-1`}>
      <ScrollDiagnostics diagnostics={diagnostics} />
      <div className="brand-text mr-auto flex min-w-0 flex-1 items-center"><h1 className="m-0 min-w-0 truncate text-sm font-medium leading-tight"><strong className="font-[inherit]">{session.title}</strong></h1></div>
      <TooltipIconButton id="context-budget" tooltip={budget.title} className="context-budget ml-auto size-8 flex-none text-muted-foreground data-[level=high]:text-destructive" data-reader-overview onMouseEnter={budget.load} onFocus={budget.load} data-level={budget.high?'high':undefined} aria-label={budget.label} aria-expanded={overview} aria-controls="session-overview" onClick={()=>{budget.load();setOverview(!overview);}}><ChartColumn className="size-4" aria-hidden="true"/></TooltipIconButton>
      {overview && <Overview retry={budget.retry} compact={busy||activeRun||blockedRun||workspaceUnavailable||snapshot.startConflict?undefined:()=>void channel.compact()} summary={budget.summary} failed={budget.failed} key={snapshot.historyRevision} snapshot={snapshot} close={()=>setOverview(false)}/>}
      <TooltipIconButton tooltip={t('reader.find')} className="icon-button size-8 flex-none text-muted-foreground" data-reader-search ref={searchToggle} aria-expanded={search} onClick={()=>setSearch(!search)}><SearchIcon className="size-4" aria-hidden="true"/></TooltipIconButton>
      <TooltipIconButton tooltip={t('workbench.toggle')} className="icon-button size-8 flex-none text-muted-foreground" data-workbench-toggle aria-expanded={workbench} aria-controls="workbench-panel" onClick={()=>setWorkbench(!workbench)}><FilesIcon className="size-4" aria-hidden="true"/></TooltipIconButton>
      {session.archivedAt && <span className="flex-none text-xs text-muted-foreground">{t('reader.mode')}</span>}
      {workspaceUnavailable && <span className="flex-none text-xs text-muted-foreground">{t('reader.unavailable')}</span>}
      {error && !busy && <button className="inline-flex h-7 items-center rounded-md border border-border px-2 text-xs" onClick={() => {latest();channel.refresh();}}>{t('reader.refresh')}</button>}
      {(busy || activeRun) && <span className="visually-hidden">{t('reader.active')}</span>}
      {!!blockedRun && <span className="flex-none text-xs text-muted-foreground">{t('reader.blocked')}</span>}
      {error && <span role="alert">{error}</span>}
    </div>
    {search && <Search key={snapshot.historyRevision} close={()=>{setSearch(false);searchToggle.current?.focus();}} snapshot={snapshot} jump={jump} scroller={scroller} pages={pages}/>}
    <div className={"messages @container min-h-0 flex-1 overflow-auto overflow-anchor-auto bg-background pb-6 pt-4" + (!snapshot.messages.length && !busy && !activeRun ? " !mt-auto !flex !basis-auto !flex-col !items-center !justify-center !overflow-visible !pb-2 !pt-6" : "")} ref={scroller} tabIndex={0} aria-label={session.title}
      onWheel={e=>{if(e.deltaY<0&&!e.ctrlKey&&e.currentTarget.scrollTop>0)following.current=false;}}
      onScroll={e => {
        const el = e.currentTarget;
        following.current = !newer && el.scrollHeight-el.scrollTop-el.clientHeight <= 8;
        setPaused(!following.current);
      }}>
      <ConversationMapAui side="right" className="@max-[860px]:[&>div]:px-1 @max-[760px]:hidden"/>
      <div className="mx-auto flex w-full max-w-[calc(var(--max-width)+2.5rem)] flex-col px-5 max-[900px]:px-4">
        {!snapshot.messages.length && !busy && !activeRun && <Welcome onPick={prompt=>{channel.edit(prompt);requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.reader-footer textarea')?.focus());}}/>}
        {older && <button data-reader-edge="older" className="reader-edge mx-auto my-3 inline-flex h-8 items-center rounded-full border border-border bg-background px-3 text-sm font-medium shadow-xs hover:bg-accent" onClick={() => void move(-1)}>{t('reader.older')}</button>}
        <LongThread />
        {newer && <button data-reader-edge="newer" className="reader-edge mx-auto my-3 inline-flex h-8 items-center rounded-full border border-border bg-background px-3 text-sm font-medium shadow-xs hover:bg-accent" onClick={() => void move(1)}>{t('reader.newer')}</button>}
        {canResume&&<div className="msg assistant mx-auto flex w-full max-w-[var(--max-width)] flex-col gap-3 rounded-xl border border-border bg-card p-4 text-sm"><p className="m-0">{t('feedback.limit',{count:lastRun.steps??0})}</p>
          <button data-resume className="inline-flex h-8 items-center self-start rounded-full border border-border px-3 text-sm hover:bg-accent" onClick={()=>{latest();void channel.send(t('feedback.continuePrompt'),true);}}>{t('feedback.resume')}</button></div>}
      </div>
    </div>
    {(newer||paused) && <div className="jump-wrap relative z-[2] flex flex-none justify-center px-4 pb-2"><button id="jump-bottom" className="absolute bottom-3 inline-flex h-8 items-center rounded-full border border-border bg-background px-3 text-xs font-medium shadow-md hover:bg-accent" onClick={latest}>{t('reader.latest')}</button></div>}
    {session.archivedAt && <button className="mx-4 mb-2 inline-flex h-8 items-center self-center rounded-full border border-border px-3 text-sm hover:bg-accent disabled:opacity-50" data-reader-archive disabled={!!activeRun||busy} onClick={()=>change(session.id,{archived:false})}>{t('settings.resumeChat')}</button>}
    <Composer channel={channel} snapshot={snapshot} latest={latest} openSession={openSession} options={<LongModelSelector
      info={info}
      model={session.model}
      thinking={session.thinking}
      disabled={busy||!!activeRun}
      choose={model=>change(session.id,{model})}
      setThinking={thinking=>change(session.id,{thinking})}
    />}/>
    </div>
    {workbench && <Workbench snapshot={snapshot} pages={pages} onClose={()=>setWorkbench(false)}/>}
    </div>
  </LongThreadRuntime>;
}
