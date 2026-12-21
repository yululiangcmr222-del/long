import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { MockProvider } from '@long/ai';
import { createChatServer } from '../packages/host/src/chat-server.ts';
import { SessionStore } from '../packages/host/src/chat-store.ts';

const executablePath=[process.env.CHROME_PATH,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p && existsSync(p));
assert.ok(executablePath,'Set CHROME_PATH');
const root=await mkdtemp(join(tmpdir(),'long-menus-'));
const workspace=join(root,'workspace'),dataDir=join(root,'data');
let browser,server;
try {
  await mkdir(workspace);
  const secondary=join(root,'secondary');
  await mkdir(secondary);
  server=createChatServer({dataDir,workspace,restrictedMode:true,mode:'demo',model:'test',provider:new MockProvider([])});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseURL=`http://127.0.0.1:${server.address().port}`;
  const [{id:workspaceId}]=await (await fetch(baseURL+'/api/workspaces')).json().then(body=>body.workspaces);
  const store=new SessionStore(dataDir);
  for(const title of ['菜单键盘测试','右键菜单测试']){
    const record=await store.create(workspaceId,title);
    record.messages=[{role:'user',content:'hello'},{role:'assistant',content:'world',toolCalls:[]}];
    await store.save(record);
  }
  const added=await fetch(baseURL+'/api/workspaces',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path:secondary})});
  assert.ok(added.ok,'the fixture needs a second workspace so project removal is enabled');
  browser=await chromium.launch({executablePath});
  const context=await browser.newContext({baseURL});
  context.setDefaultTimeout(5000);
  const page=await context.newPage();
  const pageErrors=[];page.on('pageerror',error=>pageErrors.push(error));
  await page.goto('/');
  await page.locator('.project-menu').first().waitFor();
  const projectTrigger=page.locator('.project-menu').first();
  const menu=page.locator('[data-slot="dropdown-menu-content"]');
  const menuItems=menu.locator('[data-slot="dropdown-menu-item"]');
  const openMenu=async()=>{await menu.waitFor({state:'visible'});return menuItems;};
  const activeIs=locator=>locator.evaluate(element=>element===document.activeElement);
  const expanded=locator=>locator.getAttribute('aria-expanded');

  assert.equal(await projectTrigger.getAttribute('aria-haspopup'),'menu');
  assert.equal(await expanded(projectTrigger),'false');
  await page.bringToFront();
  projectTrigger.focus();
  await page.waitForTimeout(100);
  await page.keyboard.press('Enter');
  await openMenu();
  assert.equal(await menu.getAttribute('role'),'menu','the popup exposes menu semantics');
  assert.equal(await expanded(projectTrigger),'true');
  assert.ok(await menu.evaluate(element=>element.closest('nav')===null),'the popup must be portaled out of the scrollable sidebar');
  assert.equal(await menuItems.first().getAttribute('role'),'menuitem');
  assert.ok(await menuItems.count()>=2);
  assert.notEqual(await menuItems.first().getAttribute('data-highlighted'),null,'keyboard open highlights the first action');
  await page.waitForFunction(()=>document.activeElement?.getAttribute('role')==='menuitem');
  assert.equal(await activeIs(menuItems.first()),true,'keyboard open moves focus to the first action');
  assert.equal(await projectTrigger.evaluate(el=>getComputedStyle(el.closest('section').querySelector('.workspace-caret')).opacity),'0','an open project menu keeps the chevron hidden');
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(()=>document.querySelectorAll('[role="menuitem"]')[1]?.hasAttribute('data-highlighted'));
  assert.notEqual(await menuItems.nth(1).getAttribute('data-highlighted'),null,'arrow keys move between actions');
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  assert.equal(await expanded(projectTrigger),'false');
  assert.equal(await activeIs(projectTrigger),true,'closing the project menu returns focus to its trigger');

  await projectTrigger.click();
  await openMenu();
  await page.mouse.click(1000,300);
  await menu.waitFor({state:'hidden'});
  assert.equal(await expanded(projectTrigger),'false','the composite menu closes on an outside click');

  const rows=page.locator('[data-session-id]');
  const firstRow=rows.filter({hasText:'菜单键盘测试'});
  await firstRow.click();
  const sessionTrigger=page.locator('.session.active [data-row-actions]');
  await sessionTrigger.waitFor();
  assert.equal(await sessionTrigger.getAttribute('aria-haspopup'),'menu');
  assert.equal(await expanded(sessionTrigger),'false');
  await sessionTrigger.focus();
  await page.keyboard.press('Enter');
  await openMenu();
  assert.equal(await expanded(sessionTrigger),'true');
  assert.equal(await menuItems.count(),4);
  assert.ok(await menuItems.filter({hasText:'重命名'}).count()===1);
  await page.waitForFunction(()=>document.activeElement?.getAttribute('role')==='menuitem');
  assert.equal(await activeIs(menuItems.first()),true,'keyboard open focuses the first session action');
  assert.equal(await page.locator('.session.active .session-time').evaluate(el=>getComputedStyle(el).display),'none','an open session menu hides the row timestamp');
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  assert.equal(await expanded(sessionTrigger),'false');
  assert.equal(await activeIs(sessionTrigger),true,'closing the session menu returns focus to its trigger');

  const secondRow=rows.filter({hasText:'右键菜单测试'});
  await secondRow.click({button:'right'});
  await openMenu();
  const secondTrigger=page.locator(`[data-row-actions="${await secondRow.getAttribute('data-session-id')}"]`);
  assert.equal(await expanded(secondTrigger),'true','right-click opens the controlled session menu');
  const box=await menu.boundingBox();
  assert.ok(box && box.x>=0 && box.y>=0 && box.x+box.width<=1280 && box.y+box.height<=720,'the context menu stays inside the viewport');
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  assert.equal(await expanded(secondTrigger),'false');
  assert.equal(await activeIs(secondTrigger),true,'dismissing a right-click menu restores focus to the row action');

  for(let i=0;i<14;i++){
    const created=await fetch(baseURL+'/api/sessions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({workspaceId})});
    assert.ok(created.ok);
  }
  await page.setViewportSize({width:1280,height:360});
  await page.reload();
  await page.locator('.project-menu').first().waitFor();
  const lastRow=page.locator('[data-session-id]').last();
  await lastRow.scrollIntoViewIfNeeded();
  await lastRow.click({button:'right'});
  await openMenu();
  const lastTrigger=page.locator(`[data-row-actions="${await lastRow.getAttribute('data-session-id')}"]`);
  const anchorBox=await lastTrigger.boundingBox(),menuBox=await menu.boundingBox();
  assert.ok(anchorBox && menuBox);
  assert.ok(menuBox.y+menuBox.height<=anchorBox.y+1,'near the viewport bottom the menu flips above its trigger');
  assert.ok(menuBox.y>=0 && menuBox.y+menuBox.height<=360,'the flipped menu remains inside the viewport');
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  assert.deepEqual(pageErrors.map(String),[]);
  console.log('Web Base UI project/session menus PASS');
} finally {
  await browser?.close();
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
