import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../examples/web/app.js',import.meta.url),'utf8');
const fn=(name:string)=>{const start=source.indexOf('async function '+name+'(');return source.slice(start,source.indexOf('\n}',start)+2);};
test('recovery invalidates earlier polling and synchronizes readonly controls without resetting runs',async()=>{
 const old={id:'w',path:'/repo',unavailable:true,canRecoverLegacy:true};
 const fresh={id:'w',path:'/repo',unavailable:false,canRecoverLegacy:false};
 const state={workspaceId:'w',sessionId:'s',sessionRequest:1,workspaces:[old],unavailableSessionId:'s',busy:false,creatingSession:false};
 let late!:(v:unknown)=>void,calls=0,renders=0;
 const context={state,confirm:()=>true,fetch:async()=>({ok:true,headers:{get:()=> 'token'}}),api:async(path:string)=>path.endsWith('/recover')?{}:++calls===1?await new Promise(r=>{late=r;}):{workspaces:[fresh]},renderWorkspaceContext(){},renderCheckoutSelector(){},renderSessionList(){},renderImagePreviews(){renders++;},showStatus(){}};
 const methods=runInNewContext('let workspaceContextRequest=0, workspaceRecoveryPending=false, workspaceContextInFlight=null;'+fn('refreshWorkspaceContext')+'\n'+fn('recoverHistoryWorkspace')+'\n({refreshWorkspaceContext,recoverHistoryWorkspace})',context);
 const poll=methods.refreshWorkspaceContext();await methods.recoverHistoryWorkspace(old);
 late({workspaces:[old]});await poll;
 assert.equal(state.workspaces[0]!.unavailable,false);assert.equal(state.unavailableSessionId,null);assert.ok(renders>0);
});
test('available workspace refresh unlocks a historical session opened during recovery',async()=>{
 const state={workspaceId:'w',sessionId:'other-history',sessionRequest:2,unavailableSessionId:'other-history',workspaces:[]};
 let readonly=true;
 const refresh=runInNewContext('let workspaceContextRequest=0,workspaceRecoveryPending=false,workspaceContextInFlight=null;'+fn('refreshWorkspaceContext')+'\nrefreshWorkspaceContext;',{
  state,api:async()=>({workspaces:[{id:'w',path:'/repo',unavailable:false}]}),renderWorkspaceContext(){},renderCheckoutSelector(){},renderImagePreviews(){readonly=state.unavailableSessionId===state.sessionId;}
 });
 await refresh();assert.equal(readonly,false);assert.equal(state.unavailableSessionId,null);
});

test('workspace refresh updates branch and ignores responses for an abandoned view',async()=>{
  const start=source.indexOf('async function refreshWorkspaceContext(');
  assert.ok(start>=0);
  const end=source.indexOf('\n}',start)+2;
  const state={workspaceId:'a',sessionId:'s',sessionRequest:1,workspaces:[{id:'a',branch:'old'}]};
  let finish!: (v:unknown)=>void;
  let displayed='';
  const context={state,api:()=>new Promise(resolve=>{finish=resolve;}),renderWorkspaceContext:(w:any)=>{displayed=w.branch;},renderCheckoutSelector:()=>{},renderImagePreviews:()=>{}};
  const refresh=runInNewContext('let workspaceContextRequest=0, workspaceRecoveryPending=false, workspaceContextInFlight=null;\n'+source.slice(start,end)+'\nrefreshWorkspaceContext;',context);
  const first=refresh(); finish({workspaces:[{id:'a',branch:'new'}]}); await first;
  assert.equal(displayed,'new');
  const late=refresh();state.sessionRequest++;state.workspaceId='b';
  finish({workspaces:[{id:'a',branch:'stale'}]}); await late;
  assert.equal(displayed,'new');assert.equal(state.workspaces[0]!.branch,'new');
  const older=refresh(), completeOlder=finish;
  const duplicate=refresh();
  assert.equal(finish,completeOlder,'same-view polling must not start overlapping requests');
  completeOlder({workspaces:[{id:'b',branch:'latest'}]});await older;await duplicate;
  assert.equal(displayed,'latest');
});
