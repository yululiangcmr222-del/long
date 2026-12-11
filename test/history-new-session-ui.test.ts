import { t } from '../examples/web/i18n.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../examples/web/app.js',import.meta.url),'utf8');
function setup(unavailable=false){
 const state={creatingSession:false,workspaces:[{id:'root',path:'/project',unavailable},{id:'checkout',path:'/topic',projectRoot:'/project'},{id:'unknown',path:'',unavailable:true}]};
 const start=source.indexOf('function startNewSession(');
 let opened='',error='';
 const startNewSession=runInNewContext(source.slice(start,source.indexOf('\n}',start)+2)+'\nstartNewSession;',{state,t,newSession:(id:string)=>opened=id,showStatus:(render:()=>string)=>error=render()});
 return {state,startNewSession,opened:()=>opened,error:()=>error};
}
test('ordinary new session uses project root even when a checkout is selected',()=>{
 const ctx=setup();ctx.startNewSession('checkout');assert.equal(ctx.opened(),'root');
});
test('new session never uses another directory when root or ownership is unavailable',()=>{
 for(const id of ['checkout','unknown']){const ctx=setup(true);ctx.startNewSession(id);assert.equal(ctx.opened(),'');assert.match(ctx.error(),/根目录不可用/);}
});
test('explicit checkout actions still preserve the checkout draft',()=>{
 assert.match(source,/newSession\(workspace.id,true\)/);
 assert.match(source,/newSession\(result.workspace.id,true\)/);
});
