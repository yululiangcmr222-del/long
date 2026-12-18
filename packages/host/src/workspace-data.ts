import { localizedError } from './server-locale.ts';
import {createHash} from 'node:crypto';
import {win32,posix} from 'node:path';

export interface WorkspaceProject {id:string; root:string}
export interface WorkspaceAlias {id:string; projectId:string; cwd:string; hidden?:boolean}
export interface WorkspaceDataV2 {schemaVersion:2; projects:WorkspaceProject[]; aliases:WorkspaceAlias[]}
const record=(value:unknown):Record<string,unknown>|undefined=>value!==null && typeof value==='object' && !Array.isArray(value)?value as Record<string,unknown>:undefined;
function path(value:unknown):string {
 if(typeof value!=='string' || !value.trim() || (!posix.isAbsolute(value) && !/^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(value))) throw localizedError('server.workspacePathAbsolute');
 return value;
}
// Windows aliases compare case-insensitively; POSIX execution paths do not.
const key=(value:string)=>/^(?:[a-z]:[\\/]|\\\\)/i.test(value)?win32.normalize(value).toLowerCase():posix.normalize(value);
const oldId=(value:string)=>createHash('sha1').update(value.toLowerCase()).digest('hex').slice(0,12);

/** Pure conversion: no Git calls, marker writes, filesystem changes or session rewrites. */
export function upgradeWorkspaceData(input:unknown):WorkspaceDataV2 {
 const envelope=record(input);
 if(envelope?.['schemaVersion']===2){
  if(!Array.isArray(envelope['projects']) || !Array.isArray(envelope['aliases'])) throw localizedError('server.invalidWorkspaceDataV2');
  const projects:WorkspaceProject[]=envelope['projects'].map(value=>{
   const r=record(value);if(typeof r?.['id']!=='string' || !r['id']) throw localizedError('server.invalidProjectId');
   return {id:r['id'],root:path(r['root'])};
  });
  if(new Set(projects.map(p=>p.id)).size!==projects.length) throw localizedError('server.conflictingProjectIds');
  const aliases:WorkspaceAlias[]=envelope['aliases'].map(value=>{
   const r=record(value);if(typeof r?.['id']!=='string' || !r['id'] || typeof r['projectId']!=='string' || !projects.some(p=>p.id===r['projectId'])) throw localizedError('server.invalidAliasOwner');
   return {id:r['id'],projectId:r['projectId'],cwd:path(r['cwd']),...(r['hidden']===true?{hidden:true}:{})};
  });
  if(new Set(aliases.map(a=>a.id)).size!==aliases.length) throw localizedError('server.conflictingAliasIds');
  return {schemaVersion:2,projects,aliases};
 }
 if(!Array.isArray(input) && envelope?.['schemaVersion']!==1) throw localizedError('server.unsupportedWorkspaceData');
 const entries=Array.isArray(input)?input:envelope?.['workspaces'];
 if(!Array.isArray(entries)) throw localizedError('server.invalidWorkspaceEntries');
 const rows=entries.map(value=>{
  const r=record(value);const cwd=path(typeof value==='string'?value:r?.['path']);
  const id=r?.['retiredId']??r?.['hiddenId']??r?.['ownerId']??oldId(cwd);
  if(typeof id!=='string' || !id) throw localizedError('server.invalidWorkspaceId');
  return {id,cwd,root:r?.['projectRoot']===undefined?undefined:path(r['projectRoot']),hidden:typeof r?.['hiddenId']==='string'};
 });
 const knownRoots=new Map<string,string>();
 for(const row of rows) if(row.root){
  const previous=knownRoots.get(key(row.cwd));
  if(previous && key(previous)!==key(row.root)) throw localizedError('server.conflictingProjectRoots');
  knownRoots.set(key(row.cwd),row.root);
 }
 const projects:WorkspaceProject[]=[],aliases:WorkspaceAlias[]=[];
 for(const row of rows){
  const root=knownRoots.get(key(row.cwd))??row.cwd;
  let project=projects.find(p=>key(p.root)===key(root));
  if(!project){
   // Reuse a known root owner; do not manufacture an execution path for an unknown checkout.
   const rootOwners=rows.filter(r=>key(r.cwd)===key(root) && key(r.root??root)===key(root));
   const rootOwner=rootOwners.find(r=>!r.hidden)??rootOwners[0];
   let id=rootOwner?.id??oldId(root);
   if(!rootOwner)while(rows.some(r=>r.id===id)||projects.some(p=>p.id===id))id=oldId(id);
   project={id,root};
   if(projects.some(p=>p.id===id)) throw localizedError('server.conflictingProjectIds');
   projects.push(project);
  }
  const alias={id:row.id,projectId:project.id,cwd:row.cwd,...(row.hidden?{hidden:true}:{})};
  const previous=aliases.find(a=>a.id===row.id);
  if(previous){
   if(key(previous.cwd)!==key(alias.cwd) || previous.projectId!==alias.projectId || previous.hidden!==alias.hidden) throw localizedError('server.conflictingWorkspaceAliases');
  }else aliases.push(alias);
 }
 return {schemaVersion:2,projects,aliases};
}
