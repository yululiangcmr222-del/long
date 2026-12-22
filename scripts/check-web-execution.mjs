import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {MockProvider} from '@long/ai';
import {createChatServer} from '../packages/host/src/chat-server.ts';
import {SessionStore} from '../packages/host/src/chat-store.ts';
const executablePath=[process.env.CHROME_PATH,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium'].find(p=>p&&existsSync(p));
const dataDir=await mkdtemp(join(tmpdir(),'long-execution-'));
const server=createChatServer({dataDir,workspace:dataDir,mode:'demo',model:'test',restrictedMode:true,provider:new MockProvider([])});
let browser;
try{
 await server.ready;await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const baseURL=`http://127.0.0.1:${server.address().port}`;
 const {workspaces}=await (await fetch(baseURL+'/api/workspaces')).json();
 const other=await new SessionStore(dataDir).create(workspaces[0].id,'Other');
 const session=await new SessionStore(dataDir).create(workspaces[0].id,'Execution');
 session.messages=Array.from({length:18},(_,i)=>({role:'user',content:`history ${i}\n`+'scroll fixture\n'.repeat(8)}));
 await new SessionStore(dataDir).save(session);
 browser=await chromium.launch({executablePath});
 for(const path of ['/','/']){
  const page=await browser.newPage({baseURL,viewport:{width:1280,height:800}});page.setDefaultTimeout(5000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
   const native=window.fetch;
   window.fetch=async(url,init)=>{
    if(!String(url).endsWith('/api/chat'))return native(url,init);
    const body=new ReadableStream({start(controller){
     const encoder=new TextEncoder();const emit=event=>controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
     emit({type:'run-start',runId:'fixture'});emit({type:'step-start',step:1});
     const content=JSON.stringify({diff:{rows:Array.from({length:100},(_,j)=>({kind:'change',oldLine:j+1,newLine:j+1,oldText:'before',newText:'after'})),truncated:false}});
     let i=0;
     function tool(){const call={id:`id${i}`,name:'edit',arguments:{path:`file${i++}.ts`}};emit({type:'tool-call',call});emit({type:'tool-result',result:{call,content,durationMs:20,isError:false}});}
     window.mountStart=performance.now();
     const cards=new MutationObserver(()=>{
       if(![...document.querySelectorAll('.tool-trace [data-slot="tool-run"]')].some(el=>Number(el.getAttribute('data-tool-count'))>=80))return;
       cards.disconnect();requestAnimationFrame(()=>requestAnimationFrame(()=>window.mountMs=performance.now()-window.mountStart));
     });
     cards.observe(document.querySelector('.messages'),{subtree:true,childList:true,attributes:true,attributeFilter:['data-tool-count']});
     for(let j=0;j<80;j++)tool();
     window.finishFixture=()=>{emit({type:'done',result:{text:'done'}});controller.close();};
     window.pauseFixture=()=>{clearInterval(timer);emit({type:'tool-call',call:{id:'waiting',name:'read',arguments:{path:'pending.txt'}}});};
     window.updates=0;const timer=setInterval(()=>{emit({type:'text-delta',text:'token '});if(++window.updates%20===0)tool();},24);
    }});
    return new Response(body,{headers:{'Content-Type':'text/event-stream'}});
   };
  });
  await page.goto(path);const row=page.locator(`[data-session-id="${session.id}"]`).first();
  await row.click();
  await page.locator('.reader-info h1').filter({hasText:'Execution'}).waitFor();
  const input=page.locator('.composer textarea').first();await input.fill('fixture');await page.locator('#send:enabled').waitFor();await input.press('Enter');
  const trace=page.locator('.tool-trace').last();const runTrigger=trace.locator('[data-slot="tool-run-trigger"]');await runTrigger.waitFor();
  await page.waitForFunction(()=>window.mountMs>0);
  console.log(path,'80 tool mount through second frame ms',await page.evaluate(()=>window.mountMs));
  assert.equal(await trace.locator('[data-slot="tool-run"]').getAttribute('data-tool-count'),'80');
  assert.equal(await runTrigger.getAttribute('aria-expanded'),'false','activity group starts collapsed');
  await runTrigger.click();
  const toolRows=trace.locator('[data-slot="tool-fallback-trigger"]');
  await toolRows.first().waitFor();
  assert.equal(await toolRows.first().getAttribute('aria-expanded'),'false','tool rows start collapsed');
  const metrics=[];
  for(const mode of ['collapsed','expanded','diff','multi']){
   if(mode==='expanded'){
    for(let i=0;i<10;i++)await toolRows.nth(i).click();
    await trace.locator('[data-slot="tool-fallback-args"]:visible').nth(9).waitFor();
   }
   if(mode==='diff'){await toolRows.nth(40).click();await trace.locator('[data-slot="tool-fallback-args"]:visible').first().waitFor();}
   if(mode==='multi'){
    for(const index of [39,41,42])await toolRows.nth(index).click();
    await trace.locator('[data-slot="tool-fallback-content"]:visible').nth(3).waitFor();
   }
   if(mode!=='collapsed')await trace.locator('.tool').nth(79).waitFor({state:'attached'});
   const result=await page.locator('.messages').evaluate(async(el,mode)=>{
    const start=window.updates,frames=[],tasks=[];const obs=new PerformanceObserver(list=>tasks.push(...list.getEntries()));obs.observe({type:'longtask'});
    if(mode!=='collapsed')el.scrollTop=el.scrollHeight*.45;
    let last=performance.now();let drift=0;
    for(let i=0;i<100;i++){
     const top=el.scrollTop;await new Promise(requestAnimationFrame);const now=performance.now();frames.push(now-last);last=now;
     if(mode!=='collapsed'){drift=Math.max(drift,Math.abs(el.scrollTop-top));el.scrollTop+=i%40<20?12:-12;}
    }
    obs.disconnect();frames.sort((a,b)=>a-b);return {mode,updates:window.updates-start,p95:frames[94],max:frames.at(-1),tasks:tasks.length,drift};
   },mode);metrics.push(result);assert.ok(result.updates>10);
   const viewport=page.locator('.messages');
   await viewport.hover({position:{x:80,y:120}});
   await viewport.evaluate(el=>{
    el.scrollTop=(el.scrollHeight-el.clientHeight)/2;
    const frames=[],tasks=[];let last=performance.now(),id;
    const obs=new PerformanceObserver(list=>tasks.push(...list.getEntries()));obs.observe({type:'longtask'});
    function tick(){const now=performance.now();frames.push(now-last);last=now;id=requestAnimationFrame(tick);}
    id=requestAnimationFrame(tick);
    const initial=window.updates;
    window.endWheel=()=>{cancelAnimationFrame(id);obs.disconnect();frames.sort((a,b)=>a-b);
      return {p95:frames[Math.floor(frames.length*.95)],max:frames.at(-1),tasks:tasks.length,updates:window.updates-initial};};
   });
   await page.waitForTimeout(160);
   for(const direction of [-1,1,-1,1]){
    const from=await viewport.evaluate(el=>el.scrollTop);
    for(let i=0;i<15;i++)await page.mouse.wheel(0,direction*32);
    await page.waitForTimeout(120);
    const to=await viewport.evaluate(el=>el.scrollTop);
    assert.ok((to-from)*direction>200,`${path} ${mode} wheel ${direction} ${from} -> ${to}`);
   }
   const wheel=await page.evaluate(()=>window.endWheel());console.log(path,mode,'wheel',wheel);
  }
  console.log(path,{metrics,errors});assert.deepEqual(errors,[]);assert.ok(metrics.slice(1).every(m=>m.drift<=1));
  const scroller=page.locator('.messages');
  await scroller.hover({position:{x:80,y:120}});
  const top=()=>scroller.evaluate(el=>el.scrollTop);
  const before=await top();await page.mouse.wheel(0,-320);await page.waitForTimeout(180);
  const up=await top();assert.ok(up<before,'wheel up was overridden');
  await page.mouse.wheel(0,240);await page.waitForTimeout(180);
  const down=await top();assert.ok(down>up,'wheel down was overridden');
  await page.waitForTimeout(450);assert.ok(Math.abs(await top()-down)<=1,'paused scroll moved');
  assert.ok(await trace.locator('[data-slot="tool-fallback-content"]:visible').count());
  assert.equal(await page.locator('.msg.assistant .message-footer + .run-activity').count(),1);
  assert.equal(await page.locator('.msg.assistant .file-changes > summary').last().isVisible(),true);
  await toolRows.nth(0).click();await toolRows.nth(0).click();
  await trace.locator('[data-slot="tool-fallback-content"]:visible').first().waitFor();
  assert.equal(await page.locator('#send').isVisible(),false);
  await input.fill('more');await page.locator('#send').waitFor();
  if(path==='/'){
   await page.locator(`[data-session-id="${other.id}"]`).click();await page.locator('.welcome-mark').waitFor();
   await row.click();await trace.locator('[data-slot="tool-fallback-content"]:visible').first().waitFor();
   await page.evaluate(()=>window.pauseFixture());
   const status=trace.locator('[data-slot="tool-fallback-trigger"]').last();
   await status.filter({hasText:'pending.txt'}).waitFor();
   await page.waitForTimeout(1500);
   await page.locator('.run-quiet:visible').waitFor({timeout:14000});
   const store=new SessionStore(dataDir);const saved=await store.get(session.id);
   const call={id:'id40',name:'edit',arguments:{path:'file40.ts'}};
   saved.messages=[...saved.messages,{role:'user',content:'fixture'},{role:'assistant',content:'done',toolCalls:[call]},{role:'tool',toolCallId:call.id,content:JSON.stringify({diff:{rows:[{kind:'change',oldLine:1,newLine:1,oldText:'before',newText:'after'}],truncated:false}})}];
   await store.save(saved);await page.evaluate(()=>window.finishFixture());
   await page.locator('.messages [data-slot="tool-fallback-trigger"]').last().waitFor();
  }
  await page.close();
 }
}finally{await browser?.close();await server.close();await rm(dataDir,{recursive:true,force:true});}
