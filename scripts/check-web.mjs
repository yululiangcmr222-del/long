import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, mkdir, rename, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { MockProvider, textTurn } from '@long/ai';
import { createChatServer } from '../packages/host/src/chat-server.ts';
import { SessionStore } from '../packages/host/src/chat-store.ts';

const executablePath = [process.env.CHROME_PATH, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/google-chrome','/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));
assert.ok(executablePath, 'Set CHROME_PATH to Chrome or Edge');
const dataDir = await mkdtemp(join(tmpdir(), 'long-'));
class SlowProvider extends MockProvider {
  async *stream(request) {
    const input = request.messages.findLast(m => m.role === 'user').content;
    if(input==='provider error test')throw Error('Provider rejected this request');
    if(input==='alpha')yield {type:'text-delta',text:'```js\nconst alphaCode = 7;\n```\n'};
    for (let i=0; i<(input==='alpha'?120:input==='remote stop'?110:50) && !request.signal?.aborted; i++) {
      yield {type:'text-delta',text:`${input}-${i}\n`};
      await new Promise(resolve => setTimeout(resolve,40));
    }
    yield* textTurn('finished');
  }
}
const server = createChatServer({ dataDir, workspace: dataDir, restrictedMode:true,
  provider:new SlowProvider([]), mode:'demo', model:'test' });
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const {workspaces} = await (await fetch(baseURL+'/api/workspaces')).json();
  const store = new SessionStore(dataDir);
  async function seed(title, messages, archived = false) {
    const record = await store.create(workspaces[0].id, title);
    record.messages = messages;
    if (archived) record.archivedAt = new Date().toISOString();
    await store.save(record);
    return record.id;
  }
  const turns = n => Array.from({length:n}, (_,i) => [
    {role:'user',content:`Question ${i}`},
    {role:'assistant',toolCalls:[],content:`## Answer ${i}\n\n` + 'One **two** three.\n\n'.repeat(4)},
  ]).flat();
  const archived = await seed('Archived', [...turns(21), {role:'user',internal:true,content:'INTERNAL'},
    {role:'assistant',content:'',toolCalls:[{id:'a',name:'read',arguments:{path:'fixture/sample.ts'}}]},
    {role:'tool',toolCallId:'a',content:'RESULT'},
    {role:'assistant',content:'',toolCalls:[{id:'b',name:'edit',arguments:{path:'fixture/edit.ts',edits:[]}}]},
    {role:'tool',toolCallId:'b',content:JSON.stringify({diff:{rows:[{kind:'change',oldLine:1,newLine:1,oldText:'before',newText:'after'}],truncated:false}})}], true);
  const paged = await seed('Paged', turns(81));
  const limit=await seed('Limit', [{role:'user',content:'go'},{role:'assistant',content:'partial',toolCalls:[{id:'old',name:'read'},{id:'missing',name:'read'}]},{role:'tool',toolCallId:'old',content:'raw',displayContent:'visible fixture',durationMs:72000}]);
  const record=await store.get(limit);
  record.runs=[{messageIndex:1,model:'test',steps:5,durationMs:72000,finishReason:'max-steps',usage:{inputTokens:5,outputTokens:10,totalTokens:15}}];await store.save(record);
  const empty = await seed('Empty', []);
  browser = await chromium.launch({executablePath});
  const page = await browser.newPage({baseURL});
  page.setDefaultTimeout(4000);
  const offlineId=await seed('Connection test',[]);
  const offlineInput=page.locator('.reader-footer textarea');
  await page.goto('/');
  await page.locator(`[data-session-id="${offlineId}"]`).click();
  await offlineInput.fill('provider error test');
  await offlineInput.press('Enter');
  const runError=page.locator('.messages .run-error');
  await runError.waitFor();
  assert.equal(await runError.getAttribute('data-slot'),'error-state');
  assert.equal(await runError.getAttribute('role'),'alert');
  assert.equal(await runError.locator('svg').count(),1,'official error banner includes its alert icon');
  assert.equal(await runError.locator('summary, button').count(),0,'no disclosure or unsupported retry action');
  assert.match(await runError.textContent(),/Provider rejected this request/);
  assert.equal(await page.locator('.composer-notice').count(),0,'saved run errors must not repeat above the composer');
  await page.reload();
  await runError.waitFor();
  assert.match(await runError.textContent(),/Provider rejected this request/);
  const delayed=page.waitForRequest('**/api/chat');
  let failSend;
  const waitSend=new Promise(resolve=>{failSend=resolve;});
  await page.route('**/api/chat',async route=>{await waitSend;await route.fulfill({status:409,json:{error:'held-send'}});},{times:1});
  await offlineInput.fill('original');await offlineInput.press('Enter');await delayed;
  await offlineInput.fill('edited');await offlineInput.fill('');failSend();
  await page.getByText('held-send').waitFor();
  assert.equal(await offlineInput.inputValue(),'','intentional clear must survive failed send');
  await offlineInput.fill('offline draft');
  let chatPosts=0;
  const countPost=req=>{if(req.url==='/api/chat')chatPosts++;};
  server.on('request',countPost);
  await page.context().setOffline(true);
  const failedRead=page.waitForEvent('requestfailed',r=>r.url().includes(`/api/sessions/${offlineId}?`));
  await offlineInput.press('Enter');
  await failedRead;
  const onlineRead=page.waitForResponse(r=>r.url().includes(`/api/sessions/${offlineId}?`),{timeout:2500});
  await page.context().setOffline(false);
  await onlineRead;
  assert.equal(await offlineInput.inputValue(),'offline draft');
  assert.equal(chatPosts,0);
  await offlineInput.fill('cut during stream');
  let streamSocket;
  server.once('request',function capture(req){
    if(req.url==='/api/chat')streamSocket=req.socket;
    else server.once('request',capture);
  });
  await offlineInput.press('Enter');
  await page.locator('[data-phase=replying]').waitFor();
  await offlineInput.fill('next draft');
  streamSocket.destroy();
  await page.locator('.reader-footer [role=alert]').first().waitFor();
  await page.locator('[data-live]').waitFor({state:'hidden',timeout:8000});
  assert.equal(await offlineInput.inputValue(),'next draft');
  assert.equal(chatPosts,1);
  server.off('request',countPost);
  console.log('Offline draft and disconnected HTTP stream without replay PASS');
  const writes = [];
  page.on('request', r => { if (r.method() !== 'GET') writes.push(r.method()); });
  page.on('pageerror', e => console.error(e.message));
  await page.goto('/?scrollDebug=1');
  const select = async id => {
    const archive=page.locator('#archived-sessions');
    if((await archive.getAttribute('aria-pressed')==='true')!==(id===archived))await archive.click();
    await page.locator(`[data-session-id="${id}"]`).click();
  };
  await select(limit);
  await page.locator('[data-slot="tool-run-trigger"]').click();
  const fallbackTriggers=page.locator('[data-slot="tool-fallback-trigger"]');
  await fallbackTriggers.first().waitFor();
  assert.match(await fallbackTriggers.last().innerText(),/读取文件|Reading file/);
  assert.match(await fallbackTriggers.first().innerText(),/读取文件|Reading file/);
  await fallbackTriggers.first().click();await page.getByText('visible fixture',{exact:true}).waitFor();
  const resume=page.locator('[data-resume]');await resume.waitFor();
  await offlineInput.fill('keep draft');
  let resumes=0;const intercept=async route=>{resumes++;assert.notEqual(route.request().postDataJSON().message,'keep draft');await route.fulfill({status:409,json:{error:'fixture'}});};
  await page.route('**/api/chat',intercept);await resume.click();await page.getByText('fixture',{exact:true}).waitFor();
  assert.equal(resumes,1);assert.equal(await offlineInput.inputValue(),'keep draft');await page.unroute('**/api/chat',intercept);
  assert.deepEqual(writes.splice(0),['POST'],'only the explicit resume request');
  await page.evaluate(()=>{
    window.argSerializations=0;
    const stringify=JSON.stringify;
    JSON.stringify=function(value,...rest){
      if(value?.path==='fixture/edit.ts')window.argSerializations++;
      return stringify(value,...rest);
    };
  });
  await select(archived);
  await page.locator('main .msg.user').first().waitFor();
  assert.equal(await page.locator('main .msg.user').count(),20);
  assert.equal(await page.getByText('INTERNAL').count(),0);
  const toolTriggers=page.locator('[data-slot="tool-fallback-trigger"]');
  await toolTriggers.first().waitFor();
  assert.equal(await page.locator('[data-slot="tool-group-trigger"]').count(),0,'activity rows have no group summary');
  assert.match(await toolTriggers.first().innerText(),/fixture\/sample\.ts/);
  await toolTriggers.first().click();
  await page.locator('[data-slot="tool-fallback-result"]').getByText('RESULT',{exact:true}).waitFor();
  await page.locator('[data-slot="tool-fallback-args"]').first().waitFor();
  assert.equal(await page.locator('.tool-trace').count(),1);
  assert.equal(await page.locator('.tool-trace').evaluate(el=>getComputedStyle(el).borderTopWidth),'0px','tool groups must not draw a card border');
  assert.ok(await page.locator('.tool-trace [data-slot="trace-line"] svg').count()>0,'tool rows use compact icon-and-title rows');
  assert.equal(await page.evaluate(()=>window.argSerializations),0,'closed Diff arguments must not serialize');
  await toolTriggers.nth(1).click();
  await page.locator('[data-slot="tool-fallback-args"]').filter({hasText:'fixture/edit.ts'}).waitFor();
  assert.ok(await page.evaluate(()=>window.argSerializations)>0);
  const editCard=page.locator('.tool').filter({has:page.locator('[data-slot="tool-fallback-trigger"]', {hasText:'edit'})});
  const files=page.locator('.messages .file-changes');
  await files.locator('summary').click();
  assert.match(await files.locator('li').innerText(),/fixture\/edit.ts/);
  await select(empty);await page.locator('.reader-footer textarea').waitFor();
  await select(archived);
  await editCard.locator('[data-slot="tool-fallback-args"]').filter({hasText:'fixture/edit.ts'}).waitFor();
  await page.locator(`[data-session-id="${archived}"]`).click({button:'right'});
  await page.locator('[data-slot="dropdown-menu-content"] [data-menu-restore]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-add-project]').click();
  await page.locator('#folder-current').filter({hasText:dataDir}).waitFor();
  await page.keyboard.press('Escape');
  const navToggle=page.locator('[data-toggle-nav]');
  const workbenchToggle=page.locator('[data-workbench-toggle]');
  const topbarBox=await page.locator('.reader-info').boundingBox();
  await navToggle.click();
  await page.locator('.reader > nav').waitFor({state:'hidden'});
  assert.equal(await navToggle.getAttribute('aria-expanded'),'false');
  assert.match(await navToggle.locator('svg').getAttribute('class'),/lucide-panel-left(?:\s|$)/,'sidebar trigger keeps the standard panel-left icon');
  await navToggle.click();
  await page.locator('.reader > nav').waitFor({state:'visible'});
  assert.equal(await navToggle.getAttribute('aria-expanded'),'true');
  const navToggleBox=await navToggle.boundingBox();
  assert.ok(navToggleBox.x<topbarBox.x+56,'sidebar toggle sits at the start of the main topbar');
  assert.equal(await navToggle.evaluate(el=>el.closest('main')!==null),true,'sidebar toggle belongs to the main column');
  assert.match(await workbenchToggle.textContent(),/\S/,'workbench toggle carries an accessible label');
  assert.match(await workbenchToggle.locator('svg').getAttribute('class'),/lucide-files/,'workbench toggle uses an artifacts icon instead of another sidebar glyph');
  assert.equal(await workbenchToggle.getAttribute('aria-expanded'),'false');
  await workbenchToggle.hover();
  const tooltip=page.locator('[data-slot="tooltip-content"][data-open]');
  await tooltip.waitFor();
  assert.match(await tooltip.innerText(),/\S/,'topbar icon buttons explain themselves with a shared tooltip');
  await page.mouse.move(5,300);
  await tooltip.waitFor({state:'hidden'});
  await workbenchToggle.click();
  const workbenchPanel=page.locator('#workbench-panel');
  await workbenchPanel.waitFor();
  assert.equal(await navToggle.getAttribute('aria-expanded'),'true','opening the workbench leaves the sidebar open');
  const workbenchHeaderBox=await workbenchPanel.locator('header').boundingBox();
  assert.ok(navToggleBox.x+navToggleBox.width<=workbenchHeaderBox.x,'sidebar toggle is not placed in the workbench header');
  const artifactCard=workbenchPanel.locator('[data-workbench-path="fixture/edit.ts"]');
  await artifactCard.waitFor();
  await artifactCard.focus();
  await page.keyboard.press('Enter');
  const workbenchBack=workbenchPanel.locator('[data-workbench-back]');
  await workbenchBack.waitFor();
  assert.equal(await workbenchBack.evaluate(el=>el===document.activeElement),true,'opening an artifact moves focus into its detail');
  const detailText=await workbenchPanel.innerText();
  assert.match(detailText,/before/);assert.match(detailText,/after/);
  await page.keyboard.press('Enter');
  await artifactCard.waitFor();
  await page.waitForFunction(()=>document.activeElement?.getAttribute('data-workbench-path')==='fixture/edit.ts');
  await workbenchToggle.click();
  await workbenchPanel.waitFor({state:'hidden'});
  const sizeShift=await page.locator('.messages').evaluate(async el=>{
    const frame=()=>new Promise(r=>requestAnimationFrame(r));
    const rows=el.querySelectorAll('.msg.user');
    el.scrollTop=el.scrollHeight-el.clientHeight-300;
    await frame();await frame();
    const anchor=rows[rows.length-3];
    const before=anchor.getBoundingClientRect().top;
    rows[0].style.paddingTop='150px';
    await frame();await frame();await frame();
    return Math.abs(anchor.getBoundingClientRect().top-before);
  });
  assert.ok(sizeShift<=2,`Dynamic height anchor shift ${sizeShift}`);
  await page.locator('#model-settings-open').click();
  await page.locator('#model-settings-dialog[open]').waitFor();
  await page.locator('#settings-general-tab').click();
  await page.locator('#ui-locale').evaluate(el=>el.click());const localeItem=page.locator('[data-slot="select-item"][data-value="en"]');await localeItem.waitFor({state:'attached'});await localeItem.evaluate(el=>el.click());
  await page.keyboard.press('Escape');
  await page.locator('#model-settings-dialog').waitFor({state:'hidden'});
  await page.getByText('Read only',{exact:true}).waitFor();
  assert.equal(await page.locator('textarea').count(),0);
  await page.locator('[data-archived=true]').waitFor();
  await page.keyboard.press('Control+k');
  assert.equal(await page.locator('nav input:focus').count(),1);
  // Legacy tool records without rawArguments must still yield a budget.
  await page.route('**/sessions/*?*overview=1*',route=>route.fulfill({status:503,json:{}}),{times:1});
  await page.locator('#context-budget[data-reader-overview]').hover();
  await page.locator('#context-budget').click();
  await page.locator('.session-overview [data-retry-budget]').click({timeout:3000});
  await page.locator('.session-overview [data-overview-details-toggle]').waitFor();
  const budgetRefresh=page.waitForResponse(r=>r.url().includes('overview=1') && r.ok(),{timeout:4000});
  await page.evaluate(()=>{const c=new BroadcastChannel('long-model-settings');c.postMessage('changed');c.close();});
  await budgetRefresh;
  await page.locator('.session-overview [data-overview-details-toggle]').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.querySelector('#context-budget')?.getAttribute('aria-label')?.includes('%'));
  assert.match(await page.locator('#context-budget').textContent(),/131/,'budget tooltip carries the token window');
  await page.locator('#context-budget').click();
  const overviewDetails=page.locator('.session-overview [data-overview-details-toggle]');
  await overviewDetails.waitFor();
  assert.equal(await overviewDetails.getAttribute('aria-expanded'),'false');
  assert.equal(await page.locator('.session-overview dl').count(),0);
  await overviewDetails.click();
  await page.locator('.topbar .session-overview dd').first().waitFor();
  assert.equal(await overviewDetails.getAttribute('aria-expanded'),'true');
  assert.equal(await page.locator('.session-overview dl').count(),4);
  assert.equal(await page.locator('.session-overview [data-compact]').count(),0);
  await page.keyboard.press('Escape');
  await page.locator('[data-scroll-diagnostics]').waitFor();
  const download=page.waitForEvent('download');
  await page.locator('[data-scroll-diagnostics] button').last().click();
  const diagnostic=JSON.parse(await readFile(await (await download).path(),'utf8')).events.at(-1);
  assert.ok(diagnostic.cache.recentEntries<=3 && diagnostic.cache.positions<=3);
  assert.ok(diagnostic.cache.recentWireBytes<=6000000 && diagnostic.cache.positionWireBytes<=6000000);
  assert.ok(Object.values(diagnostic.cache).every(Number.isSafeInteger));
  assert.equal(await page.locator('a[href="/legacy/"]').count(),0);
  await page.route(`**/api/sessions/${empty}*`, route => route.fulfill({status:503}),{times:1});
  await select(empty);
  await page.getByRole('button',{name:'Retry'}).click();
  await page.locator('.messages .welcome-copy').waitFor();
  await page.route(`**/api/sessions/${archived}*`, async route => {
    const response = await route.fetch();
    await route.fulfill({response,json:{...await response.json(),activeRun:{runId:'test'}}});
  });
  await select(archived);
  await page.getByText('Run in progress',{exact:false}).waitFor();
  await select(paged);
  const messages=page.locator('.messages');
  await messages.getByText('Question 61',{exact:true}).waitFor();
  const drift = [];
  for (const [direction, first, last] of [
    [-1,41,80],[-1,21,80],[-1,1,60],[-1,0,40],[1,1,60],[1,21,80],
  ]) {
    const anchor = await page.locator('.messages').evaluate((el,dir) => {
      el.scrollTop = dir < 0 ? 0 : el.scrollHeight;
      const rows = el.querySelectorAll('.user');
      const row = rows[dir < 0 ? 0 : rows.length-1];
      return [row.textContent,row.getBoundingClientRect().top];
    },direction);
    await messages.getByText(`Question ${direction < 0 ? first : last}`,{exact:true}).waitFor();
    const after = await messages.getByText(anchor[0],{exact:true}).evaluate(el => el.closest('.user').getBoundingClientRect().top);
    drift.push(Math.abs(after-anchor[1]));
    const visible = await page.locator('.messages .user').allTextContents();
    assert.deepEqual(visible,Array.from({length:last-first+1},(_,i)=>`Question ${first+i}`));
  }
  assert.ok(Math.max(...drift)<=2, `Anchor drift: ${drift}`);
  console.log('Anchor drift px:',drift);
  await page.getByRole('button',{name:'Back to latest'}).click();
  await page.waitForFunction(() => document.querySelectorAll('.messages .user').length === 20);
  assert.deepEqual(writes, []);
  const input = page.locator('.reader textarea');
  const send = page.getByRole('button',{name:'Send',exact:true});
  await input.fill('alpha');
  await send.click();
  await page.locator('[data-live]').getByText(/alpha-2/).waitFor();
  await page.waitForFunction(()=>document.querySelector('[data-live] pre code')?.textContent?.includes('const alphaCode = 7;'));
  assert.equal(await page.locator('[data-slot="model-selector-trigger"][aria-disabled="true"]').count(),1);
  assert.equal(await page.locator('#stop span').count(),1);
  await page.locator('[data-live].msg.assistant .message-copy').waitFor();
  assert.match(await page.locator('[data-live] .throughput-speed').innerText(),/t\/s/);
  const liveCode=page.locator('[data-live] pre code');
  await liveCode.locator('.hljs-keyword').waitFor();
  await page.locator('[data-phase=replying]').waitFor({timeout:1200});
  await page.route('**/api/runs/steering?*',route=>route.fulfill({status:503,json:{error:'Queue read unavailable'}}));
  await input.fill('withdraw this');
  await page.locator('[data-steer]').click();
  const withdraw=page.getByRole('button',{name:'Back to input'});
  await withdraw.waitFor();
  await page.locator('.steering-item [data-withdraw]:enabled').waitFor();
  assert.equal(await page.locator('.steering-item').count(),1);
  const queueLayout=await page.evaluate(()=>{
    const queue=document.querySelector('.steering-queue');
    const composer=document.querySelector('.composer-inner');
    if(!queue||!composer)return null;
    const q=queue.getBoundingClientRect(),c=composer.getBoundingClientRect();
    return {slot:queue.getAttribute('data-slot'),width:[q.width,c.width],center:[(q.left+q.right)/2,(c.left+c.right)/2],left:q.left,right:q.right,viewport:innerWidth,scroll:[queue.clientWidth,queue.scrollWidth]};
  });
  assert.ok(queueLayout,'steering queue and composer must exist');
  assert.equal(queueLayout.slot,'message-queue','steering queue must use the official assistant-ui MessageQueue element');
  assert.ok(queueLayout.width[0]<=queueLayout.width[1]+1,'steering queue must not span the full window');
  assert.ok(Math.abs(queueLayout.center[0]-queueLayout.center[1])<=1,'steering queue must align with the composer column');
  assert.ok(queueLayout.left>=0&&queueLayout.right<=queueLayout.viewport,'steering queue must stay inside the viewport');
  assert.ok(queueLayout.scroll[1]<=queueLayout.scroll[0]+1,'steering queue must not overflow horizontally');
  await input.fill('new draft');
  await withdraw.click();
  await page.waitForFunction(()=>document.querySelector('.reader-footer textarea').value==='new draft\nwithdraw this');
  assert.equal(await page.locator('.steering-queue').count(),0);
  await page.unroute('**/api/runs/steering?*');
  await input.fill('additional instruction');
  const steering=page.waitForResponse(r=>r.url().endsWith('/api/runs/steer'));
  await page.locator('[data-steer]').click();
  assert.ok((await steering).ok());
  await page.waitForFunction(()=>document.querySelector('textarea').value==='');
  await input.fill('draft A');
  const latency = await input.evaluate(async el=>{
    const samples=[];
    for(let i=0;i<20;i++) {
      const start=performance.now();
      document.execCommand('insertText',false,'x');
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      samples.push(performance.now()-start);
    }
    if(!el.value.endsWith('x'.repeat(20))) throw Error('lost input');
    return samples.sort((a,b)=>a-b)[18];
  });
  console.log('Web stream edit → second animation frame P95 ms (20):',latency);
  await input.fill('draft A');
  const readAt = await page.locator('.messages').evaluate(el => el.scrollTop -= 500);
  await page.locator('[data-live]').getByText(/alpha-9/).waitFor();
  assert.ok(Math.abs(await page.locator('.messages').evaluate(el=>el.scrollTop)-readAt)<2);
  await select(empty);
  await input.fill('beta');
  await send.click();
  await page.locator('[data-live]').getByText(/beta-2/).waitFor();
  await page.getByRole('button',{name:'Stop generating',exact:true}).click();
  await select(paged);
  await page.locator('[data-live]').getByText(/alpha-/).waitFor();
  assert.equal(await input.inputValue(),'draft A');
  assert.ok(Math.abs(await page.locator('.messages').evaluate(el=>el.scrollTop)-readAt)<2,'paused reading position restored');
  // Let the run finish while reading the previous revision, then explicitly refresh.
  await page.getByText('History changed. Reload the latest messages.',{exact:true}).waitFor({timeout:15000});
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.locator('.messages').getByText(/additional instruction-0[\s\S]*finished/).waitFor({timeout:4000});
  await page.locator('.messages .steering-note',{hasText:'additional instruction'}).waitFor();
  assert.equal(await page.locator('.messages .steering-note',{hasText:'withdraw this'}).count(),0);
  assert.equal(await page.locator('.messages').getByText(/finished/).count(),2);
  assert.deepEqual(writes,['POST','POST','POST','POST','POST','POST']); // includes queue + explicit withdrawal
  const saved = await (await fetch(`${baseURL}/api/sessions/${empty}`)).json();
  assert.ok(saved.runs.at(-1)?.aborted,'only beta was cancelled');
  await page.locator('#model-settings-open').click();
  await page.locator('#model-settings-dialog[open]').waitFor();
  await page.locator('#skills-settings-open').click();
  await page.locator('#skills-dialog:visible').waitFor();
  await page.locator('#skills-dialog:not([aria-busy])').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#model-settings-dialog').waitFor({state:'hidden'});
  await page.locator('#context-budget').click();
  const compactButton=page.locator('.session-overview [data-compact]:enabled');
  await compactButton.waitFor();
  const calls=[];
  const compactRoute=async route=>{
    calls.push(route.request().postDataJSON());
    await route.fulfill({json:{tokensBefore:900,tokensAfter:200,durationMs:230}});
  };
  await page.route('**/sessions/*/compact',compactRoute);
  const prior=await input.inputValue();
  await page.evaluate(()=>{
    window.compactPeer=new BroadcastChannel('long-session-refresh');
    window.compactUpdates=[];
    window.compactPeer.onmessage=e=>window.compactUpdates.push(e.data);
  });
  await compactButton.click();
  await page.waitForFunction(()=>document.body.innerText.includes('900'));
  assert.equal(await input.inputValue(),prior);
  await input.fill('/compact focus');await input.press('Enter');
  await page.waitForFunction(()=>document.querySelector('.reader-footer textarea').value==='');
  assert.deepEqual(calls,[{},{instructions:'focus'}]);
  assert.deepEqual(await page.evaluate(()=>{window.compactPeer.close();return window.compactUpdates;}),[paged,paged,paged,paged]);
  await page.unroute('**/sessions/*/compact',compactRoute);
  let finishCompact;
  const held=new Promise(resolve=>{finishCompact=resolve;});
  await page.route('**/sessions/*/compact',async route=>{await held;await route.fulfill({json:{tokensBefore:901,tokensAfter:100,durationMs:120}});},{times:1});
  await input.fill('/compact slow');await input.press('Enter');
  await page.locator('#stop').waitFor();
  await input.fill('replacement');await input.fill('/compact slow');
  finishCompact();await page.locator('#stop').waitFor({state:'hidden'});
  assert.equal(await input.inputValue(),'/compact slow','same-text replacement is a new draft');
  await input.fill(prior);
  const map=page.locator('[data-slot="conversation-map"]');
  const jumpTick=map.locator('[data-slot="conversation-map-tick"][aria-label="Question 75"]');
  await jumpTick.waitFor();
  await messages.evaluate(el=>{el.scrollTop=0;});
  await jumpTick.hover();
  await page.locator('[data-base-ui-portal]').getByText('Question 75',{exact:true}).waitFor();
  await jumpTick.click();
  await page.waitForFunction(()=>document.querySelector('[data-slot="conversation-map-tick"][data-active]')?.getAttribute('aria-label')==='Question 75');
  const searchToggle=page.locator('[data-reader-search]');
  await searchToggle.click();
  const searchPanel=page.locator('.reader-results');
  const currentOutline=searchPanel.locator('[aria-current="location"]');
  await currentOutline.waitFor();
  const progress=searchPanel.locator('progress');
  assert.equal(await progress.getAttribute('max'), '83'); // 81 original prompts + alpha and steer
  const turn=await progress.evaluate(el=>el.value);
  const beforeScroll=await currentOutline.textContent();
  await page.locator('.messages').evaluate(el=>{el.scrollTop=el.scrollHeight/2;});
  await page.waitForFunction(before=>{
    const active=document.querySelector('.reader-results [aria-current="location"]');
    return active && active.textContent!==before;
  },beforeScroll);
  assert.notEqual(await progress.evaluate(el=>el.value),turn);
  await page.locator('.reader-results input').press('Escape');
  assert.equal(await searchToggle.evaluate(el=>el===document.activeElement),true);
  await searchToggle.click();
  await searchPanel.locator('input').fill('Question 0');
  await searchPanel.locator('button').filter({hasText:'Question 0'}).first().click();
  await messages.getByText('Question 0',{exact:true}).waitFor();
  await searchToggle.click();
  let searchAttempts=0;
  await page.route('**/sessions/*?*find=retryProbe*',route=>{
    if(!route.request().url().includes('after=0'))return route.fulfill({json:{matches:[{index:0,page:0,text:'first hit'}],next:0}});
    if(!searchAttempts++)return route.fulfill({status:503,json:{}});
    return route.fulfill({json:{matches:[{index:2,page:0,text:'second hit'}]}});
  });
  await page.locator('.reader-results input').fill('retryProbe');
  await searchPanel.getByText('first hit').waitFor();
  await searchPanel.getByText('…',{exact:true}).click();
  await searchPanel.getByRole('button',{name:'Retry'}).click({timeout:2500});
  await searchPanel.getByText('second hit').waitFor();
  assert.equal(await searchPanel.getByText('first hit').count(),1);
  assert.equal(searchAttempts,2);
  await page.locator('.reader-results input').fill('Question 0');
  await page.locator('.reader-results button').filter({hasText:'Question 0'}).first().click();
  await messages.getByText('Question 0',{exact:true}).waitFor();
  assert.equal(await page.locator('[data-scroll-diagnostics]').count(),1);
  await page.keyboard.press('Alt+n');
  await page.locator('#home-workspace-menu').waitFor();
  let releaseCreate;
  const waitCreate=new Promise(resolve=>{releaseCreate=resolve;});
  await page.route('**/api/sessions',async route=>{await waitCreate;await route.continue();},{times:1});
  const creating=page.waitForRequest('**/api/sessions');
  await input.fill('new-home-turn');await input.press('Enter');await creating;
  await input.fill('different');await input.fill('new-home-turn');
  await page.locator(`[data-session-id="${offlineId}"]`).click();
  await page.locator('#home-workspace-menu').waitFor({state:'detached'});
  const homeChat=page.waitForResponse('**/api/chat');releaseCreate();await homeChat;
  assert.equal(await page.locator('[data-session-id][aria-current=true]').getAttribute('data-session-id'),offlineId);
  await page.keyboard.press('Alt+n');await page.locator('#home-workspace-menu').waitFor();
  assert.equal(await input.inputValue(),'new-home-turn');await input.fill('');
  await page.locator('.project-menu').first().click();
  const beforeNew=await page.locator('[data-session-id]').count();
  await page.locator('[data-reader-new]').first().click();
  await page.locator('#home-workspace-menu').waitFor();
  assert.equal(await page.locator('[data-session-id]').count(),beforeNew,'directory New must not create an empty session');
  // The attachment navigation checks below require an existing conversation.
  await select(offlineId);
  const imagePicker=page.locator('.reader-footer input[type=file]');
  const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
  const chooser=page.waitForEvent('filechooser');
  await page.locator('.attachment-trigger').click();
  await page.evaluate(()=>{
    const decode=window.createImageBitmap;
    window.createImageBitmap=async (...args)=>{
      window.createImageBitmap=decode;
      await new Promise(resolve=>{window.releaseDraftImage=resolve;});
      return decode.apply(window,args);
    };
  });
  await imagePicker.setInputFiles({name:'delayed.gif',mimeType:'image/gif',buffer:gif});
  await page.waitForFunction(()=>typeof window.releaseDraftImage==='function');
  await input.fill('edited during preview');
  await page.evaluate(()=>window.releaseDraftImage());
  await page.locator('.attachment-trigger:enabled').waitFor();
  assert.equal(await input.inputValue(),'edited during preview');
  assert.equal(await page.locator('.attachment-tile').count(),0);
  await input.fill('');
  const draftUploads=[];
  const countDraftUpload=request=>{if(request.url().endsWith('/api/uploads'))draftUploads.push(request);};
  page.on('request',countDraftUpload);
  await (await chooser).setFiles({name:'source.gif',mimeType:'image/gif',buffer:gif});
  await page.locator('.attachment-tile').waitFor();
  assert.ok(!(await input.inputValue()).includes('source.gif'),'choosing a file must not modify the editor');

  await page.waitForFunction(()=>document.querySelector('.attachment-tile img')?.src.startsWith('data:image/png;'));
  assert.equal(await page.getByText(/converted to a static first frame/).count(),0,'successful preparation is not an error');
  await page.locator('.attachment-remove').click();
  assert.equal(await page.locator('.attachment-tile[title="source.gif"]').count(),0);
  const broken=Buffer.alloc(13);broken.write('GIF89a');broken.writeUInt16LE(1,6);broken.writeUInt16LE(1,8);
  await imagePicker.setInputFiles({name:'broken.gif',mimeType:'image/gif',buffer:broken});
  await page.getByText(/Could not generate an image preview for broken.gif/).waitFor();
  assert.ok(!(await input.inputValue()).includes('broken.gif'),'failed preview must not modify the editor');
  assert.equal(await page.locator('.attachment-tile').count(),1,'original file remains removable after preview failure');
  await page.locator('.attachment-remove').click();
  assert.equal(draftUploads.length,0,'picking or removing a draft must not upload files');
  page.off('request',countDraftUpload);
  const mislabeled=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=2;return c.toDataURL('image/png').split(',')[1];});
  await imagePicker.setInputFiles({name:'photo.jpeg',mimeType:'image/jpeg',buffer:Buffer.from(mislabeled,'base64')});
  await page.waitForFunction(()=>document.querySelector('.attachment-tile img')?.naturalWidth===2);
  await page.locator('.attachment-remove').click();
  const largeImage=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=4000;canvas.height=1000;
    const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,4000,1000);
    ctx.fillStyle='black';ctx.font='40px sans-serif';ctx.fillText('Large screenshot',100,100);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('.reader-footer input[type=file]').setInputFiles({name:'large.png',mimeType:'image/png',buffer:Buffer.from(largeImage,'base64')});
  await page.waitForFunction(()=>document.querySelector('.attachment-tile img')?.naturalWidth===2000);
  assert.equal(await page.locator('.attachment-tile img').evaluate(img=>img.naturalHeight),500);
  await page.locator('.attachment-remove').click();
  await page.locator('.reader-footer input[type=file]').setInputFiles({name:'demo.png',mimeType:'image/png',buffer:Buffer.from(await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=1;return c.toDataURL('image/png').split(',')[1];}),'base64')});
  await page.locator('.reader-footer img').click();
  await page.locator('dialog[open] img').waitFor();
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:390,height:780});
  await workbenchToggle.click();
  await workbenchPanel.waitFor();
  assert.equal(await workbenchPanel.getAttribute('role'),'dialog','mobile workbench is a modal dialog');
  assert.equal(await workbenchPanel.getAttribute('aria-modal'),'true');
  await page.waitForFunction(()=>document.activeElement?.hasAttribute('data-workbench-close'));
  await page.keyboard.press('Escape');
  await workbenchPanel.waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.activeElement?.hasAttribute('data-workbench-toggle'),'focus returns to the workbench toggle');
  await input.fill('a\nb\nc\nd\ne');
  assert.ok(await input.evaluate(el=>el.clientHeight>75));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await input.fill('');
  await page.setViewportSize({width:1280,height:800});
  await input.evaluate(el=>{
    const dataTransfer=new DataTransfer();
    dataTransfer.items.add(new File(['sample'],'demo.txt',{type:'text/plain'}));
    el.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));
  });
  await page.locator('.attachment-tile[title="demo.txt"]').waitFor();
  assert.ok(!(await input.inputValue()).includes('demo.txt'));
  const uploadId=await page.locator('[data-session-id][aria-current=true]').getAttribute('data-session-id');
  const image=await page.locator('.reader-footer img').getAttribute('src');
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  await page.route('**/api/uploads',async route=>{await hold;await route.fulfill({status:503,json:{error:'Upload unavailable'}});},{times:1});
  const pendingUpload=page.waitForRequest('**/api/uploads');
  await send.click();
  assert.equal((await pendingUpload).postDataJSON().sessionId,uploadId);
  await select(empty);
  await page.locator('.reader-info strong',{hasText:'Empty'}).waitFor();
  assert.equal(await page.locator('.reader-footer img').count(),0);
  await select(uploadId);
  await assert.doesNotReject(()=>page.locator('.reader-footer #stop[disabled]').waitFor());
  release();
  await page.locator('.reader-footer [role=alert]',{hasText:'Upload unavailable'}).waitFor();
  await page.locator('.attachment-tile[title="demo.txt"]').waitFor();
  assert.ok(await send.isEnabled());
  const delivery=page.waitForRequest('**/api/chat');
  const successfulUpload=page.waitForResponse('**/api/uploads');
  await send.click();
  const file=(await (await successfulUpload).json());
  const submitted=(await delivery).postDataJSON();
  assert.deepEqual(submitted.images,[image]);
  assert.deepEqual(submitted.attachments,[file.id]);
  assert.equal(await readFile(join(dataDir,'sessions',uploadId,'attachments',file.id,'demo.txt'),'utf8'),'sample');
  await page.locator('.messages .msg.user img').waitFor({timeout:15000});
  // The optimistic row renders before the server persists it; wait for the run to finish.
  await page.locator('[data-live]').waitFor({state:'hidden',timeout:15000});
  const persisted=await (await fetch(`${baseURL}/api/sessions/${uploadId}`)).json();
  assert.deepEqual(persisted.messages.findLast(m=>m.role==='user').images,[image]);
  const fresh=await browser.newPage({storageState:await page.context().storageState()});
  await fresh.goto(baseURL+'/');
  await fresh.locator(`[data-session-id="${uploadId}"][aria-current=true]`).waitFor({timeout:5000});
  const historical=fresh.locator('.messages .msg.user img').first();
  await historical.waitFor({timeout:5000});
  await historical.scrollIntoViewIfNeeded();
  assert.match(await historical.getAttribute('src'),/^\/api\/sessions\/.*image=/);
  await historical.evaluate(img=>img.decode());
  await historical.click();
  await fresh.locator('dialog[open] img').evaluate(img=>img.decode());
  await fresh.keyboard.press('Escape');
  await fresh.locator('dialog[open] img').waitFor({state:'hidden'});
  assert.ok(await historical.evaluate(img=>img.parentElement===document.activeElement));
  // Target the exact historical image, including its query and revision, not unrelated lazy requests.
  const imageUrl=await historical.evaluate(img=>img.src);
  const rejectImage=route=>route.fulfill({status:409});
  await fresh.route(url=>url.href===imageUrl,rejectImage);
  const denied=fresh.waitForResponse(r=>r.url()===imageUrl && r.status()===409,{timeout:8000});
  await fresh.reload();
  await fresh.locator('.messages .msg.user .reader-photo').first().scrollIntoViewIfNeeded({timeout:5000});
  await denied;
  const retryPhoto=fresh.locator('[data-photo-retry]').first();
  await retryPhoto.waitFor({timeout:4000});
  await fresh.unrouteAll({behavior:'wait'});
  const changed=await store.get(uploadId);
  changed.messages.push({role:'user',content:'next turn'});await store.save(changed);
  await retryPhoto.click();
  await historical.evaluate(img=>img.decode());
  await fresh.close();
  const renameInput=page.locator('.session.active input.session-rename');
  const actions=()=>page.locator('.session.active [data-row-actions]').click();
  await actions();
  await page.locator('[data-reader-rename]').click();
  await renameInput.fill('Renamed');
  await renameInput.press('Enter');
  await page.locator('.reader-info strong').filter({hasText:'Renamed'}).waitFor();
  await actions();
  await page.locator('[data-reader-archive]').click();
  await page.getByText('Read only',{exact:true}).waitFor();
  await page.locator('[data-reader-archive]').click();
  await input.waitFor();
  page.once('dialog',d=>d.accept());
  await actions();
  await page.locator('[data-reader-delete]').click();
  await page.locator('#home-workspace-menu').waitFor();
  await page.route(`**/api/sessions/${empty}*`, async route=>{
    const response=await route.fetch();
    const body=await response.json();
    await route.fulfill({response,json:{...body,blockedRun:{reason:'outcome-unknown',runId:'test-run',recoveryAction:'acknowledge',toolHint:'CHECK-ME '.repeat(200)}}});
  },{times:1});
  await select(empty);
  await page.setViewportSize({width:390,height:480});
  const recoveryButton=page.locator('[data-reader-recover]');
  await recoveryButton.waitFor();
  const reviewDetails=page.locator('.reader-recovery-details');
  assert.equal(await reviewDetails.evaluate(el=>el.open),false);
  await reviewDetails.locator('summary').click();
  await reviewDetails.getByText(/CHECK-ME/).waitFor();
  assert.equal(await recoveryButton.evaluate(button=>{
    const rect=button.getBoundingClientRect();
    return rect.top>=0 && rect.bottom<=window.innerHeight && button.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
  }),true,'recovery must stay directly reachable even with long details');
  await page.setViewportSize({width:1280,height:800});
  const recoveryLayout=await page.evaluate(()=>{
    const banner=document.querySelector('.reader-recovery');
    const composer=document.querySelector('.composer-inner');
    if(!banner||!composer)return null;
    const b=banner.getBoundingClientRect(),c=composer.getBoundingClientRect();
    return {banner:{left:b.left,right:b.right,width:b.width},composer:{left:c.left,right:c.right,width:c.width},slot:banner.getAttribute('data-slot'),viewport:innerWidth};
  });
  assert.ok(recoveryLayout,'recovery banner and composer must exist');
  assert.ok(recoveryLayout.banner.width<=recoveryLayout.composer.width+1,'recovery banner must not span the full window');
  assert.ok(Math.abs((recoveryLayout.banner.left+recoveryLayout.banner.right)/2-(recoveryLayout.composer.left+recoveryLayout.composer.right)/2)<=1,'recovery banner must align with the composer column');
  assert.ok(recoveryLayout.banner.left>=0&&recoveryLayout.banner.right<=recoveryLayout.viewport,'recovery banner must stay inside the viewport');
  assert.equal(recoveryLayout.slot,'alert','recovery must use the shared Alert component');
  page.once('dialog',d=>d.dismiss());
  const before=writes.length;
  await page.locator('[data-reader-recover]').click();
  assert.equal(writes.length,before);
  const recoveryRequests=[];
  await page.route('**/api/runs/acknowledge',async route=>{
    recoveryRequests.push(route.request().postDataJSON());
    await route.fulfill({json:{ok:true}});
  });
  page.once('dialog',d=>d.accept());
  await page.locator('[data-reader-recover]').click();
  await page.locator('[data-reader-recover]').waitFor({state:'detached'});
  assert.deepEqual(recoveryRequests,[{sessionId:empty,runId:'test-run',confirmed:true}]);
  let blocked=true;
  await page.route(`**/api/sessions/${empty}*`,async route=>{
    const response=await route.fetch();
    const body=await response.json();
    await route.fulfill({response,json:blocked?{...body,blockedRun:{reason:'save-failed',runId:'save-run',recoveryAction:'retry-save'}}:body});
  });
  await select(paged);
  await page.locator('.messages .msg.user').first().waitFor();
  await select(empty);
  await page.route('**/api/runs/retry-save',async route=>{
    recoveryRequests.push(route.request().postDataJSON());
    if(recoveryRequests.length===2)return route.fulfill({status:503,json:{error:'SAVE-FAILED'}});
    if(recoveryRequests.length===4)blocked=false;
    await route.fulfill({json:{ok:true}});
  });
  const retry=page.locator('[data-reader-recover]');
  for(let attempt=0;attempt<3;attempt++){
    page.once('dialog',d=>d.accept());
    const refreshed=attempt?page.waitForResponse(r=>r.url().includes(`/api/sessions/${empty}?`)):null;
    await retry.click();
    if(refreshed)await refreshed;
    else await page.getByText(/SAVE-FAILED/).waitFor();
  }
  await retry.waitFor({state:'detached'});
  assert.equal(recoveryRequests.length,4);
  let attempts=0;
  await page.route('**/api/chat',route=>{
    attempts++;
    return route.fulfill({contentType:'text/event-stream',body:'data: {"type":"text-delta","text":"partial response"}\n\n'});
  });
  const reread=page.waitForResponse(r=>r.url().includes(`/api/sessions/${empty}?`));
  await input.fill('interrupted');
  await send.click();
  await reread;
  await page.locator('.reader-footer [role=alert]').first().waitFor();
  assert.equal(attempts,1);
  await page.unroute('**/api/chat');
  for(const request of recoveryRequests.slice(1))assert.deepEqual(request,{sessionId:empty,runId:'save-run',confirmed:true});
  await page.close();
  console.log('Web reader PASS');
  const fixtures = {
    short: await seed('Short', turns(10)),
    long: await seed('Long', turns(1500)),
    tool: await seed('Tool', [{role:'user',content:'Question 0'},
      {role:'assistant',content:'',toolCalls:[{id:'tool',name:'read',arguments:{}}]},
      {role:'tool',toolCallId:'tool',content:'output\n'.repeat(50000)},
      {role:'assistant',content:'Final answer.\n\n'.repeat(100)}]),
  };
  // Fail atomic replacement in the isolated fixture after the model starts.
  const fault=await seed('Save failure',[]);
  const targetPath=join(dataDir,'sessions',`${fault}.json`);
  const recoveryContext=await browser.newContext();
  const recovery=await recoveryContext.newPage();
  recovery.setDefaultTimeout(12000);
  let chats=0;
  recovery.on('request',r=>{if(r.url().endsWith('/api/chat'))chats++;});
  await recovery.goto(baseURL+'/');
  await recovery.locator(`[data-session-id="${fault}"]`).click();
  const editor=recovery.locator('.reader-footer textarea');
  await editor.fill('save once');
  const completed=recovery.waitForEvent('requestfinished',r=>r.url().endsWith('/api/chat'));
  await editor.press('Enter');
  await recovery.locator('[data-phase=replying]').waitFor();
  await rename(targetPath,targetPath+'.backup');
  await mkdir(targetPath);
  try {await completed;} finally {
    await rm(targetPath,{recursive:true});
    await rename(targetPath+'.backup',targetPath);
  }
  const detail=async()=> (await fetch(`${baseURL}/api/sessions/${fault}`)).json();
  assert.equal((await detail()).blockedRun?.recoveryAction,'retry-save');
  await recovery.reload();
  const observer=await recovery.context().newPage();
  await observer.goto(baseURL+'/');
  await observer.locator(`[data-session-id="${fault}"]`).click();
  await observer.locator('[data-reader-recover]').waitFor({timeout:5000});
  const retrySave=recovery.locator('[data-reader-recover]');
  let releaseRetry;
  const holdRetry=new Promise(resolve=>{releaseRetry=resolve;});
  await recovery.route('**/runs/retry-save',async route=>{
    await holdRetry;
    await route.fulfill({status:503,json:{error:'retry rejected'}});
  },{times:1});
  const notify=(view,id)=>view.evaluate(id=>{const c=new BroadcastChannel('long-session-refresh');c.postMessage(id);c.close();},id);
  const detailUrl=`**/sessions/${fault}?historyPage=0&deferMedia=1*`;
  await observer.route(detailUrl,async route=>{
    const response=await route.fetch(),data=await response.json();
    await route.fulfill({response,json:{...data,blockedRun:{...data.blockedRun,recoveryAction:null}}});
  },{times:1});
  recovery.once('dialog',d=>d.accept());
  const pendingRetry=recovery.waitForRequest('**/runs/retry-save');
  await retrySave.click();await pendingRetry;
  const reloaded=recovery.waitForResponse(detailUrl);
  await notify(recovery,fault);await reloaded;
  await recovery.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  const locked=await retrySave.isDisabled();
  releaseRetry();
  assert.ok(locked,'snapshot refresh must not unlock a pending recovery');
  await recovery.locator('[role=alert]').filter({hasText:'retry rejected'}).waitFor();
  await observer.locator('[data-reader-recover]').waitFor({timeout:5000});
  const dependent=await recoveryContext.newPage();
  let blockedByOwner=true;
  await dependent.route(`**/sessions/${empty}?historyPage=0&deferMedia=1*`,async route=>{
    const response=await route.fetch(),data=await response.json();
    await route.fulfill({response,json:{...data,startConflict:blockedByOwner?{error:'blocked by owner',blockedSessionId:fault}:null}});
  });
  await dependent.goto(baseURL+'/');
  await dependent.locator(`[data-session-id="${empty}"]`).click();
  const openBlockingSession=dependent.locator('[data-open-blocking-session]');
  await openBlockingSession.waitFor({timeout:5000});
  await dependent.locator('.reader-footer textarea').fill('dependent draft');
  assert.ok(await dependent.locator('#send').isDisabled());
  await openBlockingSession.click();
  await dependent.locator('[data-reader-recover]').waitFor();
  await dependent.locator(`[data-session-id="${empty}"]`).click();
  await openBlockingSession.waitFor();
  blockedByOwner=false;
  recovery.once('dialog',d=>d.accept());
  await retrySave.click();
  await retrySave.waitFor({state:'detached'});
  await observer.locator('[data-reader-recover]').waitFor({state:'detached',timeout:5000});
  await dependent.locator('#send:enabled').waitFor({timeout:4000});
  assert.equal(await dependent.locator('.reader-footer textarea').inputValue(),'dependent draft');
  await dependent.close();
  await observer.close();
  const recovered=await detail();
  assert.ok(!recovered.blockedRun);
  assert.equal(recovered.messages.filter(m=>m.content==='save once').length,1);
  assert.equal(chats,1);
  await recoveryContext.close();
  console.log('Web filesystem save failure, explicit retry without replay PASS');
  const shared=await seed('Shared',[]);
  const context=await browser.newContext({baseURL});
  const owner=await context.newPage(), peer=await context.newPage();
  for(const view of [owner,peer]){
    view.setDefaultTimeout(6000);
    await view.goto('/');
    await view.locator(`[data-session-id="${shared}"]`).click();
    await view.locator('.reader-footer textarea').waitFor();
  }
  const peerDraft=peer.locator('.reader-footer textarea');
  await peerDraft.fill('shared addition');
  const peerSend=peer.locator('#send');
  let transient=true;
  const conflict=async route=>{
    const response=await route.fetch();
    const data=await response.json();
    await route.fulfill({response,json:{...data,startConflict:transient?{temporary:true,error:'manual hold'}:null}});
  };
  const detailRoute=`**/sessions/${shared}?historyPage=0&deferMedia=1*`;
  await peer.route(detailRoute,conflict);
  for(const cancel of [false,true]){
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    await owner.route('**/sessions/*/compact',async route=>{await gate;await route.fulfill({status:422,json:{error:'manual failure'}}).catch(()=>{});},{times:1});
    transient=true;
    const ownerInput=owner.locator('.reader-footer textarea');
    await ownerInput.fill('/compact held');await ownerInput.press('Enter');
    await peer.getByText('manual hold').waitFor();assert.ok(await peerSend.isDisabled());
    if(cancel)await owner.locator('#stop').click();
    else transient=false;
    release();await owner.locator('#stop').waitFor({state:'detached'});
    transient=false;
    await peer.locator('#send:enabled').waitFor();
    assert.equal(await peerDraft.inputValue(),'shared addition');
  }
  await peer.unroute(detailRoute,conflict);
  await owner.locator('.reader-footer textarea').fill('shared prompt');
  await owner.locator('.reader-footer textarea').press('Enter');
  const accepted=peer.waitForResponse(r=>r.url().endsWith('/api/runs/steer'));
  await peer.locator('[data-steer]').click();
  assert.ok((await accepted).ok());
  await peer.locator('.messages').getByText(/shared addition-0/).waitFor({timeout:10000});
  assert.equal(await peerDraft.inputValue(),'');
  const ownerDraft=owner.locator('.reader-footer textarea');
  await peer.route('**/sessions/*?*previewRun=*',async route=>{
    const url=new URL(route.request().url());
    const offset=Number(url.searchParams.get('textOffset'));
    await route.fulfill({headers:{'x-test-idle':'1'},json:{runId:url.searchParams.get('previewRun'),cursor:Number(url.searchParams.get('cursor')),textOffset:offset,
      events:offset?[{type:'text-delta',text:''}]:[],cancelling:false,truncated:false}});
  },{times:1});
  await ownerDraft.fill('remote stop');
  await ownerDraft.press('Enter');
  const previewPoll=peer.waitForResponse(r=>r.url().includes('previewRun=')&&r.ok()&&!r.headers()['x-test-idle']);
  await peer.locator('[data-steer]').waitFor({state:'attached'});
  const partial=await (await previewPoll).json();
  assert.ok(Array.isArray(partial.events)&&!partial.messages&&!partial.input);
  assert.ok(partial.textOffset>0,'omit the already displayed text prefix');
  assert.ok(!partial.events[0].text.includes('remote stop-0\n'));
  await peer.locator('[data-live]').getByText(/remote stop-0[\s\S]*remote stop-20/).waitFor();
  assert.equal(await peer.locator('[data-steer]').isVisible(),false);
  await peerDraft.fill('keep this');
  const cancelled=peer.waitForResponse(r=>r.url().endsWith('/api/runs/cancel'));
  let releaseStop;
  const stopGate=new Promise(resolve=>{releaseStop=resolve;});
  await peer.route('**/api/runs/cancel',async route=>{await stopGate;await route.continue();},{times:1});
  const stoppingRequest=peer.waitForRequest('**/api/runs/cancel');
  await peer.locator('[data-steer] + button').click();await stoppingRequest;
  const lockedStop=await peer.locator('#stop').isDisabled();releaseStop();
  const cancelResponse=await cancelled;
  assert.ok(lockedStop,'remote stop must lock immediately');
  assert.ok(cancelResponse.ok());
  await owner.locator('[data-live]').waitFor({state:'hidden'});
  await peer.locator('[data-steer]').waitFor({state:'detached'});
  assert.equal(await peerDraft.inputValue(),'keep this');
  const stale=await peer.evaluate(async body=>(await fetch('/api/runs/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body})).status,cancelResponse.request().postData());
  assert.ok([404,409].includes(stale),`stale cancellation: ${stale}`);
  await context.close();
  const codeId=await seed('Code sample',[{role:'user',content:'Show code'},{role:'assistant',toolCalls:[],content:'```js\nconst answer = 42;\n```'}]);
  const huge = await seed('Large single answer',[{role:'user',content:'Large prompt'}, {role:'assistant',toolCalls:[],content:'## Large heading\n\n'+'x'.repeat(500000)+'END'}]);
  const stress = await browser.newPage({baseURL});
  stress.setDefaultTimeout(5000);
  await stress.goto('/');
  await stress.locator(`[data-session-id="${codeId}"]`).click();
  await stress.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}}));
  await stress.locator('pre code .hljs-keyword').waitFor();
  await stress.locator('.aui-code-header-root button').click();
  await stress.waitForFunction(()=>window.copied?.includes('const answer = 42;'));
  await stress.locator(`[data-session-id="${huge}"]`).click();
  const output=stress.locator('[data-output-window]');
  await output.waitFor();
  await output.locator('h2').waitFor();
  assert.ok((await output.textContent()).length<33000);
  await stress.locator('[data-output-last]').click();
  assert.ok((await output.textContent()).endsWith('END'));
  const cdp = await stress.context().newCDPSession(stress);
  const memory=[];
  const cycles=Number(process.env.LONG_STRESS_CYCLES || 30);
  for(let i=0;i<cycles;i++){
    await stress.locator(`[data-session-id="${paged}"]`).click();
    await stress.locator('.messages .msg.user').first().waitFor();
    await stress.locator(`[data-session-id="${huge}"]`).click();
    await output.waitFor();
    if((i+1)%10===0){
      await cdp.send('HeapProfiler.collectGarbage');
      const {usedSize}=await cdp.send('Runtime.getHeapUsage');
      memory.push(Math.round(usedSize/1048576*10)/10);
    }
  }
  console.log('Web switch pairs, post-GC JS heap MiB every 10 pairs:',cycles,memory);
  await stress.close();
  const alternate = await seed('Alternate', [{role:'user',content:'Alternate question'}]);
  const samples = [];
  console.log(browser.version(), '1280x800');
  for (const [fixture,id] of Object.entries(fixtures)) {
    for (const path of ['/']) {
      const tab = await browser.newPage({baseURL,viewport:{width:1280,height:800}});
      tab.setDefaultTimeout(15000);
      await tab.goto(path);
      await tab.locator(`[data-session-id="${id}"]`).first().waitFor();
      const switchTo = async (key, text) => tab.evaluate(async ([key,text]) => {
        const start = performance.now();
        const row = document.querySelector(`[data-session-id="${key}"]`);
        (row.querySelector('.session-main') ?? row).click();
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        while (!document.querySelector('.messages .msg.user')?.textContent.includes(text)) {
          if (performance.now()-start > 14000) throw Error('No message: '+text);
          await frame();
        }
        await frame(); await frame();
        return Math.round(performance.now()-start);
      },[key,text]);
      const first = fixture === 'long' && path === '/' ? 'Question 1480' : 'Question 0';
      let validated=0;
      tab.on('request',r=>{if(r.url().includes(`/sessions/${id}?`)&&r.url().includes('knownPage='))validated++;});
      const cold = await switchTo(id,first);
      const hot = [];
      for (let i=0;i<3;i++) {
        await switchTo(alternate,'Alternate question');
        hot.push(await switchTo(id,first));
      }
      const stats = await tab.evaluate(async () => {
        const el = document.querySelector('.messages');
        const intervals = [];
        let longTasks = 0;
        const observer = new PerformanceObserver(list => { longTasks += list.getEntries().length; });
        observer.observe({type:'longtask'});
        const heap = () => Math.round(performance.memory.usedJSHeapSize/1048576);
        const before = heap();
        const range = Math.min(1800,el.scrollHeight-el.clientHeight);
        if (!range) throw Error('No scroll range');
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        let last = await frame();
        for (let i=0;i<90;i++) {
          el.scrollTop = el.scrollHeight-el.clientHeight-range*(1-Math.abs(45-i)/45);
          const now = await frame();
          intervals.push(now-last);
          last = now;
        }
        observer.disconnect();
        return {frames:intervals.length,p95ms:+intervals.sort((a,b)=>a-b)[85].toFixed(1),longTasks,
          nodes:el.querySelectorAll('*').length,heapMB:[before,heap()]};
      });
      if(path==='/')assert.equal(validated,hot.length,'hot selections must revalidate cached messages');
      samples.push({fixture,path,cold,hot,...stats});
      console.log(JSON.stringify(samples.at(-1)));
      await tab.close();
    }
  }
  assert.equal(samples.length, 3, 'All three fixtures must be sampled');
} finally {
  await browser?.close();
  await server.shutdown();
  await rm(dataDir,{recursive:true,force:true});
}
