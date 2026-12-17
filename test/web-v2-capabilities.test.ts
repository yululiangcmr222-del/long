import test from 'node:test';
import assert from 'node:assert/strict';
import {capabilities} from '../apps/web/src/capabilities.ts';

test('composer decisions agree for keyboard and click during state changes',()=>{
  const ready={text:true,images:false,loading:false,active:false,runId:undefined,stopping:false,steering:false,blocked:false,recovery:false,workspace:true};
  assert.ok(capabilities(ready).send);
  for(const state of [{loading:true},{blocked:true},{active:true},{recovery:true}])assert.ok(!capabilities({...ready,...state}).send);
  const running={...ready,active:true,runId:'run',blocked:true};
  assert.ok(capabilities(running).steer);
  for(const state of [{images:true},{recovery:true},{steering:true},{stopping:true},{runId:undefined}])assert.ok(!capabilities({...running,...state}).steer);
  assert.ok(!capabilities(running).upload);
  assert.ok(!capabilities({...running,stopping:true}).stop);
});
