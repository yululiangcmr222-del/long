import test from 'node:test';
import assert from 'node:assert/strict';
import {trimIdle} from '../apps/web/src/idle.ts';

test('channel eviction limits idle entries without evicting unsent or active state',()=>{
  const states=[{draft:'draft'},{images:['preview']},{uploading:true},{busy:true},{subscribed:true},{pending:true},{failure:true}];
  const channels=new Map<string,Partial<typeof states[number]>>(states.map((state,i)=>[String(i),state]));
  for(let i=0;i<100;i++)channels.set('idle'+i,{});
  trimIdle(channels,2,state=>state);
  assert.deepEqual([...channels.keys()],[...states.map((_,i)=>String(i)),'idle98','idle99']);
});
