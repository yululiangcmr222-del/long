import { PanelLeft } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getLocale, onLocaleChange, t } from '@long/shared/i18n';
import { api, mutate, latestOnly, loadSession, pollSession, loadSidebar, type Session, type Snapshot, type Workspace, type Info } from './api';
import { channelFor, useChannel, notifySession, onSessionUpdate } from './runs';
import { Home } from './Home';
import { History } from './History.tsx';
import { SettingsDialog } from './SettingsDialog';
import { openSettings } from './settingsBus';
import { Folders } from './Folders';
import { Trees } from './Trees';
import { Sidebar, SessionMenu, type Change, type SidebarData } from './Sidebar';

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
  const status = error ? <div role="alert">{error} <button className="ml-2 inline-flex h-7 items-center rounded-md border border-border px-2 text-xs" onClick={() => setAttempt(n => n+1)}>{t('reader.retry')}</button></div>
    : !value ? <p role="status">{t('reader.loading')}</p> : null;
  return { value, status, request, reload:useCallback(()=>setAttempt(n=>n+1),[]) };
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
  // A failed background revalidation must not unmount the reader (and with it
  // the composer and any open menu); keep the last snapshot and surface the error.
  if (!value) return status;
  return <>
    {status && <div className="px-4 py-2 text-[13px] text-destructive">{status}</div>}
    <History snapshot={value} channel={channel} change={change} info={info} openSession={openSession}/>
  </>;
}

declare global {
  interface Window {longSelection?:{get:()=>string|null;set:(value:string)=>void}}
}

export function App() {
  const locale = useSyncExternalStore(onLocaleChange, getLocale);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const {value, status,reload} = useRead<SidebarData>(loadSidebar);
  useEffect(()=>onSessionUpdate(reload),[reload]);
  const [selected,select] = useState<string>();
  const restored=useRef(false);
  const [folded,setFolded]=useState(()=>{
    try {
      const ids:unknown=JSON.parse(sessionStorage.getItem('long-folded') ?? '[]');
      if(Array.isArray(ids))return new Set<string>(ids.filter(id=>typeof id==='string'));
    } catch { /* Use in-memory preferences when storage is unavailable. */ }
    return new Set<string>();
  });
  const [lastWorkspace,setLastWorkspace]=useState(()=>{
    try { return sessionStorage.getItem('long-workspace'); } catch { return null; }
  });
  useEffect(()=>{
    if(!value)return;
    const ids=value.workspaces.filter(w=>folded.has(w.id)).map(w=>w.id);
    try { sessionStorage.setItem('long-folded',JSON.stringify(ids)); } catch { /* Optional. */ }
  },[folded,value?.workspaces]);
  useEffect(()=>{
    if(!value || restored.current)return;
    restored.current=true;
    try {
      const saved=sessionStorage.getItem('long-session') ?? window.longSelection?.get() ?? localStorage.getItem('long-session');
      if(saved && value.sessions.some(s=>s.id===saved))select(saved);
    } catch { /* Storage may be disabled. */ }
  },[value]);
  useEffect(()=>{
    if(!restored.current)return;
    try {
      const key='long-session';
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
    try { sessionStorage.setItem('long-workspace',sessionWorkspace); } catch { /* Optional. */ }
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
    settingsBridge.current = () => { refresh(); settings?.postMessage('changed'); };
    const timer = setInterval(()=>{if (!document.hidden && !lock.current) reload();},8000);
    return ()=>{clearInterval(timer);settings?.close();request.cancel();settingsBridge.current=null;};
  },[reload]);
  const settingsBridge = useRef<(() => void) | null>(null);
  const onSettingsSaved = useCallback(() => settingsBridge.current?.(), []);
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
  const sidebar=useRef<HTMLElement>(null);
  const start=(workspace?:string)=>{
    navigation.current++;
    if(workspace){setLastWorkspace(workspace);try{sessionStorage.setItem('long-workspace',workspace);}catch{/* Optional. */}}
    if(!target){setFolders(true);return;}
    setArchive(false);setQuery('');select(undefined);
    if(matchMedia('(max-width:900px)').matches)showNav(false);
    requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.reader-footer textarea')?.focus());
  };
  function toggleFold(id:string){
    setFolded(previous=>{
      const next=new Set(previous);
      if(next.has(id))next.delete(id);else next.add(id);
      return next;
    });
  }
  function commitRename(item:Session,title:string){
    if(title&&title!==item.title&&!item.running)change(item.id,{title});
    setRenaming(undefined);
  }
  function openSkills(){
    openSettings('skills');
  }
  function removeWorkspace(w:Workspace){
    if(!confirm(t('feedback.removeWorkspace',{name:w.name})))return;
    void execute(async()=>{
      await mutate(`/api/workspaces/${encodeURIComponent(w.id)}`,'DELETE');
      if (w.id===(session?.executionWorkspaceId ?? session?.workspaceId)) select(undefined);
    });
  }
  return <div className="reader relative flex h-dvh bg-card text-foreground" data-sidebar={visible}>
    <header className="absolute right-0 top-0 z-[6] flex items-center">
      <button className="mr-2 mt-2 grid size-8 place-items-center rounded-lg border-0 bg-transparent p-0 text-muted-foreground hover:bg-muted hover:text-foreground" data-toggle-nav aria-expanded={visible} aria-label={t('reader.sidebar')} onClick={()=>showNav(!visible)}><PanelLeft className="size-[18px]" aria-hidden="true"/></button>

    </header>
    {menuItem && <SessionMenu item={menuItem} rename={()=>setRenaming(menuItem)} generating={generating.has(menuItem.id)} generate={()=>void generate(menuItem.id)} close={()=>setMenu(undefined)} change={change}/>}
    <Sidebar
      visible={visible}
      sidebarRef={sidebar}
      value={value}
      status={status}
      error={error}
      projects={projects}
      groups={groups}
      folded={folded}
      toggleFold={toggleFold}
      archive={archive}
      toggleArchive={()=>setArchive(!archive)}
      query={query}
      setQuery={setQuery}
      selected={selected}
      renaming={renaming}
      cancelRename={()=>setRenaming(undefined)}
      commitRename={commitRename}
      generating={generating}
      choose={choose}
      start={start}
      closeNav={()=>showNav(false)}
      addProject={()=>setFolders(true)}
      openTrees={w=>setTrees(w)}
      removeWorkspace={removeWorkspace}
      openSkills={openSkills}
      setMenu={setMenu}
    />
    {folders && value && <Folders initial={value.workspaces.find(w=>w.id===workspaceId)?.path??''} workspaces={value.workspaces} close={()=>setFolders(false)} added={reload}/>}
    {visible && <button className="reader-scrim fixed inset-0 z-[9] border-0 bg-black/25 min-[901px]:hidden" aria-label={t('reader.close')} onClick={()=>showNav(false)}/>}
    <main className="main relative flex min-h-0 min-w-0 flex-1 flex-col bg-card">{selected ? <Detail key={selected} id={selected} change={change} info={info} openSession={choose}/> : target ?
      <Home key={target.id} target={target} info={info} workspaces={value!.workspaces} pick={id=>{
        navigation.current++;
        setLastWorkspace(id);
        try{sessionStorage.setItem('long-workspace',id);}catch{/* Optional. */}
      }} add={()=>setFolders(true)} trees={()=>setTrees(target)} create={(model,thinking)=>create(target.id,{model,thinking})}/> :
      <section className="empty reader-home mx-auto flex w-full max-w-[var(--max-width)] flex-col items-center justify-center gap-1.5 text-center text-muted-foreground"><button className="inline-flex h-8 items-center rounded-lg border border-border bg-background px-3 text-sm font-medium hover:bg-accent disabled:opacity-50" disabled={!value} onClick={()=>start()}>{t('settings.addProject')}</button></section>}
      {!visible && error && <p role="alert">{error}</p>}
    </main>
    {trees && <Trees workspace={trees} current={value?.workspaces.find(w=>w.id===(session?.executionWorkspaceId??session?.workspaceId))?.checkoutRoot} close={()=>setTrees(undefined)} select={id=>{
      if(id)create(id);
      else {reload();if(selected)channelFor(selected).refresh();}
    }}/>}
    <SettingsDialog workspaceId={()=>settingsWorkspace.current} isBusy={()=>!!current.current && channelFor(current.current.id).busy()} onSaved={onSettingsSaved}/>
  </div>;
}
