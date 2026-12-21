import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {MockProvider,textTurn} from '@long/ai';
import {createChatServer} from '../packages/host/src/chat-server.ts';
import {SessionStore} from '../packages/host/src/chat-store.ts';

const seconds=Number(process.env.LONG_SOAK_SECONDS??120);
assert.ok(Number.isInteger(seconds)&&seconds>=10&&seconds<=14400);
const executablePath=[process.env.CHROME_PATH,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(p=>p&&existsSync(p));
assert.ok(executablePath);
const dataDir=await mkdtemp(join(tmpdir(),'long-soak-'));
let end=Infinity,active=0,requests=0;
class Continuous extends MockProvider {
  async *stream(request){
    requests++;active++;
    try {
      for(let n=0;Date.now()<end&&!request.signal?.aborted;n++){
        yield {type:'text-delta',text:`**${n}** output\n\n`};
        await delay(100);
      }
      yield* textTurn('finished');
    }finally{active--;}
  }
}
const server=createChatServer({dataDir,workspace:dataDir,restrictedMode:true,provider:new Continuous([]),mode:'demo',model:'test'});
let browser;
try{
  await server.ready;
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseURL=`http://127.0.0.1:${server.address().port}`;
  const {workspaces}=await (await fetch(baseURL+'/api/workspaces')).json();
  const store=new SessionStore(dataDir),ids=[];
  for(let i=0;i<3;i++){
    const session=await store.create(workspaces[0].id,`Soak ${i}`);
    session.messages=Array.from({length:30},(_,j)=>[
      {role:'user',content:`Question ${j}`},
      {role:'assistant',content:'Example',toolCalls:[{id:`t${j}`,name:'example',arguments:{j},rawArguments:JSON.stringify({j})}]},
      {role:'tool',toolName:'example',toolCallId:`t${j}`,content:'result\n'.repeat(1000)}
    ]).flat();
    await store.save(session);ids.push(session.id);
  }
  browser=await chromium.launch({executablePath});
  const page=await browser.newPage({baseURL});
  page.setDefaultTimeout(8000);
  let errors=0;
  page.on('pageerror',()=>errors++);
  await page.goto('/');
  const input=page.locator('.reader-footer textarea');
  const select=async i=>{
    await page.locator(`[data-session-id="${ids[i]}"]`).click();
    await page.locator('.messages .msg').last().waitFor();
  };
  const openTrace=async trace=>{
    const runs=trace.locator('[data-slot="tool-run-trigger"]');
    for(let index=0;index<await runs.count();index++){
      const trigger=runs.nth(index);
      if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();
    }
  };
  for(let i=0;i<3;i++){
    await select(i);
    await page.locator('.reader-footer input[type=file]').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z2kAAAAASUVORK5CYII=','base64')});
    await page.locator('.reader-footer img').waitFor();
    await input.fill(`stream ${i}`);await input.press('Enter');
    await page.locator('[data-phase=replying]').waitFor().catch(async error=>{console.log({requests,active,errors,alerts:await page.locator('[role=alert]').allTextContents()});throw error;});
    await input.fill(`draft ${i}`);
  }
  const cdp=await page.context().newCDPSession(page);
  const start=Date.now();end=start+seconds*1000;
  await page.evaluate(()=>{
    window.scrollFrames=[];window.scrollLongTasks=[];
    let last=performance.now();
    const frame=now=>{window.scrollFrames.push(now-last);last=now;window.scrollFrame=requestAnimationFrame(frame);};
    window.scrollFrame=requestAnimationFrame(frame);
    window.scrollObserver=new PerformanceObserver(list=>window.scrollLongTasks.push(...list.getEntries().map(e=>e.duration)));
    window.scrollObserver.observe({type:'longtask',buffered:false});
  });
  let next=start,switches=0;
  while(Date.now()<end){
    const i=switches++%3;
    await select(i);
    assert.equal(await input.inputValue(),`draft ${i}`);
    const trace=page.locator('.messages .tool-trace').last();
    await openTrace(trace);
    const card=trace.locator('[data-slot="tool-fallback-root"]').last();
    const cardTrigger=card.locator('[data-slot="tool-fallback-trigger"]');
    if((await cardTrigger.getAttribute('aria-expanded'))!=='true')await cardTrigger.click();
    await card.locator('[data-slot="tool-fallback-content"]').waitFor();
    await page.locator('.messages').hover();await page.mouse.wheel(0,-360);
    if(Date.now()>=next){
      assert.equal(active,3);assert.equal(errors,0);
      await cdp.send('HeapProfiler.collectGarbage');
      const {usedSize}=await cdp.send('Runtime.getHeapUsage');
      const nodes=await page.locator('.messages *').count();
      console.log({seconds:Math.floor((Date.now()-start)/1000),switches,nodes,heapMiB:Math.round(usedSize/104858)/10});
      assert.ok(nodes<12000);next=Date.now()+Math.min(seconds*250,60000);
    }
    await delay(750);
  }
  console.log('Expanded tool concurrent stream frames',await page.evaluate(()=>{
    cancelAnimationFrame(window.scrollFrame);window.scrollObserver.disconnect();
    const frames=window.scrollFrames.sort((a,b)=>a-b);
    return {p95:frames[Math.floor(frames.length*.95)],max:frames.at(-1),longTasks:window.scrollLongTasks.length};
  }));
  for(let i=0;i<3;i++){
    await select(i);
    await page.locator('[data-live]').waitFor({state:'hidden'});
    await openTrace(page.locator('.messages .tool-trace').last());
    const jump=page.locator('#jump-bottom');
    if(await jump.isVisible())await jump.click();
    else assert.ok(await page.locator('.messages').evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<=8),'missing jump when paused');
    const last=page.locator('.messages [data-output-last]').last();
    if(await last.isVisible())await last.click();
    await page.locator('.messages').getByText(/finished/).waitFor({timeout:5000}).catch(async error=>{
      const record=await store.get(ids[i]);
      console.log({i,active,requests,errors,last:record.messages.at(-1).content.slice(-50),visible:(await page.locator('.messages').innerText()).slice(-80),alerts:await page.locator('[role=alert]').allTextContents()});throw error;
    });
    assert.equal(await input.inputValue(),`draft ${i}`);
    await input.fill('');
  }
  const samples=[];
  for(let round=0;round<3;round++){
    // Empty sessions are created through the API; the sidebar reloads on refresh.
    for(let i=0;i<15;i++){
      const created=await fetch(baseURL+'/api/sessions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({workspaceId:workspaces[0].id})});
      assert.ok(created.ok,'session create failed');
    }
    await page.reload();
    await page.locator('[data-session-id]').nth(3+(round+1)*15-1).waitFor({state:'attached',timeout:15000});
    // Leave the transcript so the idle measurement covers an empty reader.
    await page.locator('.project-menu').first().click();
    await page.locator('[data-reader-new]').first().click();
    await delay(500);
    await cdp.send('HeapProfiler.collectGarbage');
    samples.push((await cdp.send('Runtime.getHeapUsage')).usedSize);
  }
  console.log('Idle GC after 15/30/45 empty sessions (bytes)',samples);
  assert.ok(samples.at(-1)<samples[0]+2*1024*1024);
  assert.equal(await page.locator('[data-live],.messages img').count(),0);
  assert.equal(errors,0);assert.equal(requests,3);assert.equal(active,0);
  console.log('Web parallel soak PASS',{seconds,switches});
}finally{
  end=0;
  await browser?.close();await server.shutdown();await rm(dataDir,{recursive:true,force:true,maxRetries:5});
}
