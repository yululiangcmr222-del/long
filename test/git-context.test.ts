import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,realpath,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import * as gitHelpers from '../packages/host/src/worktrees.ts';
test('Git context preserves subdirectory execution and reports detached HEAD',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'git-context-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const root=await realpath(dir), sub=join(root,'src');await mkdir(sub);
 const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
 git('init','-q');git('-c','user.name=test','-c','user.email=t@t','commit','--allow-empty','-qm','base');
 const context=await gitHelpers.checkoutContext(sub);
 assert.equal(context.projectRoot,root);assert.equal(context.checkoutRoot,root);assert.equal(context.branch,git('branch','--show-current'));
 git('checkout','--detach','-q');assert.equal((await gitHelpers.checkoutContext(sub)).branch,null);
});
