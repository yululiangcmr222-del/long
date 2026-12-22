import {useEffect,useRef,useState} from 'react';
import {t} from '@long/shared/i18n';
import {Composer} from './Composer';
import {WelcomeHero, HomeSuggestions} from './Welcome';
import {LongModelSelector} from './components/LongModelSelector';
import {channelFor} from './runs';
import type {Info,Workspace,Snapshot} from './api';
import { ChevronDown, Folder } from 'lucide-react';

export function Home({target,workspaces,info,pick,create,add,trees}:{target:Workspace;workspaces:Workspace[];info?:Info;pick:(id:string)=>void;create:(model:string|undefined,thinking:string)=>void;add:()=>void;trees:()=>void}) {
  const [filter,setFilter]=useState('');
  const [model,setModel]=useState<string>();
  const [thinking,setThinking]=useState('default');
  const menu=useRef<HTMLDetailsElement>(null);
  const search=useRef<HTMLInputElement>(null);
  const channel=channelFor(`home:${target.id}`);
  const snapshot:Snapshot={session:{id:'',title:'',workspaceId:target.id},workspace:target,messages:[],page:0,pages:1,offset:0,historyRevision:''};
  useEffect(()=>{
    const close=(event:PointerEvent)=>{if(menu.current&&!menu.current.contains(event.target as Node))menu.current.open=false;};
    document.addEventListener('pointerdown',close);
    return ()=>document.removeEventListener('pointerdown',close);
  },[]);
  return <>
    <div className="reader-info topbar relative z-[5] flex min-h-12 items-center gap-2 overflow-visible border-b border-border bg-background pl-12 pr-4"><div className="brand-text mr-auto flex min-w-0 flex-1 items-center"><h1 className="m-0 min-w-0 truncate text-sm font-medium leading-tight">{t('nav.new')}</h1></div></div>
    <div className="messages flex flex-none flex-col items-center justify-center overflow-visible pb-2 pt-6"><WelcomeHero/></div>
    <Composer channel={channel} snapshot={snapshot} latest={()=>{}} submitHome={()=>create(model,thinking)} before={<>
      {target.checkoutRoot&&<button
        id="checkout-selector"
        className="inline-flex h-8 items-center gap-1 rounded-lg border-0 bg-transparent px-2 text-[13px] whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground max-[480px]:hidden"
        onClick={trees}
      >{target.branch||t('settings.worktrees')}<ChevronDown className="size-3 opacity-75" aria-hidden="true"/></button>}
      <details
        ref={menu}
        id="home-workspace-menu"
        className="home-workspace row-menu relative block w-auto max-w-full text-[13px] text-muted-foreground max-[480px]:hidden"
        onToggle={e=>{if(e.currentTarget.open)search.current?.focus();else setFilter('');}}
        onKeyDown={e=>{if(e.key==='Escape'){e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus();}}}
      >
        <summary
          className="flex h-8 w-auto max-w-[320px] cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground max-[560px]:max-w-[120px] [&>svg]:shrink-0"
          aria-label={t('settings.pickFolder')}
        ><Folder className="size-4 shrink-0" aria-hidden="true"/><span id="home-workspace-name" className="truncate">{target.name}</span><ChevronDown className="size-3 shrink-0 opacity-75" aria-hidden="true"/></summary>
        <div className="home-workspace-panel absolute bottom-[calc(100%+8px)] left-0 z-10 w-[min(320px,calc(100vw-48px))] max-h-[40vh] overflow-auto rounded-xl border border-border bg-popover p-2 shadow-lg">
          <input
            ref={search}
            id="home-workspace-search"
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-inherit text-foreground"
            type="search"
            placeholder={t('nav.filter')}
            aria-label={t('settings.filterFolder')}
            value={filter}
            onChange={e=>setFilter(e.target.value)}
          />
          <div className="home-workspace-list mt-2 max-h-[min(300px,30dvh)] overflow-y-auto text-[13px]">
            {workspaces.filter(w=>`${w.name} ${w.path}`.toLowerCase().includes(filter.trim().toLowerCase())).map(w=>
              <button
                key={w.id}
                className="block w-full border-b border-border bg-transparent px-2 py-1.5 text-left text-foreground last:border-b-0 hover:bg-muted aria-pressed:text-primary [overflow-wrap:anywhere]"
                title={w.path}
                disabled={w.unavailable}
                aria-pressed={target.id===w.id}
                onClick={()=>{menu.current!.open=false;pick(w.id);}}
              >{w.name} {w.branch}</button>)}
            <button
              className="block w-full border-0 bg-transparent px-2 py-1.5 text-left text-foreground hover:bg-muted"
              onClick={()=>{menu.current!.open=false;add();}}
            >＋ {t('settings.addProject')}</button>
          </div>
        </div>
      </details></>} options={<LongModelSelector info={info} model={model} thinking={thinking} choose={setModel} setThinking={setThinking}/>}/>
    <HomeSuggestions after onPick={prompt=>{channel.edit(prompt);requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.reader-footer textarea')?.focus());}}/>
  </>;
}
