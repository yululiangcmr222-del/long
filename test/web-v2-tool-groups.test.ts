import test from 'node:test';
import assert from 'node:assert/strict';
import {replyGroups} from '../apps/web/src/tool-groups.ts';

test('reply grouping follows run ends and attaches trailing tools, keeping indices',()=>{
 const messages=[{role:'user',content:'q'},{role:'assistant',content:'intro'},{role:'tool',content:'one'},{role:'assistant',content:'continued',reasoning:'why'},{role:'tool',content:'two'},{role:'assistant',content:'other run'},{role:'user',content:'q2'},{role:'assistant',content:'answer'}];
 assert.deepEqual(replyGroups(messages,10,new Set([13])),[[0],[1,2,3,4],[5],[6],[7]]);
});
test('internal prompts do not split tool-only steps or renumber results',()=>{
 const messages=[{role:'assistant',content:''},{role:'tool',content:'one'},{role:'user',content:'hidden',internal:true},{role:'assistant',content:''},{role:'tool',content:'two'}];
 assert.deepEqual(replyGroups(messages,0,new Set()),[[0,1,3,4]]);
});
test('never join tools across user turns or page starts',()=>{
 assert.deepEqual(replyGroups([{role:'tool',content:'one'},{role:'user',content:'next'},{role:'tool',content:'two'}],40,new Set()),[[0],[1],[2]]);
});
