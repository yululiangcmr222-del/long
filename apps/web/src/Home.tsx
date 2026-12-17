import {useEffect,useRef,useState} from 'react';
import {t} from '../../../examples/web/i18n.js';
import {Composer} from './Live';
import {ModelPicker} from './History.tsx';
import {channelFor} from './runs';
import type {Info,Workspace,Snapshot} from './api';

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
    <div className="reader-info topbar"><div className="brand-text"><div className="breadcrumb">{target.name}</div><h1>{t('nav.new')}</h1></div></div>
    <div className="messages"><section className="empty reader-home"><img className="welcome-mark" src="/long-pal.svg" alt=""/><div className="welcome-copy"><h2>Long</h2><p>{t('chat.welcome')}</p></div></section></div>
    <Composer channel={channel} snapshot={snapshot} latest={()=>{}} submitHome={()=>create(model,thinking)} before={<>
      {target.checkoutRoot&&<button id="checkout-selector" className="button" onClick={trees}>{target.branch||t('settings.worktrees')} ▾</button>}
      <details ref={menu} id="home-workspace-menu" className="home-workspace row-menu" onToggle={e=>{if(e.currentTarget.open)search.current?.focus();else setFilter('');}} onKeyDown={e=>{if(e.key==='Escape'){e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus();}}}>
        <summary aria-label={t('settings.pickFolder')}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 7h7l2 2h9v11H3ZM3 7V4h7l2 3"/></svg><span id="home-workspace-name">{target.name}</span>⌄</summary>
        <div className="home-workspace-panel"><input ref={search} id="home-workspace-search" type="search" placeholder={t('nav.filter')} aria-label={t('settings.filterFolder')} value={filter} onChange={e=>setFilter(e.target.value)}/>
          <div className="home-workspace-list">{workspaces.filter(w=>`${w.name} ${w.path}`.toLowerCase().includes(filter.trim().toLowerCase())).map(w=><button key={w.id} title={w.path} disabled={w.unavailable} aria-pressed={target.id===w.id} onClick={()=>{menu.current!.open=false;pick(w.id);}}>{w.name} {w.branch}</button>)}<button onClick={()=>{menu.current!.open=false;add();}}>＋ {t('settings.addProject')}</button></div>
        </div>
      </details></>} options={<>{info&&<ModelPicker info={info} model={model} choose={setModel}/>}
        <select className="model-select" aria-label={t('settings.effort')} value={thinking} onChange={e=>setThinking(e.target.value)}>{['Default','Low','Medium','High'].map(v=><option key={v} value={v.toLowerCase()}>{v}</option>)}</select></>}/>
  </>;
}
