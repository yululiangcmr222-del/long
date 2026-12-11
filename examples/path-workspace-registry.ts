import {basename,resolve} from 'node:path';
import {realpath,stat} from 'node:fs/promises';
import {WorkspacePathStore} from './workspace-path-store.ts';
import {checkoutProjectRoot} from './worktrees.ts';
import type {WorkspaceInfo} from './chat-store.ts';

/** Registry adapter for path-based chat ownership. Never writes checkout markers. */
export class PathWorkspaceRegistry {
 private readonly store:WorkspacePathStore;
 constructor(directory:string){this.store=new WorkspacePathStore(directory);}
 async load(defaultPaths:readonly string[]):Promise<void>{
  await this.store.load(cwd=>checkoutProjectRoot(cwd).catch(()=>undefined));
  for(const input of defaultPaths){
   const path=await realpath(input).catch(()=>resolve(input));
   if(this.entries().some(w=>w.path===path))continue;
   if (!await stat(path).then(info => info.isDirectory(), () => false)) continue;
   await this.add(path);
  }
 }
 private entries():WorkspaceInfo[]{
  const data=this.store.snapshot();
  const aliases=data.aliases.map(a=>({id:a.id,path:a.cwd,name:basename(a.cwd),projectRoot:data.projects.find(p=>p.id===a.projectId)?.root}));
  return [...aliases,...data.projects.filter(p=>!aliases.some(a=>a.id===p.id)).map(p=>({id:p.id,path:p.root,name:basename(p.root),projectRoot:p.root}))];
 }
 list():WorkspaceInfo[]{
  const hidden=new Set(this.store.snapshot().aliases.filter(a=>a.hidden).map(a=>a.id));
  const visible=new Set(this.store.listProjects().map(p=>p.id));
  return this.entries().filter(w=>!hidden.has(w.id)&&visible.has(this.projectId(w.id)!));
 }
 get(id:string):WorkspaceInfo|undefined{return this.entries().find(w=>w.id===id);}
 isHidden(id:string):boolean{const data=this.store.snapshot();const alias=data.aliases.find(a=>a.id===id);return alias?alias.hidden===true:!this.store.listProjects().some(p=>p.id===id)&&data.projects.some(p=>p.id===id);}
 projectId(id:string):string|undefined{const data=this.store.snapshot();return data.aliases.find(a=>a.id===id)?.projectId??data.projects.find(p=>p.id===id)?.id;}
 execution(owner:string,cwd?:string):WorkspaceInfo|undefined{
  if(cwd===undefined)return this.get(owner);
  const data=this.store.snapshot(),project=data.projects.find(p=>p.id===owner);
  if(!project)return undefined;
  const ids=new Set(data.aliases.filter(a=>a.projectId===owner).map(a=>a.id));
  ids.add(owner);
  const matches=this.entries().filter(w=>w.path===cwd&&ids.has(w.id));
  return matches.find(w=>!this.isHidden(w.id))??matches[0];
 }
 async rootWorkspaceId(path:string):Promise<string|undefined>{
  const canonical=await realpath(path).catch(()=>resolve(path));
  return this.store.snapshot().projects.find(p=>p.root===canonical)?.id;
 }
 async status(id:string):Promise<{available:boolean;reason?:'missing-directory'|'unregistered'}>{
  const workspace=this.get(id);if(!workspace)return {available:false,reason:'unregistered'};
  return await stat(workspace.path).then(s=>s.isDirectory()?{available:true}:{available:false,reason:'missing-directory' as const},()=>({available:false,reason:'missing-directory' as const}));
 }
 async available(id:string):Promise<boolean>{return (await this.status(id)).available;}
 async add(input:string):Promise<WorkspaceInfo>{
  const cwd=await realpath(resolve(input));
  const root=this.entries().find(w=>w.path===cwd)?.projectRoot ?? await checkoutProjectRoot(cwd).catch(()=>cwd);
  await this.store.register(cwd,root);
  return this.entries().find(w=>w.path===cwd)!;
 }
 async remove(id:string):Promise<'missing'|'last'|'removed'>{
  const data=this.store.snapshot(),alias=data.aliases.find(a=>a.id===id);
  const project=data.projects.find(p=>p.id===(alias?.projectId??id));
  if(!project)return 'missing';
  if(alias&&alias.cwd!==project.root){await this.store.setAliasHidden(id,true);return 'removed';}
  if(this.store.listProjects().length<=1)return 'last';
  await this.store.setHidden(project.id,true);return 'removed';
 }
}
