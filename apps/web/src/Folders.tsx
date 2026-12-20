import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Folder, FolderOpen, X } from 'lucide-react';
import { Button } from './components/ui/button';
import { t } from '@long/shared/i18n';
import {api,mutate,type Workspace} from './api';

type Place={path:string;name:string};
type Listing={path:string;parent:string;home:string;roots:string[];directories:Place[]};
export function Folders({initial,workspaces,close,added}:{initial:string;workspaces:Workspace[];close:()=>void;added:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [request,browse]=useState({path:initial});
  const [address,edit]=useState(initial);
  const [listing,setListing]=useState<Listing>();
  const [error,setError]=useState('');
  const [saving,save]=useState(false);
  useEffect(()=>{dialog.current!.showModal();},[]);
  useEffect(()=>{
    const controller=new AbortController();
    setListing(undefined);setError('');edit(request.path);
    void api<Listing>(`/api/directories?path=${encodeURIComponent(request.path)}`,{signal:controller.signal}).then(data=>{
      if(!controller.signal.aborted){setListing(data);edit(data.path);}
    },e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[request]);
  async function add(){
    if(!listing || saving || address!==listing.path)return;
    save(true);
    try {await mutate('/api/workspaces','POST',{path:listing.path});added();close();}
    catch(e){setError((e as Error).message);save(false);}
  }
  const places=listing?[{name:t('settings.home'),path:listing.home},...listing.roots.map(path=>({name:path,path})),...workspaces]:workspaces;
  return createPortal(<dialog ref={dialog} id="folder-dialog" className="m-auto w-[min(800px,calc(100vw-32px))] max-h-[90dvh] overflow-auto rounded-xl border border-border bg-card p-0 text-foreground shadow-[0_12px_40px_rgb(0_0_0/12%)] backdrop:bg-black/35" aria-label={t('settings.addProject')} onCancel={e=>{if(saving)e.preventDefault();}} onClose={close}>
    <div className="folder-header flex items-center justify-between gap-4 border-b border-border px-5 py-3"><h2 className="m-0 flex min-w-0 items-center gap-2 text-base font-semibold"><Folder size={18} aria-hidden className="shrink-0"/><span>{t('settings.addProject')}</span></h2><Button type="button" variant="ghost" size="icon" disabled={saving} aria-label={t('settings.closeFolder')} onClick={close}><X size={17} aria-hidden/></Button></div>
    <div className="folder-body grid grid-cols-[172px_minmax(0,1fr)] max-[640px]:grid-cols-1">
      <nav className="folder-places border-r border-border bg-muted/40 px-3 py-5 max-[640px]:border-b max-[640px]:border-r-0" aria-label={t('settings.places')}><h3 className="mx-2 mb-3 text-xs font-medium text-muted-foreground">{t('settings.places')}</h3><div className="folder-shortcuts flex max-h-[370px] flex-col gap-1 overflow-y-auto">{places.map((p,i)=><Button type="button" variant="ghost" size="sm" className="max-w-full flex-none justify-start overflow-hidden px-2 text-left text-[13px] font-normal" disabled={saving} key={i} title={p.path} onClick={()=>browse({path:p.path})}><Folder size={15} aria-hidden className="shrink-0"/><span className="truncate">{p.name}</span></Button>)}</div></nav>
      <div className="folder-browser min-w-0 p-5">
        <form className="folder-address flex gap-2" onSubmit={e=>{e.preventDefault();if(!saving)browse({path:address.trim()});}}><input className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus-visible:border-ring" aria-label={t('settings.path')} disabled={saving} value={address} onChange={e=>edit(e.target.value)}/><Button type="submit" variant="outline" size="sm" disabled={saving}>{t('settings.go')}</Button></form>
        <div className="folder-location flex items-center justify-between gap-3 py-3"><Button type="button" variant="ghost" size="sm" disabled={saving || !listing || listing.path===listing.parent} onClick={()=>browse({path:listing!.parent})}>{t('settings.up')}</Button></div>
        <div className="folder-list h-[min(320px,35dvh)] overflow-y-auto rounded-[10px] border border-border p-2 text-[13px] text-muted-foreground">{listing?listing.directories.length?listing.directories.map(p=><Button type="button" variant="ghost" size="sm" disabled={saving} className="w-full justify-start rounded-md px-2 py-2 text-[13px] text-foreground" key={p.path} onClick={()=>browse({path:p.path})}><FolderOpen size={16} aria-hidden className="shrink-0"/><span className="truncate">{p.name}</span></Button>):t('settings.emptyFolder'):!error && t('settings.readingFolder')}</div>
        <p role="alert" className="folder-error mt-3 text-[13px] text-destructive [overflow-wrap:anywhere] empty:hidden">{error}</p>
      </div>
    </div>
    <div className="folder-footer flex items-center justify-between gap-4 border-t border-border bg-card px-5 py-3"><div className="folder-selection grid min-w-0 gap-0.5"><span className="text-xs text-muted-foreground">{t('settings.selected')}</span><strong id="folder-current" className="font-mono text-xs [overflow-wrap:anywhere]">{listing?.path}</strong></div><Button type="button" disabled={saving || !listing || address!==listing.path} onClick={()=>void add()}>{t('settings.addThis')}</Button></div>
  </dialog>,document.body);
}
