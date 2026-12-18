import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const dir = await mkdtemp(join(tmpdir(),'long-electron-'));
let selected;
const direct=process.env.LONG_DEMO_DIRECT_V2==='1';
try {
for(let cycle=0;cycle<2;cycle++){
  const start=Date.now();
  const log=join(dir,'profile','startup.ndjson');
  await rm(log,{force:true});
  async function timings(){
    const raw=await readFile(log,'utf8').catch(()=>'');
    const phases=raw.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
    console.log({cycle,ms:Object.fromEntries(phases.map(({phase,time})=>[phase,time-start]))});
    return phases.map(({phase})=>phase);
  }
  const app = await _electron.launch({
    executablePath:resolve('dist/desktop/win-unpacked/Long.exe'),
    args:['--user-data-dir='+join(dir,'profile')],
    env:{...process.env,LONG_STARTUP_TRACE:'1',HARNESS_MODE:'demo',HARNESS_DATA_DIR:join(dir,'data')},timeout:30000,
  }).catch(async error=>{await timings();throw error;});
  try {
  const launch=Date.now()-start;
  const tab = await app.firstWindow({timeout:12000});
  tab.setDefaultTimeout(8000);
  await tab.locator('.project-menu summary').first().waitFor();
  assert.equal(new URL(tab.url()).pathname,direct?'/v2/':'/');
  const sidebar=Date.now();
  if(!cycle){
    await tab.locator('.project-menu summary').first().click();
    await tab.locator('[data-reader-new]').first().click();
    const draft=tab.locator('textarea').first();
    await draft.fill('desktop demo');
    await draft.press('Enter');
    selected=await tab.locator('[data-session-id][aria-current=true]').getAttribute('data-session-id');
    await tab.locator('textarea').first().waitFor();
  }else{
    await tab.locator(`[data-session-id="${selected}"][aria-current=true]`).waitFor();
  }
  await tab.locator('.reader-footer textarea').waitFor();
  // During generation the textarea also accepts steering. Wait for normal send mode.
  await tab.locator('.reader-footer #send:not([data-steer])').waitFor();
  const ready=Date.now();
  console.log({cycle,launch,v2Sidebar:sidebar-start,
    [cycle?'restore':'create']:ready-sidebar,ready:ready-start});
  await tab.locator('#model-settings-open').click();
  await tab.locator('#model-settings-dialog[open]').waitFor();
  } finally {
    const child = app.process();
    const timer = setTimeout(()=>{if(child.exitCode===null) child.kill();},10000);
    try {
      await app.close();
      if(child.signalCode) throw Error('Electron did not exit cleanly');
    } finally { clearTimeout(timer); }
    const phases=await timings();
    assert.ok(phases.includes('ready-to-show'));
    assert.deepEqual(phases.filter(name=>name!=='tick'&&name!=='ready-to-show'),['main','ready','directory','created','server','listening','window','did-start-navigation','did-navigate','dom-ready','did-finish-load','loaded','shutdown','stopped']);
  }
}
} finally {
  await rm(dir,{recursive:true,force:true,maxRetries:5});
}
console.log('Windows Electron PASS');
