import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { MockProvider, textTurn } from '@long/ai';
import { createChatServer } from '../packages/host/src/chat-server.ts';
import { SessionStore } from '../packages/host/src/chat-store.ts';

const executablePath=[process.env.CHROME_PATH,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p && existsSync(p));
assert.ok(executablePath,'Set CHROME_PATH');
const root=await mkdtemp(join(tmpdir(),'long-v2-projects-'));
const workspace=join(root,'project'), dataDir=join(root,'data');
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
const git=(...args)=>execFileSync('git',['-C',workspace,...args],{env,encoding:'utf8'});
let browser,server;
try {
  await mkdir(workspace);
  git('init','-q','-b','main');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','seed','--allow-empty');
  server=createChatServer({dataDir,workspace,restrictedMode:false,allowShell:true,mode:'demo',model:'test',provider:new MockProvider([textTurn('Generated topic')])});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseURL=`http://127.0.0.1:${server.address().port}`;
  const [project]=(await (await fetch(baseURL+'/api/workspaces')).json()).workspaces;
  const store=new SessionStore(dataDir);
  const session=await store.create(project.id,'Fixture');
  session.messages=[{role:'user',content:'Sample question'}];
  await store.save(session);
  browser=await chromium.launch({executablePath});
  const context=await browser.newContext({baseURL});
  const tab=await context.newPage(),peer=await context.newPage();
  const row=`[data-session-id="${session.id}"]`;
  for(const page of [tab,peer]){
    page.setDefaultTimeout(6000);
    await page.goto('/v2/');
    await page.locator(row).click();
    await page.locator('.reader-info strong').filter({hasText:'Fixture'}).waitFor();
  }
  const posts=[];
  tab.on('request',r=>{if(r.method()==='POST')posts.push(r);});
  await tab.locator(row).click({button:'right'});
  await tab.locator('[data-generate-title]').click();
  for(const page of [tab,peer]){
    await page.locator('.reader-info strong').filter({hasText:'Generated topic'}).waitFor();
    await page.locator(row).filter({hasText:'Generated topic'}).waitFor();
  }
  assert.equal(posts.filter(p=>p.url().endsWith('/generate-title')).length,1);
  await peer.close();
  console.log('V2 title and peer PASS');
  const open=async()=>{await tab.locator('.project-menu summary').first().click();await tab.locator(`[data-trees="${project.id}"]`).click();};
  const dialog=tab.locator('dialog[open]');
  const main=dialog.locator('[data-branch="main"]');
  const feature=dialog.locator('[data-branch="feature"]');
  await open();
  await main.locator('[data-current=true]').waitFor();
  assert.equal(await main.locator('[data-remove]').count(),0);
  await dialog.locator('[name=branch]').fill('feature');
  await dialog.locator('[name=branch]').press('Enter');
  await dialog.waitFor({state:'hidden',timeout:15000});
  const path=join(workspace+'-worktrees','feature');
  assert.ok(existsSync(path));
  await tab.locator('[data-session-id][aria-current=true]').filter({hasNotText:'Generated topic'}).waitFor();
  await open();
  await feature.locator('[data-current=true]').waitFor();
  assert.equal(await tab.locator('.workspace-group').count(),1,'group linked checkouts under one project');
  await main.locator('[data-select]').click();
  await dialog.waitFor({state:'hidden'});
  await tab.locator(row).click();
  git('worktree','lock',path);
  await open();
  await feature.locator('[data-locked=true]').waitFor();
  assert.equal(await feature.locator('[data-remove]').count(),0);
  await tab.keyboard.press('Escape');
  git('worktree','unlock',path);
  const local=join(path,'changes.txt');
  await writeFile(local,'preserve');
  await open();
  const remove=feature.locator('[data-remove]');
  const actions=()=>posts.filter(r=>r.url().includes('/api/worktrees?')).map(r=>r.postDataJSON());
  tab.once('dialog',d=>d.dismiss());
  await remove.click();
  assert.deepEqual(actions().map(a=>a.action),['create','select']);
  for(const force of [false,true]){
    let confirmations=0;
    const answer=d=>++confirmations===1 || force ? d.accept():d.dismiss();
    tab.on('dialog',answer);
    await remove.click();
    if(force)await dialog.waitFor({state:'hidden',timeout:15000});
    else await dialog.locator('[role=alert]').waitFor({timeout:15000});
    tab.off('dialog',answer);
    assert.equal(confirmations,2);
    if(!force)assert.equal(await readFile(local,'utf8'),'preserve');
  }
  assert.equal(existsSync(path),false);
  assert.deepEqual(actions().slice(2).map(a=>!!a.force),[false,false,true]);
  assert.equal(new Set(actions().slice(2).map(a=>a.checkoutId)).size,1);
  git('show-ref','--verify','refs/heads/feature');
  console.log('V2 Git lifecycle, locked/dirty protection and branch retention PASS');
} finally {
  await browser?.close();
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
