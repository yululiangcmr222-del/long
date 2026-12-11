import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../examples/web/app.js',import.meta.url),'utf8');
function setup(api:any){
 const start=source.indexOf('async function startNewSession(');assert.ok(start>=0);
 const old={id:'old',path:'/repo',unavailable:true};
 const state={workspaces:[old],workspaceId:'old',sessionRequest:1,creatingSession:false};let opened='',error='';
 const startNewSession=runInNewContext('let newWorkspaceRequestPending=false,workspaceContextRequest=0;'+source.slice(start,source.indexOf('\n}',start)+2)+'\nstartNewSession;',{state,api,newSession:(id:string)=>opened=id,showStatus:(s:string)=>error=s,renderSessionList(){}});
 return {state,old,startNewSession,opened:()=>opened,error:()=>error};
}
test('new session registers current directory without recovering historical owner',async()=>{
 const ctx=setup(async(path:string,options:any)=>{assert.equal(path,'/api/workspaces');assert.equal(JSON.parse(options.body).path,'/repo');return {workspace:{id:'fresh',path:'/repo'}};});
 await ctx.startNewSession('old');assert.equal(ctx.opened(),'fresh');assert.equal(ctx.old.unavailable,true);assert.equal(ctx.state.workspaces.length,2);
});
test('late registration does not navigate away; duplicate requests coalesce',async()=>{
 let finish!:(v:unknown)=>void,calls=0;const ctx=setup(()=>{calls++;return new Promise(r=>finish=r);});
 const pending=ctx.startNewSession('old');await ctx.startNewSession('old');assert.equal(calls,1);
 ctx.state.sessionRequest++;finish({workspace:{id:'fresh',path:'/repo'}});await pending;assert.equal(ctx.opened(),'');
});
test('available workspace opens directly and unknown directory explains the next step',async()=>{
 const ctx=setup(async()=>{assert.fail('must not register');});ctx.old.unavailable=false;await ctx.startNewSession('old');assert.equal(ctx.opened(),'old');
 const unknown=setup(async()=>{assert.fail('must not register an unknown path');});unknown.old.path='';await unknown.startNewSession('old');assert.equal(unknown.opened(),'');assert.match(unknown.error(),/添加工作区/);
});
test('registration failure preserves history and reports a useful error',async()=>{
 const ctx=setup(async()=>{throw new Error('directory missing');});await ctx.startNewSession('old');assert.equal(ctx.opened(),'');assert.match(ctx.error(),/directory missing/);assert.equal(ctx.state.workspaces.length,1);
});
