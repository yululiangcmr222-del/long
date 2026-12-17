import { useEffect, useRef, useState } from 'react';
import { t } from '../../../examples/web/i18n.js';
import { api, LocalTreeChanges, type Workspace } from './api';

interface Tree { path:string; checkoutId?:string; branch?:string; main:boolean; locked:boolean }
interface Listing {trees:Tree[]; token:string}
export function Trees({workspace,current,close,select}:{workspace:Workspace;current?:string;close:()=>void;select:(id?:string)=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [listing,setListing] = useState<Listing>();
  const [error,setError] = useState('');
  const [pending,setPending] = useState(false);
  const [query,setQuery] = useState('');
  const path = `/api/worktrees?workspaceId=${encodeURIComponent(workspace.id)}`;
  useEffect(() => {
    dialog.current!.showModal();
    const request=new AbortController();
    void api<Listing>(path,{signal:request.signal}).then(setListing,e=>{if(!request.signal.aborted)setError(e.message);});
    return ()=>request.abort();
  },[path]);
  async function perform(action:string, tree?:Tree, branch?:string) {
    if (pending || !listing) return;
    if (action==='remove' && !confirm(t('feedback.removeTree',{path:tree?.path}))) return;
    setPending(true);
    setError('');
    const post=(force=false)=>api<{workspace?:Workspace}>(path,{method:'POST',headers:{'x-long-settings-token':listing.token},
      body:JSON.stringify({action,branch,path:tree?.path,checkoutId:tree?.checkoutId,...(force?{force:true}:{})})});
    try {
      const result = await post().catch(error=>{
        if(!(error instanceof LocalTreeChanges) || action!=='remove' || !tree || !dialog.current?.open ||
          !confirm(t('feedback.forceTree',{path:tree.path})))throw error;
        return post(true);
      });
      if(!dialog.current?.open)return;
      select(result.workspace?.id);
      close();
    } catch (e) {setError((e as Error).message); setPending(false);}
  }
  return <dialog ref={dialog} className="folder-dialog" onCancel={e=>{if(pending)e.preventDefault();else close();}}>
    <div className="settings-header"><strong>{t('settings.worktrees')} · {workspace.name}</strong>
      <button className="button" disabled={pending} onClick={close}>{t('settings.close')}</button></div>
    <fieldset disabled={pending || !listing}>
      <input type="search" aria-label={t('nav.filter')} value={query} onChange={e=>setQuery(e.target.value)}/>
      {listing?.trees.filter(tree=>`${tree.branch} ${tree.path}`.toLowerCase().includes(query.toLowerCase())).map(tree=>
        <div key={tree.path} data-branch={tree.branch} className="worktree-row">
          <div className="worktree-info"><strong>{tree.branch ?? t('feedback.detached')}</strong>
            <span className="worktree-status" data-current={current===tree.path} data-locked={tree.locked}>
              {[current===tree.path && t('feedback.current'),tree.main && t('feedback.main'),tree.locked && t('feedback.locked'),!tree.checkoutId && t('feedback.unknownTree')].filter(Boolean).join(' · ')}
            </span>
            <span className="worktree-path" title={tree.path}>{tree.path}</span>
          </div>
          {tree.checkoutId && <button data-select className="button" onClick={()=>void perform('select',tree)}>{t(current===tree.path?'feedback.useCurrent':'feedback.select')}</button>}
          {tree.checkoutId && !tree.locked && !tree.main && <button data-remove className="button worktree-remove" onClick={()=>void perform('remove',tree)}>{t('settings.remove')}</button>}
        </div>)}
      <form onSubmit={e=>{e.preventDefault();void perform('create',undefined,String(new FormData(e.currentTarget).get('branch')));}}>
        <input name="branch" required aria-label={t('reader.branch')}/><button className="button">{t('reader.branch')}</button>
      </form>
    </fieldset>
    {error && <p role="alert">{error}</p>}
  </dialog>;
}
