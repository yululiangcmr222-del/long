import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {createChatServer} from '../packages/host/src/chat-server.ts';

const executablePath=[process.env.CHROME_PATH,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p && existsSync(p));
assert.ok(executablePath,'Set CHROME_PATH');
const root=await mkdtemp(join(tmpdir(),'long-settings-'));
const workspace=join(root,'project'), repo=join(root,'repo');
let browser,server;
try {
  for(const k of Object.keys(process.env))if(/^(GIT_|OPENAI_|DEEPSEEK_|HARNESS_)/i.test(k))delete process.env[k];
  process.env.HARNESS_SKILLS_DIR=join(root,'skills');
  process.env.OPENAI_BASE_URL='http://127.0.0.1:1/v1';
  await mkdir(workspace);
  await writeFile(join(workspace,'mention sample.ts'),'export {};');
  // Install a realistically sized list so the add and detail panels start
  // below the fold, as they do for users with many installed skills.
  for(const name of ['sample',...Array.from({length:24},(_,index)=>`extra-${index+1}`)]){
    const skill=join(repo,'skills',name);
    await mkdir(skill,{recursive:true});
    await writeFile(join(skill,'SKILL.md'),`---\nname: ${name}\ndescription: Local test ${name}\n---\nSample instructions for ${name}.\n`);
  }
  // Restrict the fixture process to local transport; no network clones.
  Object.assign(process.env,{GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:`url.${pathToFileURL(repo).href}.insteadOf`,GIT_CONFIG_VALUE_0:'https://github.com/fixture/sample.git'});
  const git=(...args)=>execFileSync('git',['-C',repo,...args]);
  git('init','-q');git('add','skills');git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','seed');
  server=createChatServer({dataDir:join(root,'data'),workspace,model:'seed',restrictedMode:false,allowShell:false});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseURL=`http://127.0.0.1:${server.address().port}`;
  browser=await chromium.launch({executablePath});
  const context=await browser.newContext({baseURL});
  context.setDefaultTimeout(6000);
  const page=await context.newPage(),peer=await context.newPage();
  await page.goto('/');
  await page.locator('#home-workspace-menu').waitFor();
  assert.equal(await page.locator('.project-menu').count(),1);
  assert.equal(await page.locator('.reader-home + .composer,.messages:has(.reader-home) + .composer').count(),1,'home can compose before session creation');
  await page.locator('#home-workspace-menu summary').click();
  await page.fill('#home-workspace-search','project');
  await page.locator('.home-workspace-list button').first().click();
  assert.equal(await page.locator('[data-session-id]').count(),0);
  const submitFixture=async()=>{
    await page.locator('#home-workspace-menu').waitFor();
    await page.route('**/api/chat',r=>r.fulfill({status:503,json:{error:'fixture'}}),{times:1});
    await page.fill('textarea','fixture');
    const failed=page.waitForResponse(r=>r.url().endsWith('/api/chat')&&r.status()===503);
    await page.locator('textarea').press('Enter');
    await failed;
    await page.locator('.reader-footer [role=alert]').first().waitFor();
    await page.fill('textarea','');
  };
  const createEmpty=async()=>{await page.click('.project-menu');await page.click('[data-reader-new]');await submitFixture();};
  await createEmpty();
  await page.waitForSelector('.session.active');
  await peer.goto('/');await peer.click('[data-session-id]');
  await peer.fill('.reader-footer textarea','peer draft');
  const selected=await page.locator('[data-session-id]').getAttribute('data-session-id');
  await page.reload();
  const row=page.locator(`[data-session-id="${selected}"][aria-current=true]`);
  await row.waitFor();
  await page.locator('.session.active [data-row-actions]').click();
  await page.locator('[data-menu-restore]').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.reader-info [data-reader-delete]').count(),0);
  const toggle=page.locator('[data-workspace-toggle]');
  await toggle.click();
  await row.waitFor({state:'hidden'});
  await page.reload();
  await page.locator('.reader-footer textarea').waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'),'false','folded workspace survives reload');
  const search=page.locator('nav input[type=search]');
  await search.fill((await page.locator('.reader-info strong').innerText()).slice(0,1));
  await row.waitFor();
  await search.fill('');
  await row.waitFor({state:'hidden'});
  await toggle.click();
  await row.waitFor();
  const editor=page.locator('.reader-footer textarea');
  const pendingLookup=page.waitForRequest(r=>r.url().includes('/workspace-files?'));
  let releaseLookup;
  const holdLookup=new Promise(resolve=>{releaseLookup=resolve;});
  await page.route('**/api/workspace-files?*',async route=>{await holdLookup;await route.abort().catch(()=>{});},{times:1});
  await editor.fill('@stale');
  const lookup=await pendingLookup;
  const aborted=page.waitForEvent('requestfailed',{predicate:r=>r===lookup,timeout:2000});
  await editor.fill('@mention');
  try {await aborted;} finally {releaseLookup();}
  await page.locator('.file-mentions button').filter({hasText:'mention sample.ts'}).waitFor();
  await editor.press('Enter');
  assert.equal(await editor.inputValue(),'@"mention sample.ts" ');
  await editor.fill('');
  const open=async()=>{await page.click('#model-settings-open');await page.waitForSelector('#provider-add:enabled');};
  const save=async()=>{await page.click('#model-settings-save');await page.waitForSelector('#model-settings-dialog',{state:'hidden'});};
  const config=async()=>await (await context.request.get('/api/model-settings')).json();
  const entry=text=>page.locator('#settings-provider-list button').filter({hasText:text});
  await open();
  assert.equal(await page.locator('.settings-provider-toggle[aria-expanded="true"]').count(),0,'providers start collapsed');
  await page.click('#provider-add');
  await page.fill('#settings-provider-name','Local fixture');
  await page.fill('#settings-base-url','http://127.0.0.1:1/v1');
  await page.click('#model-add');await page.fill('#settings-model-id','fixture-model');
  const providerGroup=name=>page.locator('.settings-provider-group').filter({has:page.locator('.settings-provider-entry',{hasText:name})});
  assert.equal(await providerGroup('Local fixture').locator('.settings-provider-toggle').getAttribute('aria-expanded'),'true','adding a model reveals its provider');
  assert.equal(await entry('fixture-model').isVisible(),true,'the newly added model is shown in the expanded provider');
  await page.route('**/api/model-settings',route=>route.fulfill({status:409,json:{error:'Fixture conflict'}}),{times:1});
  await page.click('#model-settings-save');
  await page.locator('#model-settings-error',{hasText:'Fixture conflict'}).waitFor();
  assert.equal(await page.inputValue('#settings-model-id'),'fixture-model');
  assert.equal((await config()).providers.length,1);
  await save();
  assert.equal((await config()).providers.at(-1).models[0].id,'fixture-model');
  const openSelector=async p=>{
    await p.locator('[data-slot="model-selector-trigger"]').click();
    await p.locator('[data-slot="model-selector-item"]').first().waitFor();
  };
  const modelItem=(p,text)=>p.locator('[data-slot="model-selector-item"]').filter({hasText:text});
  const selectedValue=p=>p.locator('[data-model-selector]').getAttribute('data-value');
  await openSelector(page);
  await modelItem(page,'fixture-model').first().waitFor();
  const model=await modelItem(page,'fixture-model').first().getAttribute('data-value');
  await page.keyboard.press('Escape');
  await openSelector(peer);
  await modelItem(peer,'fixture-model').first().waitFor();
  await peer.keyboard.press('Escape');
  // The popover can close when a background session refresh remounts the
  // composer, so each pick retries until the session update lands.
  const patchSession=()=>page.waitForResponse(r=>r.url().endsWith('/api/sessions/'+selected)&&r.request().method()==='PATCH',{timeout:3000}).catch(()=>null);
  const pickModel=async value=>{
    for(let attempt=0;attempt<4;attempt++){
      const updated=patchSession();
      await openSelector(page);
      await page.locator(`[data-slot="model-selector-item"][data-value="${value}"]`).click().catch(()=>{});
      const response=await updated;
      if(response?.ok()){
        await page.reload();
        await editor.waitFor();
        assert.equal(await selectedValue(page),value);
        return;
      }
    }
    assert.fail(`model ${value} did not apply`);
  };
  const pickEffort=async value=>{
    for(let attempt=0;attempt<4;attempt++){
      const updated=patchSession();
      await openSelector(page);
      await page.locator('[data-effort="'+value+'"]').click().catch(()=>{});
      const response=await updated;
      if(response?.ok()){
        await page.reload();
        await editor.waitFor();
        await openSelector(page);
        assert.equal(await page.locator('[data-effort][data-checked]').getAttribute('data-effort'),value);
        await page.keyboard.press('Escape');
        return;
      }
    }
    assert.fail(`effort ${value} did not apply`);
  };
  const original=await selectedValue(page);
  await pickModel(model);
  await pickEffort('high');
  await pickModel(original);
  console.log('Web keyboard file mention, model and reasoning persistence PASS');
  await open();
  assert.equal(await entry('fixture-model').isVisible(),false,'providers start collapsed again after reopening settings');
  await page.fill('#settings-search','fixture-model');
  await entry('fixture-model').waitFor({state:'visible'});
  assert.equal(await providerGroup('Local fixture').locator('.settings-provider-toggle').isDisabled(),true,'filtering temporarily expands matches and locks manual disclosure');
  await page.fill('#settings-search','');
  await entry('fixture-model').waitFor({state:'hidden'});
  await providerGroup('Local fixture').locator('.settings-provider-toggle').click();
  await entry('fixture-model').click();await page.fill('#settings-model-name','Updated');await save();
  assert.equal((await config()).providers.at(-1).models[0].name,'Updated');
  await openSelector(peer);
  const renamed=peer.locator('[data-slot="model-selector-item"]',{hasText:'Updated'});
  await renamed.waitFor({state:'attached'});
  assert.match(await renamed.getAttribute('data-value'),/\/fixture-model$/);
  await peer.keyboard.press('Escape');
  await open();
  await providerGroup('Local fixture').locator('.settings-provider-toggle').click();
  await entry('Updated').click();await page.click('#model-delete');
  page.once('dialog',d=>d.accept());await page.click('#provider-delete');await save();
  assert.equal((await config()).providers.length,1);
  await openSelector(peer);
  await renamed.waitFor({state:'detached'});
  await peer.keyboard.press('Escape');
  assert.equal(await peer.inputValue('textarea'),'peer draft');
  console.log('Web settings failure, retry, edit, delete and peer catalog PASS');
  await open();await page.click('#skills-settings-open');
  await page.click('#skills-repo-tab');await page.fill('#skills-source','fixture/sample');
  const mutate=async control=>{
    const response=page.waitForResponse(r=>r.url().includes('/api/skills?') && r.request().method()==='POST');
    await control.click();
    const res=await response;
    assert.ok(res.ok(),res.ok()?'':(await res.json()).error);
    await page.waitForSelector('#skills-dialog:not([aria-busy])');
  };
  await mutate(page.locator('#skills-install'));
  const heading=page.locator('.skills-group-heading');
  assert.equal(await heading.getAttribute('aria-expanded'),'false','installed packages start collapsed');
  assert.equal(await page.locator('.skills-list-item').first().isVisible(),false,'collapsed packages hide their skills');
  // Focus is drawn once around the composed search control, not as a second
  // rectangular ring on the native input inside it.
  await page.locator('#settings-search').focus();
  const searchStyle=await page.evaluate(()=>{
    const input=document.querySelector('#settings-search');
    const control=input.closest('.settings-rail-search');
    const visibleShadow=node=>{const shadow=getComputedStyle(node).boxShadow;return shadow!=='none'&&[...shadow.matchAll(/(\d+(?:\.\d+)?)px/g)].some(match=>Number(match[1])>0);};
    return {inputShadow:visibleShadow(input),controlShadow:visibleShadow(control)};
  });
  assert.equal(searchStyle.inputShadow,false,'search input must not draw its own focus ring');
  assert.equal(searchStyle.controlShadow,true,'the composed search control must show focus');
  // Package headings use the default Button variant, whose primary hover
  // background makes the dark label unreadable unless explicitly overridden.
  await heading.hover();
  assert.ok((await heading.getAttribute('class')).includes('hover:bg-muted'));
  assert.ok(!(await heading.getAttribute('class')).includes('hover:bg-primary/80'),'package hover must not use the primary button colour');
  await heading.click();
  await page.waitForFunction(()=>document.querySelector('.skills-group-heading')?.getAttribute('aria-expanded')==='true');
  const layout=await page.evaluate(()=>{
    const list=document.querySelector('#skills-list');
    const toggle=document.querySelector('.skills-group-switch');
    const row=document.querySelector('.skills-list-item');
    const heading=document.querySelector('.skills-group-heading');
    const general=document.querySelector('#settings-general-tab');
    return {
      listWidth:[list.clientWidth,list.scrollWidth],
      toggleText:(toggle?.textContent??'').trim(),
      toggleWidth:[toggle.clientWidth,toggle.scrollWidth],
      rowHeight:[row.clientHeight,row.scrollHeight],
      headingJustify:getComputedStyle(heading).justifyContent,
      generalJustify:getComputedStyle(general).justifyContent,
    };
  });
  assert.ok(layout.listWidth[1]<=layout.listWidth[0]+1,'skill list must not scroll horizontally');
  assert.equal(layout.toggleText,'','package switch must not render its label inside the track');
  assert.ok(layout.toggleWidth[1]<=layout.toggleWidth[0]+1,'package switch must not overflow');
  assert.ok(layout.rowHeight[0]>0,'expanded skills must be visible');
  assert.ok(layout.rowHeight[1]<=layout.rowHeight[0]+1,'skill rows must not clip their content');
  assert.match(layout.headingJustify,/start$/,'package heading must be left aligned');
  assert.match(layout.generalJustify,/start$/,'rail labels must be left aligned');
  // The add button used to be a no-op whenever the add panel was already the
  // selected view. It must reveal the panel and focus the search field.
  await page.click('#skills-search-tab');
  await page.waitForFunction(()=>document.activeElement?.id==='skills-query');
  await page.evaluate(()=>{document.querySelector('#skills-dialog > div').scrollTop=0;});
  await page.locator('#skills-add').focus();
  assert.equal(await page.locator('#skills-add-panel').evaluate(el=>{
    const scroller=document.querySelector('#skills-dialog > div').getBoundingClientRect(), panel=el.getBoundingClientRect();
    return panel.top>=scroller.top-1&&panel.bottom<=scroller.bottom+1;
  }),false,'fixture must start with the add panel below the fold');
  await page.click('#skills-add');
  await page.waitForFunction(()=>{
    const scroller=document.querySelector('#skills-dialog > div').getBoundingClientRect();
    const panel=document.querySelector('#skills-add-panel').getBoundingClientRect();
    return document.activeElement?.id==='skills-query'&&panel.top>=scroller.top-1&&panel.bottom<=scroller.bottom+1;
  });
  const item=page.locator('.skills-list-item',{hasText:'sample'});
  await item.click();
  await page.waitForFunction(()=>{
    const scroller=document.querySelector('#skills-dialog > div').getBoundingClientRect();
    const panel=document.querySelector('#skills-detail-panel').getBoundingClientRect();
    return document.activeElement?.id==='skills-detail-title'&&panel.top>=scroller.top-1&&panel.bottom<=scroller.bottom+1;
  });
  for(const enabled of ['false','true']){
    await mutate(page.locator('#skills-toggle'));
    assert.equal(await item.getAttribute('data-enabled'),enabled);
  }
  const buttons=page.locator('#skills-packages button');
  await mutate(buttons.first());
  page.once('dialog',d=>d.accept());await mutate(buttons.last());
  assert.equal(await item.count(),0);
  console.log('Web offline Skills install, disable, enable, update and remove PASS');
  await page.click('#settings-general-tab');
  await page.click('#ui-locale');
  await page.locator('[data-slot="select-content"]').waitFor();
  assert.ok(await page.evaluate(()=>{
    const popup=document.querySelector('[data-slot="select-content"]');
    const dialog=document.querySelector('#model-settings-dialog');
    const rect=popup?.getBoundingClientRect();
    const top=rect?document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2):null;
    return !!popup && !!dialog?.contains(popup) && !!top && popup.contains(top);
  }),'select popups must be mounted above the modal dialog');
  await page.locator('[data-slot="select-item"][data-value="en"]').click();
  await page.waitForFunction(()=>document.querySelector('#ui-locale')?.textContent?.includes('English'));
  await page.click('#ui-locale');
  await page.locator('[data-slot="select-item"][data-value="zh-CN"]').click();
  await page.waitForFunction(()=>document.querySelector('#ui-locale')?.textContent?.includes('中文'));
  console.log('Web language select opens above dialog and applies PASS');
  await page.setViewportSize({width:390,height:844});
  await page.click('#skills-settings-open');
  await page.waitForFunction(()=>!document.querySelector('#skills-dialog')?.hasAttribute('aria-busy'));
  const mobileLayout=await page.evaluate(()=>{
    const dialog=document.querySelector('#model-settings-dialog').getBoundingClientRect();
    const rail=document.querySelector('.settings-rail').getBoundingClientRect();
    const main=document.querySelector('#skills-dialog').getBoundingClientRect();
    return {stacked:rail.bottom<=main.top+1,ratio:main.width/dialog.width,overflow:document.documentElement.scrollWidth-innerWidth};
  });
  assert.ok(mobileLayout.stacked,'narrow settings must stack navigation above content');
  assert.ok(mobileLayout.ratio>0.8,'narrow settings content must use the dialog width');
  assert.ok(mobileLayout.overflow<=0,'narrow settings must not widen the page');
  console.log('Web narrow settings layout PASS');
  // Short, wide windows must keep the model list usable by scrolling the rail
  // instead of letting its flex child collapse to zero height.
  await page.setViewportSize({width:740,height:360});
  await page.click('#settings-default-open');
  const shortLayout=await page.evaluate(()=>{
    const rail=document.querySelector('.settings-rail');
    const list=document.querySelector('#settings-provider-list');
    return {listHeight:list.clientHeight,railOverflow:getComputedStyle(rail).overflowY,railScrollable:rail.scrollHeight>rail.clientHeight};
  });
  assert.ok(shortLayout.listHeight>=100,'short windows must keep the provider list visible');
  assert.equal(shortLayout.railOverflow,'auto','the rail must be scrollable when its contents no longer fit');
  assert.equal(shortLayout.railScrollable,true);
  await page.locator('.settings-rail').evaluate(el=>{el.scrollTop=el.scrollHeight;});
  assert.equal(await page.locator('#skills-settings-open').isVisible(),true,'the settings rail can reach its bottom entries in a short window');
  console.log('Web short window rail layout PASS');
  await page.setViewportSize({width:1280,height:720});
  await page.keyboard.press('Escape');
  await createEmpty();
  await page.locator(`[data-session-id][aria-current=true]:not([data-session-id="${selected}"])`).waitFor();
  const second=await page.locator('[data-session-id][aria-current=true]').getAttribute('data-session-id');
  await peer.locator(`[data-session-id="${second}"]`).click();
  await peer.locator('textarea').waitFor();
  page.once('dialog',d=>d.accept());
  const remove=async()=>{
    await page.locator('.session.active [data-row-actions]').click();
    await page.click('[data-reader-delete]');
    await page.locator('#home-workspace-menu').waitFor();
  };
  await remove();
  await peer.locator(`[data-session-id="${second}"]`).waitFor({state:'detached'});
  await peer.locator('#home-workspace-menu').waitFor();
  await peer.locator(`[data-session-id="${selected}"]`).click();
  assert.equal(await peer.inputValue('textarea'),'peer draft');
  console.log('Web remote deletion and draft isolation PASS');
  const other=join(root,'secondary');
  await mkdir(other);
  await page.click('[data-add-project]');
  await page.waitForSelector('#folder-current:not(:empty)');
  await page.fill('.folder-address input',other);
  await page.click('.folder-address button');
  await page.waitForFunction(path=>document.querySelector('#folder-current')?.textContent===path,other);
  await page.click('#folder-dialog .folder-footer button');
  const section=page.locator('.reader > nav section').filter({hasText:'secondary'});
  await section.locator('.project-menu').click();
  await page.locator('[data-reader-new]').click();
  await submitFixture();
  await section.locator('[aria-current=true]').waitFor();
  await page.locator('textarea').waitFor();
  page.once('dialog',d=>d.accept());
  await remove();
  await page.reload();
  await section.waitFor();
  await page.keyboard.press('Alt+n');
  await page.locator('#home-workspace-name',{hasText:'secondary'}).waitFor();
  let chats=0;
  await page.route('**/api/chat',r=>{chats++;return r.fulfill({status:503,json:{error:'fixture'}});});
  await page.fill('textarea','first draft');
  await page.locator('textarea').press('Enter');
  await section.locator('[aria-current=true]').waitFor();
  await page.waitForFunction(()=>document.querySelector('textarea')?.value==='first draft');
  assert.equal(chats,1);
  await page.locator('textarea').waitFor();
  page.once('dialog',d=>d.accept());
  await remove();
  page.once('dialog',d=>d.accept());
  await section.locator('.project-menu').click();
  await page.locator('[data-remove-project]').click();
  await section.waitFor({state:'detached'});
  await page.keyboard.press('Alt+n');
  await page.locator('#home-workspace-name',{hasText:'project'}).waitFor();
  console.log('Workspace add, reload, Alt+N and removal fallback PASS');
} finally {
  await browser?.close();
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
