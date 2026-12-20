import { useEffect, useRef, useState } from 'react';
import { Button } from './components/ui/button';
import { GitBranch, Plus, Search } from 'lucide-react';
import { t } from '@long/shared/i18n';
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
  return <dialog id="worktree-dialog" aria-labelledby="worktree-title" aria-busy={pending} ref={dialog} className="m-auto w-[min(720px,calc(100vw-24px))] flex-col overflow-hidden rounded-xl border border-border bg-card p-0 text-foreground shadow-[0_12px_40px_rgb(0_0_0/12%)] backdrop:bg-black/35 open:flex [&[open]]:h-[min(640px,calc(100dvh-40px))]" onCancel={e=>{if(pending)e.preventDefault();else close();}}>
    <div className="settings-header flex flex-none items-center justify-between border-b border-border px-[18px] py-3.5"><h2 id="worktree-title" className="m-0 flex min-w-0 items-center gap-2 text-base font-semibold"><GitBranch size={17} aria-hidden className="shrink-0"/><span className="truncate">{t('settings.worktrees')} · {workspace.name}</span></h2>
      <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={close}>{t('settings.close')}</Button></div>
    <fieldset className="m-0 flex min-h-0 min-w-0 flex-1 flex-col border-0 p-0" disabled={pending || !listing}>
      <label className="mx-[18px] my-3 flex items-center gap-2"><Search size={16} aria-hidden className="shrink-0"/>
        <input className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring" type="search" placeholder={t('nav.filter')} aria-label={t('nav.filter')} value={query} onChange={e=>setQuery(e.target.value)}/>
      </label>
      <div id="worktree-options" className="min-h-0 flex-1 overflow-y-auto px-[18px]">
      {listing?.trees.filter(tree=>`${tree.branch} ${tree.path}`.toLowerCase().includes(query.toLowerCase())).map(tree=>
        <div key={tree.path} data-branch={tree.branch} className="worktree-row flex items-center gap-3 border-b border-border py-2">
          <div className="worktree-info min-w-0 flex-1 text-sm"><strong className="block font-medium [overflow-wrap:anywhere]">{tree.branch ?? t('feedback.detached')}</strong>
            <span className="worktree-status text-xs text-primary" data-current={current===tree.path} data-locked={tree.locked}>
              {[current===tree.path && t('feedback.current'),tree.main && t('feedback.main'),tree.locked && t('feedback.locked'),!tree.checkoutId && t('feedback.unknownTree')].filter(Boolean).join(' · ')}
            </span>
            <span className="worktree-path mt-1 block text-xs text-muted-foreground [overflow-wrap:anywhere]" title={tree.path}>{tree.path}</span>
          </div>
          {tree.checkoutId && <Button type="button" variant="ghost" size="sm" className="flex-none whitespace-nowrap" data-select onClick={()=>void perform('select',tree)}>{t(current===tree.path?'feedback.useCurrent':'feedback.select')}</Button>}
          {tree.checkoutId && !tree.locked && !tree.main && <Button type="button" variant="ghost" size="sm" className="worktree-remove flex-none whitespace-nowrap text-muted-foreground" data-remove onClick={()=>void perform('remove',tree)}>{t('settings.remove')}</Button>}
        </div>)}
      </div>
      <form id="worktree-form" className="flex flex-none flex-wrap items-center gap-2 border-t border-border px-[18px] py-3.5" onSubmit={e=>{e.preventDefault();void perform('create',undefined,String(new FormData(e.currentTarget).get('branch')));}}>
        <input className="min-w-0 flex-1 basis-40 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring" name="branch" placeholder={t('reader.branch')} required aria-label={t('reader.branch')}/>
        <Button type="submit"><Plus size={16} aria-hidden/>{t('reader.branch')}</Button>
      </form>
    </fieldset>
    {error && <p role="alert" className="px-[18px] pb-3 text-[13px] text-destructive [overflow-wrap:anywhere]">{error}</p>}
  </dialog>;
}
