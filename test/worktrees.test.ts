import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { listTrees, addTree, removeTree } from '../examples/worktrees.ts';
test('local worktrees: grouped paths, occupied branches, dirty refusal and branch retention', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'long-wt-')); t.after(() => rm(dir,{recursive:true,force:true}));
  const root=join(dir,'repo'); await mkdir(root);
  const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
  git('init','-q'); git('-c','user.name=test','-c','user.email=test@example.org','commit','--allow-empty','-qm','base');
  const path=await addTree(root,'feat/one'); assert.equal(path,join(root+'-worktrees','feat-one'));
  assert.equal((await listTrees(path))[0]?.path,root);
  await assert.rejects(addTree(root,'feat/one'),/已检出/);
  await assert.rejects(removeTree(root,root,false)); await writeFile(join(path,'local'),'data');
  await assert.rejects(removeTree(root,path,false)); await writeFile(join(root,'.git','info','exclude'),'local\n');
  await assert.rejects(removeTree(root,path,false), /忽略/);
  await removeTree(root,path,true);
  assert.equal(git('rev-parse','feat/one'),git('rev-parse','HEAD'));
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
    await assert.rejects(removeTree(root,outer,force), e => e instanceof Error && e.message.includes(inner));
    assert.equal(await readFile(join(inner,'local'),'utf8'),'keep');
    assert.ok((await listTrees(root)).find(w => w.path === inner)?.locked);
  }
});
