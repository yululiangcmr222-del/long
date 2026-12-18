import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { initSidebarResize } from './shared/sidebar-resize.js';
import { getLocale, setLocale, onLocaleChange, t } from '@long/shared/i18n';
import { api, mutate, latestOnly, loadSession, pollSession, loadSidebar, type Session, type Snapshot, type Workspace, type Info } from './api';
import { channelFor, useChannel, notifySession, onSessionUpdate } from './runs';
import { Home } from './Home';
import { History } from './History.tsx';
import { mountSettings } from './settings';
import { Folders } from './Folders';
import { Trees } from './Trees';

function useRead<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => latestOnly<T>(setValue, () => setError(t('reader.failed'))), []);
  // Start the asynchronous read before the loading frame paints on a session switch.
  useLayoutEffect(() => {
    setError('');
    void request.run(load);
    return request.cancel;
  }, [attempt, load, request]);
  useEffect(() => {
    const reconnect = () => setAttempt(n => n+1);
    window.addEventListener('online', reconnect);
    return () => window.removeEventListener('online', reconnect);
  }, []);
  const status = error ? <div role="alert">{error} <button className="button" onClick={() => setAttempt(n => n+1)}>{t('reader.retry')}</button></div>
    : !value ? <p role="status">{t('reader.loading')}</p> : null;
  return { value, status, request, reload:useCallback(()=>setAttempt(n=>n+1),[]) };
}

type Change = (id:string,patch:(Partial<Session>&{archived?:boolean})|null)=>void;
function SessionMenu({item,change,close,generate,generating,rename}:{rename:()=>void;item:Session;change:Change;close:()=>void;generate:()=>void;generating:boolean}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    const trigger=Array.from(document.querySelectorAll<HTMLElement>('[data-row-actions]')).find(el=>el.dataset.rowActions===item.id);
    const anchor=trigger?.getBoundingClientRect();
    dialog.showModal();
    if(anchor && anchor.bottom>0 && anchor.top<innerHeight){
      dialog.style.margin='0';
      dialog.style.left=`${Math.max(6,Math.min(anchor.right-dialog.offsetWidth,innerWidth-dialog.offsetWidth-8))}px`;
      const below=anchor.bottom+4;
      const top=below+dialog.offsetHeight<=innerHeight-8 ? below : anchor.top-dialog.offsetHeight-4;
      dialog.style.top=`${Math.max(6,top)}px`;
    }
  },[item.id]);
  const disabled=!!item.running || channelFor(item.id).busy();
  return <dialog ref={ref} className="reader-menu" onClick={e=>{if(e.target===e.currentTarget)close();}} aria-label={t('reader.actions')} onClose={close}>
    <button className="button" data-generate-title disabled={generating} onClick={()=>{generate();close();}}>{t(generating?'chat.busy':'settings.generate')}</button>
    <button className="button" data-reader-rename disabled={disabled} onClick={()=>{
      close();rename();
    }}>{t('settings.rename')}</button>
    <button className="button" data-menu-restore data-reader-archive disabled={disabled} onClick={()=>{change(item.id,{archived:!item.archivedAt});close();}}>{t(item.archivedAt?'settings.restore':'settings.archive')}</button>
    <button className="button danger" data-reader-delete disabled={disabled} onClick={()=>{if(confirm(t('feedback.deleteChat')))change(item.id,null);close();}}>{t('settings.delete')}</button>
  </dialog>;
}
function Detail({id,change,info,openSession}:{id:string;change:Change;info?:Info;openSession:(id:string)=>void}) {
  const channel = channelFor(id);
  const revision = useChannel(channel,channel.revision);
  const load = useMemo(() => (signal:AbortSignal) => loadSession(id, signal), [id,revision]);
  const {value,status,request} = useRead<Snapshot>(load);
  const owner=value?.startConflict?.blockedSessionId;
  useEffect(()=>{
    if(!owner)return;
    return onSessionUpdate(changed=>{
      if(changed===owner && !channel.busy())channel.refresh();
    });
  },[channel,owner]);
  useEffect(() => {
    if (!value || channel.busy() || status) return;
    if(!value.activeRun){
      // Revalidate on missed broadcasts too. Never POST or clear a block locally.
      if(!value.startConflict?.temporary && !value.recoveryPending && !owner)return;
      const wake=setTimeout(()=>{if(!channel.busy())channel.refresh();},owner?15000:2500);
      return ()=>clearTimeout(wake);
    }
    let disposed=false;
    const poll=async()=>{
      if(channel.busy() || disposed)return;
      let unchanged=false;
      await request.run(async signal=>{
        const next=await pollSession(value,signal);
        unchanged=!signal.aborted && next===value;
        return next;
      },true);
      // A changed snapshot schedules its own effect. Idle runs need another tick.
      if(!disposed && unchanged)timer=setTimeout(poll,1200);
    };
    let timer=setTimeout(poll,1200);
    return () => {disposed=true;clearTimeout(timer);};
  },[channel,value,request,status,load,owner]);
  return status ?? (value && <History snapshot={value} channel={channel} change={change} info={info} openSession={openSession}/>);
}

const Row = memo(function Row({id,title,archived,running,current,select}:{id:string;title:string;archived:boolean;running:boolean;current:boolean;select:(id:string)=>void}) {
  useSyncExternalStore(onLocaleChange,getLocale);
  return <div className={`session${current?' active':''}`}>
    <button className="session-main" data-session-id={id} title={title} onClick={()=>select(id)} aria-current={current} data-archived={archived}>
      {running && <span className="running-indicator" aria-label={t('reader.active')}/>}<span className="session-title">{title}</span>
    </button>
    <button data-row-actions={id} className="icon-button" aria-label={t('settings.session',{name:title})} aria-haspopup="dialog">•••</button>
  </div>;
});

declare global {
  interface Window {longSelection?:{get:()=>string|null;set:(value:string)=>void}}
}

export function App() {
  const locale = useSyncExternalStore(onLocaleChange, getLocale);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const {value, status,reload} = useRead(loadSidebar);
  useEffect(()=>onSessionUpdate(reload),[reload]);
  const [selected,select] = useState<string>();
  const restored=useRef(false);
  const [folded,setFolded]=useState(()=>{
    try {
      const ids:unknown=JSON.parse(sessionStorage.getItem('long-v2-folded') ?? '[]');
      if(Array.isArray(ids))return new Set<string>(ids.filter(id=>typeof id==='string'));
    } catch { /* Use in-memory preferences when storage is unavailable. */ }
    return new Set<string>();
  });
  const [lastWorkspace,setLastWorkspace]=useState(()=>{
    try { return sessionStorage.getItem('long-v2-workspace'); } catch { return null; }
  });
  useEffect(()=>{
    if(!value)return;
    const ids=value.workspaces.filter(w=>folded.has(w.id)).map(w=>w.id);
    try { sessionStorage.setItem('long-v2-folded',JSON.stringify(ids)); } catch { /* Optional. */ }
  },[folded,value?.workspaces]);
  useEffect(()=>{
    if(!value || restored.current)return;
    restored.current=true;
    try {
      const saved=sessionStorage.getItem('long-v2-session') ?? window.longSelection?.get() ?? localStorage.getItem('long-v2-session');
      if(saved && value.sessions.some(s=>s.id===saved))select(saved);
    } catch { /* Storage may be disabled. */ }
  },[value]);
  useEffect(()=>{
    if(!restored.current)return;
    try {
      const key='long-v2-session';
      const previous=sessionStorage.getItem(key);
      if(selected){
        sessionStorage.setItem(key,selected);
        if(window.longSelection)window.longSelection.set(selected);
        else localStorage.setItem(key,selected);
      }else{
        sessionStorage.removeItem(key);
        if(previous && window.longSelection)window.longSelection.set('');
        else if(previous && previous===localStorage.getItem(key))localStorage.removeItem(key);
      }
    } catch { /* Keep the selection in memory. */ }
  },[selected]);
  const pendingTitles=useRef(new Set<string>());
  const [generating,setGenerating]=useState(new Set<string>());
  async function generate(id:string){
    const pending=pendingTitles.current;
    if(pending.has(id))return;
    pending.add(id);
    setGenerating(new Set(pending));
    setError('');
    try {
      await mutate(`/api/sessions/${encodeURIComponent(id)}/generate-title`,'POST');
      channelFor(id).refresh();
      notifySession(id);
      reload();
    } catch(e){setError((e as Error).message);}
    finally {pending.delete(id);setGenerating(new Set(pending));}
  }
  const [menu,setMenu]=useState<string>();
  const [renaming,setRenaming]=useState<Session>();
  const menuItem=menu && value?.sessions.find(s=>s.id===menu);
  const [folders,setFolders]=useState(false);
  const [visible,showNav]=useState(()=>!matchMedia('(max-width:900px)').matches);
  const navigation=useRef(0);
  const choose=useCallback((id:string)=>{
    navigation.current++;
    select(id);
    if(matchMedia('(max-width:900px)').matches)showNav(false);
  },[]);
  useEffect(()=>{
    const phone=matchMedia('(max-width:900px)');
    const resize=()=>showNav(!phone.matches);
    phone.addEventListener('change',resize);
    return ()=>phone.removeEventListener('change',resize);
  },[]);
  const [info,setInfo] = useState<Info>();
  const [query,setQuery] = useState('');
  const [archive,setArchive]=useState(false);
  const [trees,setTrees] = useState<Workspace>();
  const [error,setError] = useState('');
  const lock = useRef(false);
  const session = value?.sessions.find(s=>s.id===selected);
  useEffect(()=>{if(session)setArchive(!!session.archivedAt);},[session?.id,session?.archivedAt]);
  const sessionWorkspace=session?.executionWorkspaceId ?? session?.workspaceId;
  const workspaceId=sessionWorkspace ?? value?.workspaces.find(w=>w.id===lastWorkspace && !w.unavailable)?.id;
  useEffect(()=>{
    if(!sessionWorkspace)return;
    setLastWorkspace(sessionWorkspace);
    try { sessionStorage.setItem('long-v2-workspace',sessionWorkspace); } catch { /* Optional. */ }
  },[sessionWorkspace]);
  const listed=useRef<string|undefined>(undefined);
  useEffect(()=>{
    // A new session can precede its sidebar response. Only clear a previously
    // listed selection that disappeared from a successful, complete scan.
    if(session || !selected)listed.current=selected;
    else if(value && listed.current===selected && !value.unreadable?.length){
      // A sidebar scan can coincide with replacement or retry-save. Only an
      // authoritative missing session should discard the current selection.
      const controller=new AbortController();
      void loadSession(selected,controller.signal).catch(error=>{
        if(controller.signal.aborted || error.message!=='404')return;
        select(previous=>previous===selected?undefined:previous);
        setMenu(id=>id===selected ? undefined : id);
      });
      return ()=>controller.abort();
    }
  },[session,selected,value]);
  const target=value?.workspaces.find(w=>w.id===workspaceId&&!w.unavailable)??value?.workspaces.find(w=>!w.unavailable);
  const settingsWorkspace=useRef<string|undefined>(undefined);
  settingsWorkspace.current=sessionWorkspace??target?.id;
  const current = useRef(session);
  current.current = session;
  useEffect(()=>{
    const settings = typeof BroadcastChannel==='function' ? new BroadcastChannel('long-model-settings') : null;
    const request = latestOnly<Info>(setInfo,()=>setInfo(undefined));
    const refresh = () => {
      void request.run(signal=>api<Info>('/api/info',{signal,cache:'no-store'}));
      if (current.current) channelFor(current.current.id).refresh();
    };
    settings?.addEventListener('message',refresh);
    refresh();
    const cleanup = mountSettings(()=>settingsWorkspace.current,
      ()=>!!current.current && channelFor(current.current.id).busy(),()=>{
        refresh();
        settings?.postMessage('changed');
      });
    const timer = setInterval(()=>{if (!document.hidden && !lock.current) reload();},8000);
    return ()=>{clearInterval(timer);settings?.close();request.cancel();cleanup();};
  },[reload]);
  async function execute(task:()=>Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setError('');
    try {await task(); reload();} catch(e) {setError((e as Error).message);} finally {lock.current=false;}
  }
  function change(id:string,patch:Parameters<Change>[1]) {
    void execute(async()=>{
      await mutate(`/api/sessions/${encodeURIComponent(id)}`,patch?'PATCH':'DELETE',patch ?? undefined);
      notifySession(id);
      if (patch) channelFor(id).refresh();
      else select(previous=>previous===id ? undefined : previous);
    });
  }
  function create(workspaceId:string,home?:{model?:string;thinking:string}) {
    const source=home?channelFor(`home:${workspaceId}`):undefined;
    const submitted=source?.submission();
    const origin=navigation.current;
    void execute(async()=>{
      const result = await mutate<{session:Session}>('/api/sessions','POST',{workspaceId,...home});
      if(source && submitted){
        const destination=channelFor(result.session.id);
        destination.edit(submitted.draft);
        destination.setFiles(submitted.files);
        source.consume(submitted.version,true);
        void destination.send(submitted.draft);
      }
      notifySession(result.session.id);
      if(origin!==navigation.current)return;
      setArchive(false);
      setFolded(previous=>{const next=new Set(previous);next.delete(workspaceId);return next;});
      setQuery('');
      choose(result.session.id);
    });
  }
  const {projects,groups} = useMemo(() => {
    const members=new Map<string,Workspace[]>();
    for(const w of value?.workspaces??[]){
      const root=w.projectRoot||w.path||w.id;
      const group=members.get(root)??[];
      group.push(w);
      members.set(root,group);
    }
    const owners=new Map<string,string>();
    const projects=Array.from(members.values(),group=>{
      const primary=group.find(w=>w.path===w.projectRoot&&!w.unavailable)
        ??group.find(w=>w.id===workspaceId&&!w.unavailable)
        ??group.find(w=>!w.unavailable)??group[0]!;
      for(const w of group)owners.set(w.id,primary.id);
      return primary;
    });
    const map = new Map<string, Session[]>();
    for (const s of value?.sessions ?? []) {
      if(!!s.archivedAt!==archive)continue;
      if (!s.title.toLowerCase().includes(query.trim().toLowerCase())) continue;
      const workspace=s.executionWorkspaceId ?? s.workspaceId;
      const key=owners.get(workspace)??workspace;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(s);
    }
    return {projects,groups:map};
  }, [value,query,archive,workspaceId]);
  useEffect(()=>{
    function shortcut(event:KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      const key=event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key==='k') {
        event.preventDefault();
        showNav(true);
        const search=document.querySelector<HTMLInputElement>('.reader nav input[type=search]');
        if(search?.offsetWidth)search.focus();
        else requestAnimationFrame(()=>search?.focus());
      } else if(key==='escape') {
        const menu=document.querySelector<HTMLDetailsElement>('.reader .row-menu[open]');
        if(menu){menu.open=false;menu.querySelector('summary')?.focus();}
        else if(matchMedia('(max-width:900px)').matches)showNav(false);
      } else if (event.altKey && key==='n' && !event.repeat) {
        event.preventDefault();
        start();
      }
    }
    function outside(event:PointerEvent){
      document.querySelectorAll<HTMLDetailsElement>('.project-menu[open]').forEach(el=>{if(!el.contains(event.target as Node))el.open=false;});
    }
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',shortcut);
    return ()=>{document.removeEventListener('keydown',shortcut);document.removeEventListener('pointerdown',outside);};
  },[workspaceId,value]);
  const safety = !info ? 'offline' : info.sandbox==='workspace' ? 'restricted' : 'unrestricted';
  const sidebar=useRef<HTMLElement>(null);
  useEffect(()=>initSidebarResize(sidebar.current,{
    get(key:string,fallback:string){try{return localStorage.getItem(key)??fallback;}catch{return fallback;}},
    set(key:string,value:string){try{localStorage.setItem(key,value);}catch{/* session-only width */}},
  }),[]);
  const start=(workspace?:string)=>{
    navigation.current++;
    if(workspace){setLastWorkspace(workspace);try{sessionStorage.setItem('long-v2-workspace',workspace);}catch{/* Optional. */}}
    if(!target){setFolders(true);return;}
    setArchive(false);setQuery('');select(undefined);
    if(matchMedia('(max-width:900px)').matches)showNav(false);
    requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.reader-footer textarea')?.focus());
  };
  return <div className="reader" data-sidebar={visible}>
    <header>
      <button className="button ghost" data-toggle-nav aria-expanded={visible} aria-label={t('reader.sidebar')} onClick={()=>showNav(!visible)}>☰</button>

    </header>
    {menuItem && <SessionMenu item={menuItem} rename={()=>setRenaming(menuItem)} generating={generating.has(menuItem.id)} generate={()=>void generate(menuItem.id)} close={()=>setMenu(undefined)} change={change}/>}
    <nav ref={sidebar} onClick={e=>{
      const id=(e.target as Element).closest<HTMLElement>('[data-row-actions]')?.dataset.rowActions;
      if(id)setMenu(id);
    }} onContextMenu={e=>{
      const id=(e.target as Element).closest<HTMLElement>('[data-session-id]')?.dataset.sessionId;
      if(id){e.preventDefault();setMenu(id);}
    }} hidden={!visible} aria-label={t('reader.sessions')}>
      <div className="sidebar-head">
        <div className="workspace-brand"><img className="long-wordmark" src="/long-word.svg" alt="Long"/><button className="mobile-only" aria-label={t('settings.closeNav')} onClick={()=>showNav(false)}>×</button></div>
        <button className="sidebar-new" disabled={!value} onClick={()=>start()}>{t('nav.new')}<kbd>Alt N</kbd></button>
        <label className="session-search"><svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg><input type="search" aria-label={t('nav.search')} placeholder={t('nav.search')} value={query} onChange={e=>setQuery(e.target.value)}/><kbd>Ctrl K</kbd></label>
      </div>
      <div className="section-label history-label">{t('nav.workspaces')}<button className="icon-button" data-add-project title={t('settings.addDir')} aria-label={t('settings.addDir')} onClick={()=>setFolders(true)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path d="M20 13v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l3 4h3M19 2v8m-4-4h8"/></svg></button></div>
      <div className="sidebar-history">
      {status}{error && <p role="alert">{error}</p>}
      {value?.unreadable?.length ? <p role="alert">{t('reader.unreadable')}</p> : null}
      {value&&projects.filter(w=>(!archive&&!query.trim())||groups.has(w.id)).map(w => <section className="workspace-group" key={w.id}>
        <details className="project-sessions" open={!!query.trim() || !folded.has(w.id)}>
        <summary title={w.path} data-workspace-toggle aria-expanded={!!query.trim() || !folded.has(w.id)} onClick={event=>{
          event.preventDefault();
          if(query.trim())return;
          setFolded(previous=>{
            const next=new Set(previous);
            if(next.has(w.id))next.delete(w.id);else next.add(w.id);
            return next;
          });
        }}><span className="workspace-group-name">{w.projectName??w.name} {w.unavailable && t('reader.unavailable')}</span></summary>
        <div className="session-list">
        {!folded.has(w.id)&&!groups.has(w.id)&&<div className="project-empty">{t('nav.noChats')}</div>}
        {(query.trim() || !folded.has(w.id)) && groups.get(w.id)?.map(s => renaming?.id===s.id ? <div key={s.id} className={`session${selected===s.id?' active':''}`}>
          <input className="session-rename" aria-label={t('settings.rename')} autoFocus defaultValue={renaming.title} onFocus={e=>e.currentTarget.select()} onBlur={()=>setRenaming(undefined)} onKeyDown={e=>{
            if(e.nativeEvent.isComposing||e.keyCode===229)return;
            if(e.key==='Escape'){e.preventDefault();setRenaming(undefined);}
            if(e.key==='Enter'){
              e.preventDefault();const title=e.currentTarget.value.trim();
              if(title&&title!==s.title&&!s.running&&s.title===renaming.title)change(s.id,{title});
              setRenaming(undefined);
            }
          }}/></div> : <Row key={s.id} id={s.id} title={generating.has(s.id)?t('chat.busy'):s.title} current={selected===s.id} running={!!s.running} archived={!!s.archivedAt} select={choose}/>)}
        </div></details>
        <details className="project-menu row-menu" onToggle={e=>{
          const panel=e.currentTarget.querySelector<HTMLElement>('.row-menu-panel');
          if(panel&&e.currentTarget.open){panel.style.top='';if(panel.getBoundingClientRect().bottom>innerHeight-80)panel.style.top=`-${panel.offsetHeight}px`;}
        }}>
          <summary className="icon-button" aria-label={t('settings.projectMenu',{name:w.name})}>•••</summary>
          <div className="row-menu-panel" onClick={e=>{if((e.target as Element).closest('button'))e.currentTarget.closest('details')!.open=false;}}>
          <button className="button" data-reader-new disabled={w.unavailable} onClick={()=>start(w.id)}>{t('nav.new')}</button>
          {w.checkoutRoot && <button className="button" data-trees={w.id} onClick={()=>setTrees(w)}>{t('settings.treeMenu')}</button>}
          <button className="button" data-remove-project disabled={(!w.unavailable&&!value.workspaces.some(other=>other.id!==w.id&&!other.unavailable))||value.sessions.some(s=>(s.executionWorkspaceId??s.workspaceId)===w.id&&s.running)} title={t('settings.sidebarOnly')} onClick={()=>{
            if (confirm(t('feedback.removeWorkspace',{name:w.name}))) void execute(async()=>{
              await mutate(`/api/workspaces/${encodeURIComponent(w.id)}`,'DELETE');
              if (w.id===(session?.executionWorkspaceId ?? session?.workspaceId)) select(undefined);
            });
          }}>{t('settings.remove')}</button>
          </div>
        </details>
      </section>)}
      {value&&!groups.size&&<p className="session-empty">{t(query.trim()?'nav.noMatches':archive?'nav.noArchived':'nav.firstChat')}</p>}
      <button id="archived-sessions" aria-pressed={archive} onClick={()=>setArchive(!archive)}><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M4 9v11h16V9M3 4h18v5H3zM9 13h6"/></svg>{t(archive?'nav.back':'nav.archived')} · {value?.sessions.filter(s=>s.archivedAt).length??0}<span className="archive-chevron">›</span></button>
      </div>
      <div className="sidebar-foot">
        <select id="ui-locale" className="model-select" aria-label={t('language.label')} value={locale} onChange={e=>setLocale(e.target.value==='en'?'en':'zh-CN')}><option value="zh-CN">{t('language.chinese')}</option><option value="en">{t('language.english')}</option></select>
        <button className="button ghost" id="model-settings-open"><svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="var(--bg)"/><circle cx="15" cy="17" r="3" fill="var(--bg)"/></svg>{t('nav.settings')}</button>
        <span id="runtime-safety" className="runtime-safety" title={t(`runtime.${safety}Hint`)}>{t(`runtime.${safety}`)}</span>
      </div>
      <div id="sidebar-resize" className="sidebar-resize" role="separator" tabIndex={0} aria-orientation="vertical" aria-valuemin={220} aria-label={t('settings.resize')} title={t('settings.resizeHelp')}/>
    </nav>
    {folders && value && <Folders initial={value.workspaces.find(w=>w.id===workspaceId)?.path??''} workspaces={value.workspaces} close={()=>setFolders(false)} added={reload}/>}
    {visible && <button className="reader-scrim" aria-label={t('reader.close')} onClick={()=>showNav(false)}/>}
    <main className="main">{selected ? <Detail key={selected} id={selected} change={change} info={info} openSession={choose}/> : target ?
      <Home key={target.id} target={target} info={info} workspaces={value!.workspaces} pick={id=>{
        navigation.current++;
        setLastWorkspace(id);
        try{sessionStorage.setItem('long-v2-workspace',id);}catch{/* Optional. */}
      }} add={()=>setFolders(true)} trees={()=>setTrees(target)} create={(model,thinking)=>create(target.id,{model,thinking})}/> :
      <section className="empty reader-home"><button className="button" disabled={!value} onClick={()=>start()}>{t('settings.addProject')}</button></section>}
      {!visible && error && <p role="alert">{error}</p>}
    </main>
    {trees && <Trees workspace={trees} current={value?.workspaces.find(w=>w.id===(session?.executionWorkspaceId??session?.workspaceId))?.checkoutRoot} close={()=>setTrees(undefined)} select={id=>{
      if(id)create(id);
      else {reload();if(selected)channelFor(selected).refresh();}
    }}/>}
  </div>;
}
