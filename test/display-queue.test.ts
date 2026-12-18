import {test} from 'node:test';
import assert from 'node:assert/strict';
import {displayQueue} from '../packages/host/src/display-queue.ts';

test('display refresh bounds concurrency and releases slots after failure',async()=>{
  let running=0,peak=0;
  const lookup=displayQueue(async (path:string)=>{
    peak=Math.max(++running,peak);
    await new Promise(done=>setTimeout(done,5));
    running--;
    if(path==='2') throw Error('no git');
    return path;
  });
  const results=await Promise.allSettled(Array.from({length:10},(_,i)=>lookup(String(i))));
  assert.equal(peak,2);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,9);
});
