import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('desktop includes both UIs and resolves development web root without changing default',async()=>{
  const pkg=JSON.parse(await readFile('desktop/package.json','utf8'));
  assert.ok(pkg.build.extraResources[0].filter.includes('v2/**/*'));
  const main=await readFile('desktop/main.mjs','utf8');
  assert.match(main,/app\.isPackaged/);
  assert.match(main,/\.\.\/\.\.\/examples\/web/);
  assert.match(main,/loadURL\(origin\)/);
  assert.match(main,/LONG_DEMO_DIRECT_V2/);
  assert.ok(pkg.description && pkg.author);
  const icon=await readFile(`desktop/${pkg.build.win.icon}`);
  assert.equal(icon.readUInt32LE(0),0x10000);
  assert.ok(icon.readUInt16LE(4)>=5);
});
