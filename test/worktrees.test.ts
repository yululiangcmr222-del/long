import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { listTrees, addTree, removeTree, checkoutIdentity, LocalTreeChanges, CheckoutChanged } from '../packages/host/src/worktrees.ts';
test('local worktrees: grouped paths, occupied branches, dirty refusal and branch retention', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'long-wt-')); t.after(() => rm(dir,{recursive:true,force:true}));
  const root=join(dir,'repo'); await mkdir(root);
  const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
  git('init','-q'); git('-c','user.name=test','-c','user.email=test@example.org','commit','--allow-empty','-qm','base');
  const path=await addTree(root,'feat/one'); assert.equal(path,join(root+'-worktrees','feat-one'));
  assert.equal((await listTrees(path))[0]?.path,root);
  await assert.rejects(addTree(root,'feat/one'),/已检出/);
  const id = (await checkoutIdentity(path,true))!;
  await assert.rejects(removeTree(root,root,false,id)); await writeFile(join(path,'local'),'data');
  await assert.rejects(removeTree(root,path,false,'stale'),CheckoutChanged);
  await assert.rejects(removeTree(root,path,false,id),LocalTreeChanges); await writeFile(join(root,'.git','info','exclude'),'local\n');
  await assert.rejects(removeTree(root,path,false,'stale'),CheckoutChanged);
  await assert.rejects(removeTree(root,path,false,id), e=>e instanceof LocalTreeChanges && /忽略/.test(e.message));
  await removeTree(root,path,true,id);
  assert.equal(git('rev-parse','feat/one'),git('rev-parse','HEAD'));
});

test('registered subdirectory stays bound to its original checkout', async t => {
  const { WorkspaceRegistry } = await import('../packages/host/src/chat-store.ts');
  const dir = await mkdtemp(join(tmpdir(),'long-wt-subdir-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const root = join(dir,'repo'); await mkdir(root);
  const git = (...args:string[]) => execFileSync('git',['-C',root,...args]);
  git('init','-q'); git('-c','user.name=test','-c','user.email=test@example.org','commit','--allow-empty','-qm','base');
  const tree = await addTree(root,'first'), sub = join(tree,'src'); await mkdir(sub);
  const registry = new WorkspaceRegistry(dir), old = await registry.add(sub);
  assert.equal(await registry.available(old.id),true);
  git('worktree','remove',tree); git('worktree','add','-qb','second',tree); await mkdir(sub);
  const reopened = new WorkspaceRegistry(dir); await reopened.load([]);
  assert.equal(await reopened.available(old.id),false);
  const fresh = await reopened.add(sub);
  assert.notEqual(fresh.id,old.id); assert.equal(fresh.path,sub);
});

test('v1 unverified Git subdirectory stays history-only until explicitly registered', async t => {
  const { WorkspaceRegistry, workspaceId } = await import('../packages/host/src/chat-store.ts');
  const dir = await mkdtemp(join(tmpdir(),'long-wt-upgrade-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const root = join(dir,'repo'); await mkdir(root);
  const git = (...args:string[]) => execFileSync('git',['-C',root,...args]);
  git('init','-q'); git('-c','user.name=test','-c','user.email=test@example.org','commit','--allow-empty','-qm','base');
  const tree = await addTree(root,'old'), sub = join(tree,'src'); await mkdir(sub);
  await writeFile(join(dir,'workspaces.json'),JSON.stringify({schemaVersion:1,workspaces:[sub]}));
  git('worktree','remove',tree); git('worktree','add','-qb','replacement',tree); await mkdir(sub);
  const oldId = workspaceId(sub);
  const defaults = [sub + '/', ...(process.platform === 'win32' ? [join(tree,'SRC')] : [])];
  for (let i = 0; i < 2; i++) {
    const registry = new WorkspaceRegistry(dir); await registry.load(defaults);
    assert.equal(registry.list().length,0,'a default path alias must not reactivate history');
    assert.equal(await registry.available(oldId),false);
    assert.ok(registry.historyRoots().some(w => w.id === oldId));
    if (i === 1) {
      const fresh = await registry.add(sub);
      assert.notEqual(fresh.id,oldId);
      const restarted = new WorkspaceRegistry(dir); await restarted.load(defaults);
      assert.deepEqual(restarted.list().map(w=>w.id),[fresh.id]);
      assert.equal(await restarted.available(fresh.id),true);
      assert.equal(await restarted.available(oldId),false);
    }
  }
});

test('nested registered checkout blocks ordinary and forced parent removal', async t => {
  const root = await mkdtemp(join(tmpdir(),'long-wt-nested-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const git = (...args:string[]) => execFileSync('git',['-C',root,...args]);
  git('init','-q'); git('-c','user.name=test','-c','user.email=test@example.org','commit','--allow-empty','-qm','base');
  const outer = join(root,'outer'), inner = join(outer,'..child');
  git('worktree','add','-qb','outer',outer); git('worktree','add','-qb','inner',inner);
  git('worktree','lock',inner); await writeFile(join(inner,'local'),'keep');
  for (const force of [false,true]) {
    await assert.rejects(removeTree(root,outer,force,(await checkoutIdentity(outer,true))!), e => e instanceof Error && e.message.includes(inner));
    assert.equal(await readFile(join(inner,'local'),'utf8'),'keep');
    assert.ok((await listTrees(root)).find(w => w.path === inner)?.locked);
  }
});
