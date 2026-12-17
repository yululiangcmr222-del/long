import {test} from 'node:test';
import assert from 'node:assert/strict';
import {previewTail} from '../apps/web/src/preview-tail.ts';

test('remote previews only apply appended events and coalesced text suffix within one run',()=>{
  const call={type:'tool-call',call:{id:'a',name:'read'}};
  const previous={id:'first',events:[call,{type:'text-delta',text:'hello'}]};
  const next={id:'first',events:[call,{type:'text-delta',text:'hello there'},call]};
  assert.deepEqual(previewTail(previous,next),[{type:'text-delta',text:' there'},call]);
  assert.deepEqual(previewTail(next,structuredClone(next)),[]);
  assert.equal(previewTail(next,previous),null);
  assert.equal(previewTail(previous,{...next,id:'second'}),null);
  assert.equal(previewTail(previous,{id:'first',events:[call,{type:'text-delta',text:'oops'}]}),null);
});
