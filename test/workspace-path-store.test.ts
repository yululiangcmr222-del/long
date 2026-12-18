import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {WorkspacePathStore} from '../packages/host/src/workspace-path-store.ts';
import {withRequestLocale} from '../packages/host/src/server-locale.ts';


test('migration backs up exact index and resolves legacy cwd separately from project root',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'path-store-'));try{
 const root=join(dir,'root'),cwd=join(dir,'checkout');await mkdir(root);await mkdir(cwd);
 const original=JSON.stringify({schemaVersion:1,workspaces:[{path:root,ownerId:'root-owner'},{path:cwd,retiredId:'old',projectRoot:root},{path:cwd,ownerId:'new',projectRoot:root}]});
 const index=join(dir,'workspaces.json');await writeFile(index,original);
 const store=new WorkspacePathStore(dir);await store.load();
 const old=await store.resolve('old');assert.equal(old?.cwd,cwd);assert.equal(old?.projectRoot,root);
 assert.equal(old?.executionKey,(await store.resolve('new'))?.executionKey);
 assert.equal((await store.resolve('root-owner'))?.cwd,root);
 assert.equal(await store.resolve('unknown'),undefined);
 const data=JSON.parse(await readFile(index,'utf8'));assert.equal(data.schemaVersion,2);assert.equal(await readFile(data.migration.backup,'utf8'),original);
 const before=await readdir(dir);const restarted=new WorkspacePathStore(dir);await restarted.load();assert.deepEqual(await readdir(dir),before);assert.equal((await restarted.resolve('old'))?.cwd,cwd);
 await rm(cwd,{recursive:true});assert.equal((await restarted.resolve('old'))?.available,false);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('registration reuses project identity and preserves backup provenance across mutations',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'path-register-'));try{
 const root=join(dir,'root'),checkout=join(dir,'checkout');await mkdir(root);await mkdir(checkout);
 await writeFile(join(dir,'workspaces.json'),JSON.stringify([{path:root,retiredId:'original'}]));
 const store=new WorkspacePathStore(dir);await store.load();
 const before=JSON.parse(await readFile(join(dir,'workspaces.json'),'utf8'));
 const project=await store.register(root);assert.equal(project.id,'original');
 await store.register(checkout,root);
 const normal=await store.resolveNewSession(project.id);assert.equal(normal?.cwd,root);
 const explicit=await store.resolveNewSession(project.id,checkout);assert.equal(explicit?.cwd,checkout);
 await assert.rejects(withRequestLocale('en',()=>store.resolveNewSession(project.id,dir)),/registered/);
 await store.setHidden(project.id,true);assert.equal(store.listProjects().length,0);
 await store.register(root);assert.equal(store.listProjects().length,1);
 const after=JSON.parse(await readFile(join(dir,'workspaces.json'),'utf8'));assert.deepEqual(after.migration,before.migration);
 const restarted=new WorkspacePathStore(dir);await restarted.load();assert.equal((await restarted.resolveNewSession(project.id,checkout))?.cwd,checkout);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('failed mutation rolls back in-memory registration and later retry succeeds',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'path-rollback-'));try{
 const root=join(dir,'root');await mkdir(root);
 const store=new WorkspacePathStore(dir);await store.load();
 const internal=store as unknown as {save:(value:unknown)=>Promise<void>};const original=internal.save.bind(store);
 internal.save=async()=>{throw new Error('write failed');};
 await assert.rejects(store.register(root),/write failed/);assert.deepEqual(store.listProjects(),[]);
 internal.save=original;await store.register(root);assert.equal(store.listProjects().length,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('session cwd persists across reads and resolves independently from legacy aliases',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'session-cwd-'));try{
 const root=join(dir,'root'),checkout=join(dir,'checkout');await mkdir(root);await mkdir(checkout);
 const store=new WorkspacePathStore(dir);await store.load();const project=await store.register(root);await store.register(checkout,root);
 const {SessionStore,toMeta}=await import('../packages/host/src/chat-store.ts');const sessions=new SessionStore(dir);
 const session=await sessions.create(project.id);Object.assign(session,{cwd:checkout});await sessions.save(session);
 const restored=await sessions.get(session.id);assert.equal((restored as any)?.cwd,checkout);assert.equal((toMeta(restored!) as any).cwd,checkout);
 assert.equal((await store.resolveSession(restored!))?.cwd,checkout);
 assert.equal((await store.resolveSession({workspaceId:project.id}))?.cwd,root);
 await assert.rejects(withRequestLocale('en',()=>store.resolveSession({workspaceId:project.id,cwd:dir})),/registered/);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('migration can discover project roots without changing legacy execution cwd',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'path-discovery-'));try{
 const root=join(dir,'root'),checkout=join(dir,'checkout');await mkdir(root);await mkdir(checkout);
 await writeFile(join(dir,'workspaces.json'),JSON.stringify([{path:root,ownerId:'root'},{path:checkout,retiredId:'old'}]));
 const store=new WorkspacePathStore(dir);await store.load(async cwd=>cwd===checkout?root:undefined);
 const historical=await store.resolve('old');assert.equal(historical?.projectId,'root');assert.equal(historical?.cwd,checkout);
 assert.equal((await store.resolveNewSession('root'))?.cwd,root);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('failed project discovery preserves recorded cwd and does not block migration',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'path-discovery-failed-'));try{
 const root=join(dir,'root');await mkdir(root);await writeFile(join(dir,'workspaces.json'),JSON.stringify([{path:root,ownerId:'root'}]));
 const store=new WorkspacePathStore(dir);await store.load(async()=>{throw new Error('Git unavailable');});
 assert.equal((await store.resolve('root'))?.cwd,root);assert.equal((await store.resolve('root'))?.available,true);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('failed migration commit leaves the original index and a restart can retry', async () => {
 const dir=await mkdtemp(join(tmpdir(),'path-migration-retry-'));try{
 const index=join(dir,'workspaces.json');const original=JSON.stringify([{path:dir,retiredId:'old'}]);
 await writeFile(index,original);
 const store=new WorkspacePathStore(dir);
 const internal=store as unknown as {save:(value:unknown)=>Promise<void>};
 internal.save=async()=>{throw new Error('write failed');};
 await assert.rejects(store.load(),/write failed/);
 assert.equal(await readFile(index,'utf8'),original);
 const restarted=new WorkspacePathStore(dir);await restarted.load();
 assert.equal((await restarted.resolve('old'))?.cwd,dir);
 const migrated=JSON.parse(await readFile(index,'utf8'));
 assert.equal(await readFile(migrated.migration.backup,'utf8'),original);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('unknown schema stays byte-identical and produces no backups',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'path-store-bad-'));try{
 const source=JSON.stringify({schemaVersion:100});await writeFile(join(dir,'workspaces.json'),source);
 await assert.rejects(withRequestLocale('en',()=>new WorkspacePathStore(dir).load()),/version/);
 assert.equal(await readFile(join(dir,'workspaces.json'),'utf8'),source);assert.deepEqual(await readdir(dir),['workspaces.json']);
 }finally{await rm(dir,{recursive:true,force:true});}
});
