import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

test('desktop packages the active UI and resolves development web root',async()=>{
  const pkg=JSON.parse(await readFile('apps/desktop/package.json','utf8'));
  assert.deepEqual(pkg.build.extraResources,[{from:'../../web-dist',to:'web',filter:['index.html','assets/**/*','long-*.svg','icons/**/*']}]);
  const main=await readFile('apps/desktop/main.mjs','utf8');
  const daemon=await readFile('apps/server/src/main.ts','utf8');
  assert.match(main,/app\.isPackaged/);
  assert.ok(main.includes("new URL('../../..', import.meta.url)"));
  assert.ok(main.includes("new URL('./daemon.mjs', import.meta.url)"));
  assert.match(main,/ensureLocalDaemon/);
  assert.ok(!main.includes('createChatServer'));
  assert.ok(main.includes('daemon.token'));
  assert.match(daemon,/createChatServer/);
  assert.ok(pkg.build.files.includes('dist/daemon.mjs'));
  assert.ok(!pkg.build.files.includes('dist/host.mjs'));
  assert.equal(resolve('apps/desktop/dist','../../..','web-dist'),resolve('web-dist'));
  assert.ok((await readFile('web-dist/index.html','utf8')).includes('/assets/'));
  assert.match(main,/loadURL\(origin\)/);
  assert.match(main,/LONG_DEMO_DIRECT/);
  assert.ok(pkg.description && pkg.author);
  const icon=await readFile(`apps/desktop/${pkg.build.win.icon}`);
  assert.equal(icon.readUInt32LE(0),0x10000);
  assert.ok(icon.readUInt16LE(4)>=5);
});
