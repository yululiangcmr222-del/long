import {toolText} from './tool-display';
import { Fragment, memo, useLayoutEffect, useRef, useState } from 'react';
import { watchCode } from './highlight';
import { TextWindow } from './TextWindow';
import {replyGroups} from './tool-groups';
import {pendingTools,toolFoldKeys} from './tool-batch';
import { Photo, ToolBody } from './Media';
import type { ToolCall } from './stream';
import {createConversationOutline} from './shared/conversation-outline.js';
import {AssistantHead,CopyBody,RunUsage,ToolTrace,ToolSummary,FileChanges,RunError} from './MessageControls';
import { Overview,useBudget } from './Overview';
import { startScrollDiagnostics } from './shared/scroll-diagnostics.js';
import { renderMarkdown } from './shared/markdown.js';
import { getLocale, t } from '@long/shared/i18n';
import { api, loadSession, recentPageStats, type Info, type Session, type Snapshot } from './api';
import { Composer, Live } from './Live';
import { useChannel, type Channel } from './runs';

export function ModelPicker({info,model,choose,disabled}:{info:Info;model?:string;disabled?:boolean;choose:(key:string)=>void}){
  const catalog=info.modelCatalog??[];
  const groups=new Map<string,typeof catalog>();
  for(const model of catalog){
    const id=model.key.split('/')[0];
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id)!.push(model);
  }
  const keys=catalog.length ? catalog.map(m=>m.key) : info.models?.length ? info.models : [info.model];
  const requested=model??info.model;
  const aliases=catalog.filter(m=>m.id===requested);
  const selected=!keys.includes(requested) && aliases.length===1 ? aliases[0].key : requested;
  return <select disabled={disabled} className="model-select" aria-label={t('settings.pickModel')} value={selected} onChange={e=>choose(e.target.value)}>
    {!keys.includes(selected) && <option disabled value={selected}>{t('feedback.modelUnavailable',{model:selected})}</option>}
    {catalog.length ? Array.from(groups,([id,models])=><optgroup key={id} label={models[0].providerName}>
      {models.map(m=><option key={m.key} value={m.key} title={m.key}>{m.name || m.id}</option>)}
    </optgroup>) : keys.map(key=><option key={key}>{key}</option>)}
  </select>;
}

const Markdown = memo(function Markdown({text,locale}: {text:string;locale:string}) {
  const ref=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const buttons:HTMLButtonElement[]=[];
    ref.current?.querySelectorAll('pre > code').forEach(code=>{
      const button=document.createElement('button');
      button.className='button reader-copy';
      button.dataset.copyCode='';
      button.textContent=t('reader.copyCode');
      button.onclick=async()=>{
        try {await navigator.clipboard.writeText(code.textContent??'');button.textContent=t('reader.copied');}
        catch {button.textContent=t('reader.failed');}
      };
      code.parentElement?.before(button);
      buttons.push(button);
    });
    const stop=buttons.length && ref.current ? watchCode(ref.current):undefined;
    return ()=>{stop?.();buttons.forEach(button=>button.remove());};
  },[text,locale]);
  if(text.length>32768) return <TextWindow text={text} format={value=><Markdown text={value} locale={locale}/>}/>;
  return <div ref={ref} className="markdown" dangerouslySetInnerHTML={{__html:renderMarkdown(text)}}/>;
});

function Fold({label, text, expanded, index,call,error,duration,missing}: {missing?:boolean;duration?:number;label:string; text:string; expanded:Set<string>; index:string;call?:ToolCall;error?:boolean}) {
  const [open, setOpen] = useState(() => expanded.has(index));
  return <details className={call||error!==undefined?'tool':'reasoning'} open={open} onToggle={event => {
    const next = event.currentTarget.open;
    if (next) expanded.add(index); else expanded.delete(index);
    setOpen(next);
  }}>
    <summary>{call||error!==undefined?<ToolSummary call={call} missing={missing} error={error} duration={duration}/>:label}</summary>{open && (call ? <ToolBody call={call} error={error} text={text}/> : <div className="reasoning-text"><TextWindow text={text}/></div>)}
  </details>;
}

const Page = memo(function Page({data, expanded}: {data:Snapshot;expanded:Set<string>;locale:string}) {
  const runs = new Map(data.runs?.map(run=>[run.messageIndex,run]));
  const groups=replyGroups(data.messages,data.offset,new Set(runs.keys()));
  return <section className="reader-page" data-page={data.page}>
    {groups.map(indices => {
      const index=data.offset+indices[0]!;
      const m=data.messages[indices[0]!]!;
      let run=runs.get(index);
      if (m.role === 'user') {
        const content=typeof m.displayContent==='string'?m.displayContent:typeof m.content==='string'?m.content:'';
        return <Fragment key={index}>{m.steering ? <div data-index={index} className="steering-note">{t(m.steering.applied?'feedback.steeringApplied':'feedback.steeringSkipped',{content})}</div> : <article data-index={index} className="msg user"><div className="bubble">
        {content}{m.attachmentNames?.map((name,i)=><div key={`file-${i}`}>{name}</div>)}{m.imageSlots?.map(slot=><Photo key={`slot-${slot}`} src={{session:data.session.id,page:data.page,revision:data.historyRevision,index,slot,identity:m.imageIdentities?.[slot]}}/>)}
        {m.images?.map((url,i)=> typeof url==='string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(url) && <Photo key={i} src={url}/>)}
      </div><CopyBody text={content}/></article>}
        {run&&<article className="msg assistant"><AssistantHead run={run}/>{run.error&&<RunError message={run.error}/>}<RunUsage run={run}/></article>}
        </Fragment>;
      }
      const texts:string[]=[], thoughts:string[]=[];
      const tools:Array<{call?:ToolCall;result?:Snapshot['messages'][number];index:number}>=[];
      const pending=pendingTools();
      for(const i of indices){
        const part=data.messages[i]!;
        run=runs.get(data.offset+i)??run;
        if(part.role==='assistant'){
          if(typeof part.content==='string'&&part.content.trim())texts.push(part.content);
          if(part.reasoning)thoughts.push(part.reasoning);
          for(const call of part.toolCalls??[]){pending.add(call.id,tools.length);tools.push({call,index:data.offset+i});}
        }else{
          const slot=pending.take(part.toolCallId);
          if(slot===undefined)tools.push({result:part,index:data.offset+i});
          else tools[slot]!.result=part;
        }
      }
      const content=texts.join('\n\n');
      if(!thoughts.length&&!content&&!run&&!tools.length)return null;
      const traceKey=`trace:${index}`;
      return <article key={index} data-index={index} data-indices={indices.map(i=>data.offset+i).join(' ')} className="msg assistant">
        <AssistantHead run={run} model={data.session.model}/>
        {!!thoughts.length&&<Fold index={`thought:${index}`} expanded={expanded} label={t('reader.reasoning')} text={thoughts.join('\n\n')}/>}
        {!!tools.length&&<ToolTrace initialOpen={expanded.has(traceKey)} onOpen={open=>{if(open)expanded.add(traceKey);else expanded.delete(traceKey);}} steps={run?.steps} duration={run?.durationMs} count={tools.length} failed={tools.filter(x=>x.result?.isError).length}>
          {tools.map(({call,result},slot)=><Fold key={slot} index={`tool:${index}:${slot}`} expanded={expanded} call={call} error={!!result?.isError} duration={result?.durationMs} label="" missing={!result} text={result?toolText(call?.name,result):t('tools.noResult')}/>)}
        </ToolTrace>}
        {content && <Markdown text={content} locale={getLocale()}/>}
        {!!tools.length&&<FileChanges tools={tools}/>}
        {run?.error&&!tools.some(item=>item.result?.isError)&&<RunError message={run.error}/>}
        {(content||run)&&<div className="message-footer">{run&&<RunUsage run={run}/>}<CopyBody text={content}/></div>}
      </article>;
    })}
  </section>;
});

const maxPages = 3;
interface Position {revision:string; pages?:Snapshot[]; numbers:number[]; top:number; expanded:Set<string>}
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
    el.querySelectorAll('.reader-page').forEach(node=>resize.observe(node));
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
  return <div ref={results} className="reader-results" onKeyDown={e=>{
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
    {position>=0 && <progress aria-label={t('reader.find')} value={position+1} max={matches.length}/>}
    <input autoFocus type="search" placeholder={t('reader.query')} value={query} onChange={e=>{setAfter(undefined);setQuery(e.target.value);}}/>
    {failed && <p role="alert">{t('reader.failed')} <button onClick={()=>retry(n=>n+1)}>{t('reader.retry')}</button></p>}
    {start>0 && <button onClick={()=>setLimit(limit+100)}>…</button>}
    {matches.slice(start,start+limit).map(m=><button aria-current={!query && m.index===current?'location':undefined} key={m.index} onClick={()=>jump(m)}>{highlight(m.text || t('reader.emptyPrompt'),query.trim())}</button>)}
    {(matches.length>start+limit||next!==undefined) && <button onClick={()=>{if(matches.length<=start+limit)setAfter(next);setLimit(limit+50);}}>…</button>}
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
  const [expanded] = useState(() => restore?.expanded ?? new Set<string>());
  const [pages,setPages] = useState(() => restore?.pages ?? [snapshot]);
  const [error,setError] = useState('');
  const older = pages[0]!.page + 1 < snapshot.pages;
  const newer = pages.at(-1)!.page > 0;
  const lastRun=snapshot.runs?.at(-1);
  const canResume=lastRun?.finishReason==='max-steps' && !newer && !busy && !activeRun && !blockedRun && !snapshot.startConflict && !workspaceUnavailable && !session.archivedAt && pages.at(-1)?.historyRevision===snapshot.historyRevision && !snapshot.messages.slice(lastRun.messageIndex-snapshot.offset+1).some(m=>m.role==='assistant'||(m.role==='user'&&!m.internal));
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>createConversationOutline(scroller.current!,{
    pause(){following.current=false;},allTurns(){setSearch(true);},
    total:snapshot.pages,
    seek:snapshot.pages>1? (ratio:number)=>void seekPage(ratio):undefined,
    turns:snapshot.pages>1?async (signal:AbortSignal,after:number)=>{
      const params=new URLSearchParams({historyPage:'0',revision:snapshot.historyRevision,find:'',outline:'1',batch:'200',after:String(after)});
      const data=await api<{matches:Match[];next?:number}>(`/api/sessions/${encodeURIComponent(session.id)}?${params}`,{signal,cache:'no-store'});
      return {next:data.next,items:data.matches.flatMap(match=>match.headings?.map(h=>({index:match.index,level:h.level,label:h.text,jump:()=>void jump(match,h.text)}))??[{index:match.index,level:0,label:match.text||t('reader.emptyPrompt'),jump:()=>void jump(match)}])};
    }:undefined,
  }),[session.id,snapshot.historyRevision]);
  const anchor = useRef<{node:Element;top:number} | null>(null);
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
  function restoreRunFolds(){
    if(activeRun||busy)return;
    const groups=replyGroups(snapshot.messages,snapshot.offset,new Set(snapshot.runs?.map(r=>r.messageIndex)));
    for(const [position,indices] of groups.entries()){
      const user=snapshot.messages[indices[0]!]!;
      const reply=groups[position+1];
      if(user.role!=='user'||!reply||snapshot.messages[reply[0]!]!.role==='user')continue;
      const folds=channel.takeFolds(snapshot.offset+indices[0]!,user.displayContent??user.content);
      if(!folds)continue;
      const index=snapshot.offset+reply[0]!;
      if(folds.trace===true)expanded.add(`trace:${index}`);
      if(folds.thought)expanded.add(`thought:${index}`);
      const keyFor=toolFoldKeys();
      reply.flatMap(i=>snapshot.messages[i]!.toolCalls??[]).forEach((call,slot)=>{
        if(folds.opened.has(keyFor(call.id)))expanded.add(`tool:${index}:${slot}`);
      });
      return true;
    }
  }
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
      const completed=restoreRunFolds();
      if (following.current) latest();
      else if(completed&&!newer&&pages.length===1&&pages[0]?.offset===snapshot.offset){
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
      const nodes = scroller.current!.querySelectorAll('.reader-page');
      const node = nodes[direction < 0 ? 0 : nodes.length-1]!;
      anchor.current = {node,top:node.getBoundingClientRect().top};
      following.current = false;
      setError('');
      setPages(direction < 0 ? [page,...pages].slice(0,maxPages) : [...pages,page].slice(-maxPages));
    } catch (e) {
      if (!request.signal.aborted) setError(t(e instanceof Error && e.message === '409' ? 'reader.changed':'reader.failed'));
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  useLayoutEffect(() => {
    const el = scroller.current!;
    const diagnostics=startScrollDiagnostics(el,()=>({follow:following.current,pages:savedPages.current.length,cache:cacheStats()}));
    const panel=document.querySelector<HTMLElement>('[data-scroll-diagnostics]');
    if(diagnostics && panel) {
      panel.style.position='static';
      el.parentElement?.querySelector('.reader-info')?.append(panel);
    }
    positions.delete(session.id);
    return () => {
      diagnostics?.dispose();
      pending.current?.abort();
      if (!following.current || expanded.size) {
        const retained = savedPages.current;
        // Keep only small wire pages. Large transcripts restore by page number instead.
        const cacheable=retained.reduce((sum,page)=>sum+(page.wireSize??Infinity),0)<=2_000_000;
        positions.set(session.id,{revision:retained[0]!.historyRevision,pages:cacheable?retained:undefined,
          numbers:retained.map(page=>page.page),top:el.scrollTop,expanded});
        if (positions.size > 3) positions.delete(positions.keys().next().value!);
      }
    };
  },[]);
  useLayoutEffect(() => {
    const el = scroller.current!;
    savedPages.current = pages;
    const saved = anchor.current;
    anchor.current = null;
    if (target.current!==null) {
      if(seekTarget.current!==undefined)el.scrollTop=seekTarget.current*(el.scrollHeight-el.clientHeight);
      else {
        const row=el.querySelector(`[data-index="${target.current}"],[data-indices~="${target.current}"]`);
        const heading=headingTarget.current && Array.from(row?.querySelectorAll('h1,h2,h3')??[]).find(node=>node.textContent?.startsWith(headingTarget.current!));
        (heading||row)?.scrollIntoView({block:'center'});
      }
      target.current=null;
    } else if (saved) el.scrollTop += saved.node.getBoundingClientRect().top - saved.top;
    else if (initial.current !== undefined) { el.scrollTop = initial.current; initial.current = undefined; }
    else follow();
    let disposed = false;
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
    return () => { disposed = true; observer.disconnect(); };
  }, [pages]);

  return <>
    <div className="reader-info topbar">
      <div className="brand-text"><div className="breadcrumb">{snapshot.workspace?.name} {snapshot.workspace?.branch}</div><h1><strong>{session.title}</strong></h1></div>
      <button id="context-budget" className="button ghost context-budget" data-reader-overview onMouseEnter={budget.load} onFocus={budget.load} data-level={budget.high?'high':undefined} aria-label={budget.label} title={budget.title} aria-expanded={overview} aria-controls="session-overview" onClick={()=>{budget.load();setOverview(!overview);}}><svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19V13M12 19V5M19 19V9"/></svg></button>
      {overview && <Overview retry={budget.retry} compact={busy||activeRun||blockedRun||workspaceUnavailable||snapshot.startConflict?undefined:()=>void channel.compact()} summary={budget.summary} failed={budget.failed} key={snapshot.historyRevision} snapshot={snapshot} close={()=>setOverview(false)}/>}
      <button className="icon-button" data-reader-search ref={searchToggle} aria-label={t('reader.find')} title={t('reader.find')} aria-expanded={search} onClick={()=>setSearch(!search)}><svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg></button>
      {session.archivedAt && <span>{t('reader.mode')}</span>}
      {workspaceUnavailable && <span>{t('reader.unavailable')}</span>}
      {error && !busy && <button className="button" onClick={() => {latest();channel.refresh();}}>{t('reader.refresh')}</button>}
      {(busy || activeRun) && <span>{t('reader.active')}</span>}
      {!!blockedRun && <span>{t('reader.blocked')}</span>}
      {error && <span role="alert">{error}</span>}
    </div>
    {search && <Search key={snapshot.historyRevision} close={()=>{setSearch(false);searchToggle.current?.focus();}} snapshot={snapshot} jump={jump} scroller={scroller} pages={pages}/>}
    <div className="messages" ref={scroller} tabIndex={0} aria-label={session.title}
      onWheel={e=>{if(e.deltaY<0&&!e.ctrlKey&&e.currentTarget.scrollTop>0)following.current=false;}}
      onScroll={e => {
        const el = e.currentTarget;
        following.current = !newer && el.scrollHeight-el.scrollTop-el.clientHeight <= 8;
        setPaused(!following.current);
      }}>
      {!snapshot.messages.length && !busy && !activeRun && <section className="empty reader-home"><img className="welcome-mark" src="/long-pal.svg" alt=""/><div className="welcome-copy"><h2>Long</h2><p>{t('chat.welcome')}</p></div></section>}
      {older && <button className="button reader-edge" onClick={() => void move(-1)}>{t('reader.older')}</button>}
      {pages.map(data => <Page key={data.offset} data={data} expanded={expanded} locale={getLocale()}/>)}
      {newer ? <button className="button reader-edge" onClick={() => void move(1)}>{t('reader.newer')}</button>
        : <Live channel={channel} snapshot={snapshot} follow={follow}/>}
      {canResume&&<div className="msg assistant"><p>{t('feedback.limit',{count:lastRun.steps??0})}</p>
        <button data-resume className="button ghost" style={{alignSelf:'flex-start'}} onClick={()=>{latest();void channel.send(t('feedback.continuePrompt'),true);}}>{t('feedback.resume')}</button></div>}
    </div>
    {(newer||paused) && <div className="jump-wrap"><button id="jump-bottom" className="button ghost" onClick={latest}>{t('reader.latest')}</button></div>}
    {session.archivedAt && <button className="button ghost" data-reader-archive disabled={!!activeRun||busy} onClick={()=>change(session.id,{archived:false})}>{t('settings.resumeChat')}</button>}
    <Composer channel={channel} snapshot={snapshot} latest={latest} openSession={openSession} options={info && <>
      <ModelPicker disabled={busy||!!activeRun} info={info} model={session.model} choose={model=>change(session.id,{model})}/>
      <select disabled={busy||!!activeRun} className="model-select" aria-label={t('settings.effort')} title={t('settings.effortHelp')} value={session.thinking ?? 'default'} onChange={e=>change(session.id,{thinking:e.target.value})}>
        {['default','low','medium','high'].map(v=><option key={v} value={v}>{v[0]!.toUpperCase()+v.slice(1)}</option>)}
      </select>
    </>}/>
  </>;
}
