import { memo, useEffect, useRef, useSyncExternalStore } from 'react';
import { openSettings } from './settingsBus';
import { useSidebarResize } from './shell/useSidebarResize';
import { getLocale, onLocaleChange, t } from '@long/shared/i18n';
import { Archive, Blocks, ChevronDown, ChevronRight, ChevronsUpDown, Folder, MoreHorizontal, Plus, Search, Settings, SquarePen } from 'lucide-react';
import { channelFor } from './runs';
import { Mark } from './Logo';
import type { Session, Workspace } from './api';
import { Button } from './components/ui/button';
import { cn } from './lib/utils';

export type Change = (id:string,patch:(Partial<Session>&{archived?:boolean})|null)=>void;
export type SidebarData = { workspaces: Workspace[]; sessions: Session[]; unreadable?: string[] };

const MoreIcon = () => <MoreHorizontal className="size-4" aria-hidden="true"/>;

export function SessionMenu({item,change,close,generate,generating,rename}:{rename:()=>void;item:Session;change:Change;close:()=>void;generate:()=>void;generating:boolean}) {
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
  return <dialog ref={ref} className="reader-menu m-0 max-w-[min(360px,90vw)] rounded-xl border border-border bg-popover p-1 text-inherit shadow-xl backdrop:bg-transparent [&[open]]:grid [&[open]]:min-w-[136px] [overflow-wrap:anywhere] empty:hidden" onClick={e=>{if(e.target===e.currentTarget)close();}} aria-label={t('reader.actions')} onClose={close}>
    <Button variant="ghost" size="sm" className="justify-start text-left" data-generate-title disabled={generating} onClick={()=>{generate();close();}}>{t(generating?'chat.busy':'settings.generate')}</Button>
    <Button variant="ghost" size="sm" className="justify-start text-left" data-reader-rename disabled={disabled} onClick={()=>{
      close();rename();
    }}>{t('settings.rename')}</Button>
    <Button variant="ghost" size="sm" className="justify-start text-left" data-menu-restore data-reader-archive disabled={disabled} onClick={()=>{change(item.id,{archived:!item.archivedAt});close();}}>{t(item.archivedAt?'settings.restore':'settings.archive')}</Button>
    <Button variant="destructive" size="sm" className="justify-start text-left" data-reader-delete disabled={disabled} onClick={()=>{if(confirm(t('feedback.deleteChat')))change(item.id,null);close();}}>{t('settings.delete')}</Button>
  </dialog>;
}

function relativeTime(updatedAt?:string, locale?:string) {
  if(!updatedAt) return '';
  const at = Date.parse(updatedAt);
  if(!Number.isFinite(at)) return '';
  const diff = at - Date.now();
  const minutes = Math.round(diff / 60000);
  const rtf = new Intl.RelativeTimeFormat(locale ?? getLocale(), { numeric: 'auto' });
  if (Math.abs(minutes) < 60) return rtf.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return rtf.format(hours, 'hour');
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 7) return rtf.format(days, 'day');
  return new Date(at).toLocaleDateString(locale ?? getLocale(), { month: 'numeric', day: 'numeric' });
}

const Row = memo(function Row({id,title,archived,running,current,updatedAt,select}:{id:string;title:string;archived:boolean;running:boolean;current:boolean;updatedAt?:string;select:(id:string)=>void}) {
  const locale = useSyncExternalStore(onLocaleChange,getLocale);
  const time = relativeTime(updatedAt, locale);
  return <div className={cn('session group relative flex items-center rounded-md hover:bg-muted', current && 'active bg-muted')}>
    <button className="session-main flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border-0 bg-transparent px-2 text-left text-[13px] text-inherit" data-session-id={id} title={title} onClick={()=>select(id)} aria-current={current} data-archived={archived}>
      {running && <span className="running-indicator inline-flex size-4 shrink-0 items-center justify-center before:size-2.5 before:animate-spin before:rounded-full before:border-[1.5px] before:border-primary/25 before:border-t-primary/65" aria-label={t('reader.active')}/>}<span className={cn('session-title min-w-0 flex-1 truncate text-[13px]', current && 'font-medium')}>{title}</span>
    </button>
    {time && <span className="session-time shrink-0 pr-2 text-[11px] text-muted-foreground group-hover:hidden group-focus-within:hidden">{time}</span>}
    <button data-row-actions={id} className="icon-button absolute right-1 top-1 grid size-6 place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:bg-muted hover:text-foreground" aria-label={t('settings.session',{name:title})} aria-haspopup="dialog"><MoreIcon/></button>
  </div>;
});

export interface SidebarProps {
  visible: boolean;
  sidebarRef: React.RefObject<HTMLElement | null>;
  value?: SidebarData;
  status: React.ReactNode;
  error: string;
  projects: Workspace[];
  groups: Map<string, Session[]>;
  folded: Set<string>;
  toggleFold: (id:string)=>void;
  archive: boolean;
  toggleArchive: () => void;
  query: string;
  setQuery: (value:string)=>void;
  selected?: string;
  renaming?: Session;
  cancelRename: () => void;
  commitRename: (session:Session,title:string)=>void;
  generating: Set<string>;
  choose: (id:string)=>void;
  start: (workspace?:string)=>void;
  closeNav: () => void;
  addProject: () => void;
  openTrees: (workspace:Workspace)=>void;
  removeWorkspace: (workspace:Workspace)=>void;
  openSkills: () => void;
  setMenu: (id:string|undefined)=>void;
}

export function Sidebar({visible,sidebarRef,value,status,error,projects,groups,folded,toggleFold,archive,toggleArchive,query,setQuery,selected,renaming,cancelRename,commitRename,generating,choose,start,closeNav,addProject,openTrees,removeWorkspace,openSkills,setMenu}: SidebarProps) {
  const { width: sidebarWidthValue, handleProps } = useSidebarResize(sidebarRef);
  return <nav
    ref={sidebarRef}
    style={{ '--sidebar-width': `${sidebarWidthValue}px` } as React.CSSProperties}
    className="relative flex min-h-0 flex-none flex-col overflow-hidden border-r border-border bg-sidebar max-[900px]:absolute max-[900px]:inset-y-0 max-[900px]:left-0 max-[900px]:z-10 max-[900px]:w-[min(84vw,330px)] max-[900px]:border-b max-[900px]:border-border min-[901px]:w-[var(--sidebar-width,256px)]"
    hidden={!visible}
    aria-label={t('reader.sessions')}
    onClick={e=>{
      const id=(e.target as Element).closest<HTMLElement>('[data-row-actions]')?.dataset.rowActions;
      if(id)setMenu(id);
    }}
    onContextMenu={e=>{
      const id=(e.target as Element).closest<HTMLElement>('[data-session-id]')?.dataset.sessionId;
      if(id){e.preventDefault();setMenu(id);}
    }}
  >
    <div className="sidebar-head flex flex-col gap-0.5 px-2 pb-2 pt-3">
      <div className="workspace-brand mb-1 flex min-h-9 items-center gap-2 px-2">
        <Mark className="brand-mark block size-5 flex-none text-foreground"/>
        <span className="brand-name text-sm font-semibold leading-none tracking-[-0.01em]">Long</span>
        <ChevronsUpDown className="brand-switch ml-auto size-4 text-muted-foreground" aria-hidden="true"/>
        <button className="mobile-only ml-0 inline-grid size-7 place-items-center rounded-md border-0 bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground min-[901px]:hidden" aria-label={t('settings.closeNav')} onClick={closeNav}>×</button>
      </div>
      <button className="sidebar-new flex min-h-9 w-full items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left text-sm text-foreground hover:bg-muted disabled:opacity-50" disabled={!value} onClick={()=>start()}><SquarePen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true"/><span className="flex-1 text-left">{t('nav.new')}</span><kbd className="ml-auto text-xs opacity-50">Alt N</kbd></button>
      <button className="sidebar-nav flex min-h-9 w-full items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left text-sm text-foreground hover:bg-muted" type="button" onClick={openSkills}><Blocks className="size-4 shrink-0 text-muted-foreground" aria-hidden="true"/><span className="flex-1 text-left">{t('nav.skills')}</span></button>
      <label className="session-search flex min-h-9 items-center gap-2 rounded-md bg-muted/60 px-2 text-muted-foreground focus-within:bg-background focus-within:ring-1 focus-within:ring-border"><Search className="size-4 shrink-0" aria-hidden="true"/><input className="min-w-0 flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground" type="search" aria-label={t('nav.search')} placeholder={t('nav.search')} value={query} onChange={e=>setQuery(e.target.value)}/></label>
    </div>
    <div className="section-label history-label flex items-center justify-between px-4 pb-1 pt-4 text-[11px] font-medium tracking-[0.04em] text-muted-foreground">
      {t('nav.workspaces')}
      <button className="icon-button grid size-6 place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground hover:bg-muted hover:text-foreground" data-add-project title={t('settings.addDir')} aria-label={t('settings.addDir')} onClick={addProject}><Plus className="size-3.5" aria-hidden="true"/></button>
    </div>
    <div className="sidebar-history min-h-0 flex-1 overflow-y-auto px-2 pb-2">
      {status}{error && <p role="alert">{error}</p>}
      {value?.unreadable?.length ? <p role="alert">{t('reader.unreadable')}</p> : null}
      {value&&projects.filter(w=>(!archive&&!query.trim())||groups.has(w.id)).map(w => <section className="workspace-group group/ws relative mt-2 first:mt-0" key={w.id}>
        <details className="project-sessions" open={!!query.trim() || !folded.has(w.id)}>
          <summary
            className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-md px-2 pr-8 text-xs font-medium text-muted-foreground hover:bg-muted [&::-webkit-details-marker]:hidden"
            title={w.path}
            data-workspace-toggle
            aria-expanded={!!query.trim() || !folded.has(w.id)}
            onClick={event=>{
              event.preventDefault();
              if(query.trim())return;
              toggleFold(w.id);
            }}
          >
            <Folder className="size-4 shrink-0" aria-hidden="true"/>
            <span className="workspace-group-name min-w-0 truncate text-foreground">{w.projectName??w.name} {w.unavailable && t('reader.unavailable')}</span>
            <ChevronDown className="workspace-caret ml-auto size-3.5 shrink-0 text-muted-foreground transition-opacity group-hover/ws:opacity-0 group-focus-within/ws:opacity-0 [[open]_&]:opacity-0" aria-hidden="true"/>
          </summary>
          <div className="session-list flex flex-col gap-0.5 py-0.5 pl-3 pr-0">
            {!folded.has(w.id)&&!groups.has(w.id)&&<div className="project-empty px-2 py-2 text-xs text-muted-foreground">{t('nav.noChats')}</div>}
            {(query.trim() || !folded.has(w.id)) && groups.get(w.id)?.map(s => renaming?.id===s.id ? <div key={s.id} className={cn('session relative flex items-center rounded-md', selected===s.id&&'active bg-muted')}>
              <input className="session-rename min-h-8 w-full min-w-0 cursor-text rounded-md border border-border bg-background px-2 text-[13px] outline-none" aria-label={t('settings.rename')} autoFocus defaultValue={renaming.title} onFocus={e=>e.currentTarget.select()} onBlur={cancelRename} onKeyDown={e=>{
                if(e.nativeEvent.isComposing||e.keyCode===229)return;
                if(e.key==='Escape'){e.preventDefault();cancelRename();}
                if(e.key==='Enter'){
                  e.preventDefault();const title=e.currentTarget.value.trim();
                  if(title&&title!==s.title&&!s.running&&s.title===renaming.title)commitRename(s,title);
                  cancelRename();
                }
              }}/></div> : <Row key={s.id} id={s.id} title={generating.has(s.id)?t('chat.busy'):s.title} current={selected===s.id} running={!!s.running} archived={!!s.archivedAt} updatedAt={s.updatedAt} select={choose}/>)}
          </div>
        </details>
        <details className="project-menu row-menu absolute right-0 top-1">
          <summary className="icon-button grid size-7 cursor-pointer list-none place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground opacity-0 group-hover/ws:opacity-100 group-focus-within/ws:opacity-100 focus-visible:opacity-100 [[open]_&]:opacity-100 [&::-webkit-details-marker]:hidden" aria-label={t('settings.projectMenu',{name:w.name})}><MoreIcon/></summary>
          <div className="row-menu-panel absolute right-0 top-full z-30 mt-1 grid min-w-[136px] gap-0 rounded-xl border border-border bg-popover p-1 shadow-lg" onClick={e=>{if((e.target as Element).closest('button'))e.currentTarget.closest('details')!.open=false;}}>
            <Button variant="ghost" size="sm" className="justify-start text-left" data-reader-new disabled={w.unavailable} onClick={()=>start(w.id)}>{t('nav.new')}</Button>
            {w.checkoutRoot && <Button variant="ghost" size="sm" className="justify-start text-left" data-trees={w.id} onClick={()=>openTrees(w)}>{t('settings.treeMenu')}</Button>}
            <Button variant="ghost" size="sm" className="justify-start text-left" data-remove-project disabled={(!w.unavailable&&!value.workspaces.some(other=>other.id!==w.id&&!other.unavailable))||value.sessions.some(s=>(s.executionWorkspaceId??s.workspaceId)===w.id&&s.running)} title={t('settings.sidebarOnly')} onClick={()=>removeWorkspace(w)}>{t('settings.remove')}</Button>
          </div>
        </details>
      </section>)}
      {value&&!groups.size&&<p className="session-empty px-3 py-6 text-center text-[13px] text-muted-foreground">{t(query.trim()?'nav.noMatches':archive?'nav.noArchived':'nav.firstChat')}</p>}
      <button id="archived-sessions" className="mt-0.5 flex min-h-8 w-full items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground" aria-pressed={archive} onClick={toggleArchive}>
        <Archive className="size-4 shrink-0" aria-hidden="true"/>
        <span>{t(archive?'nav.back':'nav.archived')} · {value?.sessions.filter(s=>s.archivedAt).length??0}</span>
        <ChevronRight className={cn('archive-chevron ml-auto size-3 shrink-0 transition-transform', archive && 'rotate-180')} aria-hidden="true"/>
      </button>
    </div>
    <div className="sidebar-foot flex flex-col items-stretch border-t border-border p-2">
      <button className="flex min-h-9 w-full items-center justify-start gap-2 rounded-md border-0 bg-transparent px-2 text-left text-sm font-normal text-foreground hover:bg-muted" id="model-settings-open" onClick={()=>openSettings('models')}><Settings className="size-4 text-muted-foreground" aria-hidden="true"/>{t('nav.settings')}</button>
      <div className="sidebar-foot-note px-2 pt-1 text-[11px] text-muted-foreground/70">Long 0.1.0</div>
    </div>
    <div
      id="sidebar-resize"
      className="sidebar-resize absolute inset-y-0 right-0 z-[5] hidden w-2 cursor-col-resize touch-none min-[901px]:block before:absolute before:left-0.5 before:top-[calc(50%-18px)] before:h-9 before:w-[3px] before:rounded-sm before:bg-muted focus-visible:outline-none focus-visible:before:content-[''] after:absolute after:inset-y-0 after:left-[3px] after:w-px after:bg-transparent after:transition-colors hover:after:bg-muted/35"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-valuemin={220}
      aria-valuenow={sidebarWidthValue}
      aria-valuemax={Math.floor(Math.min(420, (typeof window === 'undefined' ? 1400 : window.innerWidth) * 0.4))}
      aria-label={t('settings.resize')}
      title={t('settings.resizeHelp')}
      {...handleProps}
    />
  </nav>;
}
