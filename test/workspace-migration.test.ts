import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {WorkspaceRegistry,workspaceId} from '../packages/host/src/chat-store.ts';

test('v0 active Git roots migrate once with original IDs and exact backup; retired records stay retired',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'long-migrate-'));
 try {
 const repo=join(dir,'repo');await mkdir(repo);execFileSync('git',['init',repo]);
 const index=join(dir,'workspaces.json'), original=JSON.stringify([repo,{path:join(dir,'removed'),retiredId:'removed-id'}]);await writeFile(index,original);
 const registry=new WorkspaceRegistry(dir);await registry.load([]);
 assert.equal(await registry.available(workspaceId(repo)),true);
 const data=JSON.parse(await readFile(index,'utf8'));assert.equal(data.schemaVersion,1);
 assert.equal(await readFile(data.migration.backup,'utf8'),original);
 assert.equal(registry.historyRoots().some(w=>w.id==='removed-id'),true);
 const restarted=new WorkspaceRegistry(dir);await restarted.load([]);assert.equal(await restarted.available(workspaceId(repo)),true);
 assert.equal(JSON.parse(await readFile(index,'utf8')).migration.backup,data.migration.backup);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('pending legacy subdirectory migration retries on restart without changing execution path',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'long-pending-'));try{
 const repo=join(dir,'repo'), sub=join(repo,'src');await mkdir(sub,{recursive:true});execFileSync('git',['init',repo]);
 const index=join(dir,'workspaces.json');await writeFile(index,JSON.stringify([sub]));
 const registry=new WorkspaceRegistry(dir);registry.recoverLegacy=async()=>{throw new Error('temporary Git failure');};await registry.load([]);
 const first=JSON.parse(await readFile(index,'utf8'));assert.equal(first.workspaces[0].migrationPending,true);
 const restarted=new WorkspaceRegistry(dir);await restarted.load([]);
 assert.equal(await restarted.available(workspaceId(sub)),true);assert.equal(restarted.get(workspaceId(sub))?.path,sub);
 const final=JSON.parse(await readFile(index,'utf8'));assert.equal(final.workspaces.some((w:any)=>w.migrationPending),false);
 assert.equal(final.migration.backup,first.migration.backup);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('explicit retirement is not retried even when the original directory exists',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'long-retired-'));try{
 const repo=join(dir,'repo');await mkdir(repo);execFileSync('git',['init',repo]);
 await writeFile(join(dir,'workspaces.json'),JSON.stringify([{path:repo,retiredId:workspaceId(repo)}]));
 const registry=new WorkspaceRegistry(dir);await registry.load([repo]);
 assert.equal(await registry.available(workspaceId(repo)),false);
 await assert.rejects(readFile(join(repo,'.git','long-checkout-id')),{code:'ENOENT'});
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('pending migration never overrides a recorded checkout identity conflict',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'long-conflict-'));try{
 const repo=join(dir,'repo');await mkdir(repo);execFileSync('git',['init',repo]);
 const marker=join(repo,'.git','long-checkout-id'), actual='11111111-1111-1111-1111-111111111111';await writeFile(marker,actual);
 await writeFile(join(dir,'workspaces.json'),JSON.stringify({schemaVersion:1,workspaces:[{path:repo,retiredId:workspaceId(repo),migrationPending:true,checkoutIdentity:'22222222-2222-2222-2222-222222222222'}]}));
 for(let i=0;i<2;i++){const registry=new WorkspaceRegistry(dir);await registry.load([]);assert.equal(await registry.available(workspaceId(repo)),false);}
 assert.equal(await readFile(marker,'utf8'),actual);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('unknown schema is refused without changing the index',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'long-version-'));try{
 const index=join(dir,'workspaces.json'), original=JSON.stringify({schemaVersion:999,workspaces:[]});await writeFile(index,original);
 await assert.rejects(new WorkspaceRegistry(dir).load([]),/版本/);assert.equal(await readFile(index,'utf8'),original);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('failed final commit leaves v0 retryable, and v1 never adopts a missing identity',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'long-retry-'));try{
 const repo=join(dir,'repo');await mkdir(repo);execFileSync('git',['init',repo]);
 const index=join(dir,'workspaces.json'), original=JSON.stringify([repo]);await writeFile(index,original);
 const registry=new WorkspaceRegistry(dir);
 // Inject failure only at the final write, not the intentionally suppressed writes.
 const internal=registry as unknown as {persist:()=>Promise<void>;migrating:boolean};
 const persist=internal.persist.bind(registry);
 internal.persist=async()=>{if (!internal.migrating) throw new Error('disk failure');await persist();};
 await assert.rejects(registry.load([]),/disk failure/);assert.equal(await readFile(index,'utf8'),original);
 const retry=new WorkspaceRegistry(dir);await retry.load([]);assert.equal(await retry.available(workspaceId(repo)),true);
 // A missing marker in v1 must not be silently recreated by another restart.
 await rm(join(repo,'.git','long-checkout-id'));
 const restarted=new WorkspaceRegistry(dir);await restarted.load([]);assert.equal(await restarted.available(workspaceId(repo)),false);
 await assert.rejects(readFile(join(repo,'.git','long-checkout-id')), {code:'ENOENT'});
 }finally{await rm(dir,{recursive:true,force:true});}
});
