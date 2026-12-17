import test from 'node:test';
import assert from 'node:assert/strict';
import {toolBatch} from '../apps/web/src/tool-batch.ts';

test('reusing a completed ID never rewrites earlier tools or orphan results',()=>{
  const batch=toolBatch();
  for(const name of ['read','edit']){
    const call={name,id:'x'};
    batch.add(call,1);batch.finish({call,content:name});
  }
  const items=batch.finish({call:{id:'x',name:'edit'},content:'extra'});
  assert.deepEqual(items.map(item=>item.result?.content),['read','edit','extra']);
});

test('each tool burst copies the published list once, preserves duplicate and orphan results',()=>{
  const call={id:'a',name:'read'};
  const previous=[{call,since:1}];
  const batch=toolBatch(previous);
  const first=batch.add(call,2);
  const updated=batch.finish({call,content:'ok'});
  assert.equal(first,updated);
  assert.deepEqual(updated.map(item=>item.result?.content),['ok',undefined]);
  const completed=toolBatch(updated).finish({call,content:'second'});
  assert.deepEqual(completed.map(item=>item.result?.content),['ok','second']);
  assert.deepEqual(previous,[{call,since:1}]);
  const next=toolBatch(updated).finish({call:{id:'b',name:'edit'}});
  assert.equal(updated.length,2);
  assert.equal(next.length,3);
  assert.equal(next[0],updated[0]);
});
