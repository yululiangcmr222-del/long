import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {MockProvider} from '@long/ai';
import {createChatServer} from '../examples/chat-server.ts';
import {SessionStore} from '../examples/chat-store.ts';

const executablePath=[process.env.CHROME_PATH,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p && existsSync(p));
assert.ok(executablePath);
const dataDir=await mkdtemp(join(tmpdir(),'long-layout-'));
const server=createChatServer({dataDir,workspace:dataDir,mode:'demo',model:'test',provider:new MockProvider([]),restrictedMode:true});
let browser;
try {
  await server.ready;
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseURL=`http://127.0.0.1:${server.address().port}`;
  const {workspaces}=await (await fetch(baseURL+'/api/workspaces')).json();
  const store=new SessionStore(dataDir);
  const session=await store.create(workspaces[0].id,'Long title 测试 '.repeat(20));
  session.messages=Array.from({length:12},(_,i)=>[{role:'user',content:`Question ${i}`},{role:'assistant',content:'## Example\n\n**Markdown** 你好\n\n```ts\nconst answer = 42;\n```',toolCalls:[]}]).flat();
  session.runs=[{messageIndex:23,steps:1,model:'test',at:new Date().toISOString(),durationMs:1000,finishReason:'stop',usage:{inputTokens:123,outputTokens:42,totalTokens:165,cacheReadTokens:16}}];
  await store.save(session);
  browser=await chromium.launch({executablePath});
  const out=process.env.LONG_LAYOUT_DIR;
  if(out)await mkdir(out,{recursive:true});
  const reference=new Map();
  for(const path of ['/legacy/','/v2/']){
    const page=await browser.newPage({baseURL,viewport:{width:1280,height:800},hasTouch:true});
    page.setDefaultTimeout(6000);
    await page.goto(path);
    const row=page.locator(`[data-session-id="${session.id}"]`).first();
    await (path==='/legacy/'?row.locator('.session-main'):row).click();
    await page.locator('.msg.assistant').first().waitFor();
    const footer=await page.locator('.msg.assistant').last().locator('.message-footer').evaluate(el=>({text:el.textContent,styles:[el,...el.children].map(n=>{const s=getComputedStyle(n);return [s.display,s.gap,s.fontSize,s.color,s.padding];})}));
    if(path==='/legacy/')reference.set('footer',footer);else assert.deepEqual(footer,reference.get('footer'));
    const sidebar=await page.locator('.workspace-group .session-main').first().boundingBox();
    const controls=await page.evaluate(()=>Object.fromEntries(['.session-search input','.workspace-group .session-main','.project-sessions > summary','#ui-locale','#model-settings-open','#runtime-safety','.assistant-head .avatar','.composer-toolbar','textarea'].map(s=>{
      const node=document.querySelector(s);const r=node.getBoundingClientRect();
      return [s,[r.x,r.width,r.height,getComputedStyle(node).fontSize]];
    })));
    if(path==='/legacy/')reference.set('controls',controls);
    else assert.deepEqual(controls,reference.get('controls'));
    if(path==='/legacy/')reference.set('session',sidebar);
    if(path==='/v2/'){
      assert.equal(await page.locator('.project-sessions[open] > summary').count(),1);
      const legacy=reference.get('session');
      for(const field of ['x','width','height'])assert.ok(Math.abs(sidebar[field]-legacy[field])<=1,JSON.stringify({sidebar,legacy}));
      for(const selector of ['.assistant-head .avatar','.msg.user .message-copy','.msg.assistant .message-copy'])assert.ok(await page.locator(selector).count(),selector);
      assert.match(await page.locator('.msg.assistant').last().innerText(),/↑ 123.*↓ 42.*R 16/s);
      assert.equal(await page.locator('.throughput-speed').last().innerText(),'42.0 t/s');
      assert.equal(await page.locator('.composer-options .model-select').first().evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
      assert.equal(await page.locator('#ui-locale').evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
      assert.ok(await page.locator('.workspace-group-name').count());
      const rail=page.locator('.outline-toggle');
      await rail.hover();
      await page.locator('#conversation-outline .outline-question').first().waitFor();
      await rail.press('Escape');
      await page.locator('#conversation-outline').waitFor({state:'hidden'});
      const handle=page.locator('#sidebar-resize');
      assert.equal(await handle.count(),1,'restore resize handle');
      await handle.press('Home');
      assert.equal((await page.locator('.reader > nav').boundingBox()).width,220);
      await handle.press('ArrowRight');
      assert.equal((await page.locator('.reader > nav').boundingBox()).width,230);
      await handle.dblclick();
      assert.equal((await page.locator('.reader > nav').boundingBox()).width,232);
    }
    for(const [width,height] of [[1280,800],[768,720],[390,780],[320,568],[740,360]]){
      await page.setViewportSize({width,height});
      for(const colorScheme of ['light','dark'])for(const lang of ['en','zh-CN']){
        await page.emulateMedia({colorScheme});
        if(path==='/legacy/'){
          await page.locator('#ui-locale').evaluate((el,value)=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));},lang);
          await page.locator(`html[lang="${lang}"]`).waitFor();
        }else{
          assert.equal(await page.locator('nav .workspace-brand,nav .sidebar-new,nav .sidebar-foot #model-settings-open,.composer-toolbar .model-select').count(),5,'legacy controls in their original regions');
          await page.locator('#ui-locale').evaluate((el,value)=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));},lang);
          await page.locator(`html[lang="${lang}"]`).waitFor();
          await page.locator('textarea').fill('one\ntwo\nthree');
          const metrics=await page.evaluate(async()=>{
            await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
            const box=s=>document.querySelector(s).getBoundingClientRect();
            return [document.documentElement.scrollWidth,box('.messages').height,box('.reader-footer form').bottom,box('textarea').width];
          });
          if(metrics[0]>width)console.log(await page.evaluate(()=>Array.from(document.querySelectorAll('*')).filter(n=>n.getBoundingClientRect().right>innerWidth).slice(0,8).map(n=>[n.tagName,n.className,n.getBoundingClientRect().right])));
          assert.ok(metrics[0]<=width && metrics[1]>=80 && metrics[2]<=height+1 && metrics[3]>=80,`${width} ${lang}: ${metrics}`);
        }
        const key=`${width}-${colorScheme}-${lang}`;
        const styles=await page.evaluate(()=>Object.fromEntries(['body','.msg.user .bubble','.msg.assistant .markdown','.markdown pre','.markdown pre code'].map(selector=>{
          const node=document.querySelector(selector);
          const {fontFamily,fontSize,color,backgroundColor,lineHeight}=getComputedStyle(node);
          return [selector,{fontFamily,fontSize,color,backgroundColor,lineHeight}];
        })));
        const geometry=await page.evaluate(()=>['.messages','.msg.user','.composer-inner','textarea','.composer-toolbar'].map(s=>{const r=document.querySelector(s).getBoundingClientRect();return [Math.round(r.x),Math.round(r.width)];}));
        if(path==='/legacy/')reference.set('regions:'+key,geometry);
        else assert.deepEqual(geometry,reference.get('regions:'+key),key);
        if(path==='/legacy/')reference.set(key,styles);
        else assert.deepEqual(styles,reference.get(key),key);
        if(out)await page.screenshot({path:join(out,`${path==='/legacy/'?'legacy':'v2'}-${key}.png`)});
      }
    }
    if(path!=='/legacy/'){
      await page.setViewportSize({width:390,height:780});
      await page.locator('[data-toggle-nav]').tap();
      await row.tap();
      await page.locator('.reader > nav').waitFor({state:'hidden'});
      await page.locator('textarea').focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('.reader-footer .attachment-trigger:focus').count(),1,'attachment picker keyboard access');
      const chooser=page.waitForEvent('filechooser');
      await page.keyboard.press('Enter');
      await (await chooser).setFiles([]);
    }
    await page.close();
  }
  console.log('V2 layout and input PASS');
}finally{
  await browser?.close();
  await server.shutdown();
  await rm(dataDir,{recursive:true,force:true,maxRetries:4});
}
