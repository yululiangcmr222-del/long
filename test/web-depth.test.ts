import test from 'node:test';
import assert from 'node:assert/strict';
import { stablePrefix, splitBlocks } from '../apps/web/src/blocks.ts';

test('stream commits only finished paragraphs outside fences',()=>{
  const source='first\n\n```ts\nconst n=1;\n\n';
  assert.equal(stablePrefix(source),7);
  assert.equal(stablePrefix(source+'```\n\ntail'),source.length+5);
  assert.equal(stablePrefix('unfinished\n'),0);
  const closed='```js\nconst n=1;\n```\n';
  assert.equal(stablePrefix(closed+'next'),closed.length);
  assert.equal(stablePrefix(closed.trimEnd()),0);
});

test('formatting preserves fenced paragraphs, bounds oversized blocks and reconstructs source',()=>{
  const code='```js\n'+('a\n\nb\n'.repeat(2400))+'```\n\n';
  const text='## Start\n\n'+code+'🌳'.repeat(50000)+'\n\n## End';
  const parts=splitBlocks(text);
  assert.equal(parts.map(p=>p.text).join(''),text);
  assert.ok(parts.some(p=>p.markdown && p.text.includes(code)));
  assert.ok(parts.every(p=>p.text.length<=16385 && Buffer.from(p.text).toString()===p.text));
  assert.ok(parts.at(-1)?.markdown);
});

import { windowText, windowSize } from '../apps/web/src/output.ts';

test('bounded output windows reconstruct all characters including split surrogate pairs',()=>{
  const source='x'.repeat(windowSize-1)+'🌲'+'y'.repeat(windowSize*3)+'\nEND';
  let result='';
  for(let i=0;i<Math.ceil(source.length/windowSize);i++){
    const part=windowText(source,i);
    assert.ok(part.length<=windowSize+1);
    assert.equal(Buffer.from(part).toString(),part);
    result+=part;
  }
  assert.equal(result,source);
});
