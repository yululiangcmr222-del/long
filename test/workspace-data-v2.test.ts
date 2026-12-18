import {test} from 'node:test';
import assert from 'node:assert/strict';
import {upgradeWorkspaceData as upgrade} from '../packages/host/src/workspace-data.ts';
import {withRequestLocale} from '../packages/host/src/server-locale.ts';
const upgradeWorkspaceData=(...args:Parameters<typeof upgrade>)=>withRequestLocale('en',()=>upgrade(...args));

test('v1 preserves historical execution paths and groups by recorded project root',()=>{
 const root='D:/repo',checkout='D:/repo-worktrees/topic';
 const data=upgradeWorkspaceData({schemaVersion:1,workspaces:[{path:root,ownerId:'root-owner',checkoutIdentity:'obsolete'},{path:checkout,retiredId:'history',projectRoot:root},{path:checkout,ownerId:'new-generation',checkoutIdentity:'new'}]});
 assert.equal(data.schemaVersion,2);
 assert.equal(data.aliases.find(a=>a.id==='history')?.cwd,checkout);
 assert.equal(data.aliases.find(a=>a.id==='new-generation')?.cwd,checkout);
 assert.equal(data.aliases.find(a=>a.id==='history')?.projectId,data.aliases.find(a=>a.id==='root-owner')?.projectId);
 assert.equal(data.aliases.find(a=>a.id==='new-generation')?.projectId,data.aliases.find(a=>a.id==='history')?.projectId);
 assert.equal(JSON.stringify(data).includes('checkoutIdentity'),false);
 assert.deepEqual(upgradeWorkspaceData(data),data);
});
test('hidden records remain hidden and unknown paths are not invented',()=>{
 const data=upgradeWorkspaceData([{path:'D:/hidden',hiddenId:'hidden-owner'},'D:/ordinary']);
 assert.equal(data.aliases.find(a=>a.id==='hidden-owner')?.hidden,true);
 assert.equal(data.aliases.length,2);
 assert.equal(data.aliases.some(a=>a.id==='unknown'),false);
});
test('POSIX roots retain case-sensitive grouping',()=>{
 const data=upgradeWorkspaceData([{path:'/projects/App',ownerId:'upper'},{path:'/projects/app',ownerId:'lower'}]);
 assert.equal(data.projects.length,2);
 assert.notEqual(data.aliases[0]?.projectId,data.aliases[1]?.projectId);
});
test('future versions and ambiguous owner mappings are rejected',()=>{
 assert.throws(()=>upgradeWorkspaceData({schemaVersion:99,workspaces:[]}),/version/);
 assert.throws(()=>upgradeWorkspaceData([{path:'D:/one',retiredId:'same'},{path:'D:/two',retiredId:'same'}]),/Conflicting/);
 assert.throws(()=>upgradeWorkspaceData(['relative/path']),/absolute/);
});
