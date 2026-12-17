import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {t} from '../../../examples/web/i18n.js';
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
  return createPortal(<dialog ref={dialog} id="folder-dialog" className="folder-dialog" aria-label={t('settings.addProject')} onCancel={e=>{if(saving)e.preventDefault();}} onClose={close}>
    <div className="folder-header"><h2>{t('settings.addProject')}</h2><button className="button" disabled={saving} aria-label={t('settings.closeFolder')} onClick={close}>×</button></div>
    <div className="folder-body">
      <nav className="folder-places"><h3>{t('settings.places')}</h3><div className="folder-shortcuts">{places.map((p,i)=><button className="button ghost" disabled={saving} key={i} title={p.path} onClick={()=>browse({path:p.path})}>{p.name}</button>)}</div></nav>
      <div className="folder-browser">
        <form className="folder-address" onSubmit={e=>{e.preventDefault();if(!saving)browse({path:address.trim()});}}><input aria-label={t('settings.path')} disabled={saving} value={address} onChange={e=>edit(e.target.value)}/><button className="button" disabled={saving}>{t('settings.go')}</button></form>
        <div className="folder-location"><button className="button ghost" disabled={saving || !listing || listing.path===listing.parent} onClick={()=>browse({path:listing!.parent})}>{t('settings.up')}</button></div>
        <div className="folder-list">{listing?listing.directories.length?listing.directories.map(p=><button disabled={saving} className="folder-entry" key={p.path} onClick={()=>browse({path:p.path})}>▱ {p.name}</button>):t('settings.emptyFolder'):!error && t('settings.readingFolder')}</div>
        <p role="alert" className="folder-error">{error}</p>
      </div>
    </div>
    <div className="folder-footer"><div className="folder-selection"><span>{t('settings.selected')}</span><strong id="folder-current">{listing?.path}</strong></div><button disabled={saving || !listing || address!==listing.path} className="button primary" onClick={()=>void add()}>{t('settings.addThis')}</button></div>
  </dialog>,document.body);
}
