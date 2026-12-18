import { localizedError } from './server-locale.ts';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,rm,realpath,stat} from 'node:fs/promises';
import {join,resolve,normalize} from 'node:path';
import {upgradeWorkspaceData,type WorkspaceDataV2} from './workspace-data.ts';

export interface ResolvedWorkspacePath {
 projectId:string;
 projectRoot:string;
 cwd:string;
 executionKey:string;
 available:boolean;
 hidden:boolean;
}

/** Path-based storage. The server must not mix this writer with the v1 registry. */
export class WorkspacePathStore {
 private readonly index:string;
 private data:WorkspaceDataV2={schemaVersion:2,projects:[],aliases:[]};
 private migration:{fromVersion:number;backup:string}|undefined;
 private mutations:Promise<unknown>=Promise.resolve();
 private change<T>(action:()=>Promise<T>):Promise<T>{
  const next=this.mutations.catch(()=>undefined).then(async()=>{
   return action();
  });this.mutations=next;return next;
 }
 private location(cwd:string):string{return process.platform==='win32'?normalize(cwd).toLowerCase():normalize(cwd);}
 snapshot():WorkspaceDataV2{return structuredClone(this.data);}
 listProjects(){return this.data.projects.filter(p=>!this.data.aliases.filter(a=>a.projectId===p.id).every(a=>a.hidden)).map(p=>({...p}));}
 private async commit(data:WorkspaceDataV2):Promise<void>{
  await this.save({...data,...(this.migration?{migration:this.migration}:{})});
  this.data=data;
 }
 /** Check the remaining visible directories and commit the hide in one mutation. */
 async hideWorkspace(id: string): Promise<'missing' | 'last' | 'removed'> {
  return this.change(async () => {
   const data = this.snapshot();
   const alias = data.aliases.find(a => a.id === id);
   const project = data.projects.find(p => p.id === (alias?.projectId ?? id));
   if (!project || alias?.hidden) return 'missing';
   const location = alias && this.location(alias.cwd);
   const hideProject = !location || location === this.location(project.root);
   for (const entry of data.aliases) {
    if (entry.projectId === project.id && (hideProject || this.location(entry.cwd) === location)) entry.hidden = true;
   }
   const visible = data.aliases.filter(a => !a.hidden);
   const remaining = new Set(visible.map(a => a.cwd));
   for (const p of data.projects) {
    if (visible.some(a => a.projectId === p.id) && !data.aliases.some(a => a.id === p.id)) remaining.add(p.root);
   }
   const usable = await Promise.all([...remaining].map(cwd => stat(cwd).then(s => s.isDirectory(), () => false)));
   if (!usable.some(Boolean)) return 'last';
   await this.commit(data);
   return 'removed';
  });
 }
 async setAliasHidden(id:string,hidden:boolean):Promise<void>{
  await this.change(async()=>{
   const data=this.snapshot(),alias=data.aliases.find(a=>a.id===id);if(!alias)throw localizedError('server.unknownAlias');
   for(const entry of data.aliases)if(entry.projectId===alias.projectId&&this.location(entry.cwd)===this.location(alias.cwd)){if(hidden)entry.hidden=true;else delete entry.hidden;}
   await this.commit(data);
  });
 }
 async setHidden(projectId:string,hidden:boolean):Promise<void>{
  await this.change(async()=>{const data=this.snapshot();if(!data.projects.some(p=>p.id===projectId))throw localizedError('server.unknownProject');for(const alias of data.aliases)if(alias.projectId===projectId){if(hidden)alias.hidden=true;else delete alias.hidden;}await this.commit(data);});
 }
 async register(cwd:string,projectRoot=cwd){
  return this.change(async()=>{
   const actual=await realpath(cwd),root=await realpath(projectRoot);
   if(!(await stat(actual)).isDirectory() || !(await stat(root)).isDirectory())throw localizedError('server.notADirectory');
   const data=this.snapshot();
   let project=data.projects.find(p=>this.location(p.root)===this.location(root));
   if(!project){
    const id=createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0,12);
    if(data.projects.some(p=>p.id===id)||data.aliases.some(a=>a.id===id))throw localizedError('server.conflictingProjectId');
    project={id,root};data.projects.push(project);
   }
   const aliases=data.aliases.filter(a=>this.location(a.cwd)===this.location(actual));
   if(aliases.some(a=>a.projectId!==project!.id))throw localizedError('server.directoryUnderAnotherProject');
   if(!aliases.length){
    const id=this.location(actual)===this.location(root)?project.id:createHash('sha1').update(actual.toLowerCase()).digest('hex').slice(0,12);
    if(data.aliases.some(a=>a.id===id)||data.projects.some(p=>p.id===id&&p.id!==project!.id))throw localizedError('server.conflictingWorkspaceId');
    data.aliases.push({id,projectId:project.id,cwd:actual});
   }
   for(const alias of data.aliases)if(alias.projectId===project.id&&this.location(alias.cwd)===this.location(actual))delete alias.hidden;
   await this.commit(data);
   return {...project};
  });
 }
 async resolveSession(session:{workspaceId:string;cwd?:string}):Promise<ResolvedWorkspacePath|undefined>{
  if(session.cwd===undefined)return this.resolve(session.workspaceId);
  return this.resolveNewSession(session.workspaceId,session.cwd);
 }
 async resolveNewSession(projectId:string,cwd?:string):Promise<ResolvedWorkspacePath|undefined>{
  const project=this.data.projects.find(p=>p.id===projectId);if(!project)return undefined;
  const target=cwd??project.root;
  if(this.location(target)!==this.location(project.root)&&!this.data.aliases.some(a=>a.projectId===projectId&&this.location(a.cwd)===this.location(target)))throw localizedError('server.unregisteredExecutionDir');
  return this.resolvePath(project.id,project.root,target,false);
 }
 constructor(directory:string){this.index=join(directory,'workspaces.json');}
 async load(discoverProjectRoot?:(cwd:string)=>Promise<string|undefined>):Promise<void>{
  let source:string;
  try{source=await readFile(this.index,'utf8');}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;this.data={schemaVersion:2,projects:[],aliases:[]};return;}
  let parsed:unknown;
  try{parsed=JSON.parse(source);}catch(error){throw localizedError('server.workspaceIndexRead',{},error);}
  let next=upgradeWorkspaceData(parsed);
  if(!Array.isArray(parsed) && (parsed as {schemaVersion?:unknown})?.schemaVersion===2){
   const prior=(parsed as {migration?:{fromVersion?:unknown;backup?:unknown}}).migration;
   if(prior && typeof prior.fromVersion==='number' && typeof prior.backup==='string')this.migration={fromVersion:prior.fromVersion,backup:prior.backup};
   this.data=next;return;
  }
  const fromVersion=Array.isArray(parsed)?0:1;
  const backup=`${this.index}.v${fromVersion}-${randomUUID()}.bak`;
  await writeFile(backup,source,{encoding:'utf8',flag:'wx',mode:0o600});
  if(discoverProjectRoot){
   const entries=Array.isArray(parsed)?parsed:(parsed as {workspaces:unknown[]}).workspaces;
   const enriched=await Promise.all(entries.map(async entry=>{
    const row=typeof entry==='string'?{path:entry}:entry as Record<string,unknown>;
    if(row['projectRoot']!==undefined)return row;
    const root=await discoverProjectRoot(row['path'] as string).catch(()=>undefined);
    return root?{...row,projectRoot:root}:row;
   }));
   next=upgradeWorkspaceData(enriched);
  }
  await this.save({...next,migration:{fromVersion,backup}});
  this.data=next;
  this.migration={fromVersion,backup};
 }
 private async save(value:WorkspaceDataV2 & {migration?:{fromVersion:number;backup:string}}):Promise<void>{
  await mkdir(join(this.index,'..'),{recursive:true});
  const temporary=`${this.index}.${randomUUID()}.tmp`;
  try{
   await writeFile(temporary,JSON.stringify(value,null,2),{encoding:'utf8',flag:'wx',mode:0o600});
   await rename(temporary,this.index);
  }finally{await rm(temporary,{force:true}).catch(()=>undefined);}
 }
 /** Legacy IDs always resolve to their own saved cwd; never to the selected project. */
 async resolve(id:string):Promise<ResolvedWorkspacePath|undefined>{
  const alias=this.data.aliases.find(a=>a.id===id);
  const project=this.data.projects.find(p=>p.id===(alias?.projectId??id));
  if(!project)return undefined;
  const cwd=alias?.cwd??project.root;
  return this.resolvePath(project.id,project.root,cwd,alias?.hidden===true);
 }
 private async resolvePath(projectId:string,projectRoot:string,cwd:string,hidden:boolean):Promise<ResolvedWorkspacePath>{
  const canonical=await realpath(cwd).catch(()=>resolve(cwd));
  const available=await stat(cwd).then(s=>s.isDirectory(),()=>false);
  return {projectId,projectRoot,cwd,executionKey:this.location(canonical),available,hidden};
 }
}
