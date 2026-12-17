import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createChatServer } from '../examples/chat-server.ts';
import { withRequestLocale } from '../examples/server-locale.ts';

import { createLocale } from '../examples/web/i18n.js';
function trace(phase) {
  if (process.env.LONG_STARTUP_TRACE !== '1' || process.env.HARNESS_MODE !== 'demo') return;
  try {
    appendFileSync(join(app.getPath('userData'), 'startup.ndjson'), JSON.stringify({phase,time:Date.now()})+'\n', {flag:phase==='main'?'w':'a'});
  } catch { /* Optional timing diagnostics must not affect startup. */ }
}
trace('main');
const locale = createLocale({
  getItem() { try { return readFileSync(join(app.getPath('userData'), 'ui-locale.txt'), 'utf8'); } catch { return null; } },
  setItem() {},
});
const t = locale.t;
let window;
let server;
app.on('window-all-closed', () => app.quit());
let shutdownStarted = false;
let shutdownFinished = false;
app.on('before-quit', event => {
  if (!server || shutdownFinished) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  trace('shutdown');
  void server.shutdown().catch(error => dialog.showErrorBox(t('desktop.saveTitle'), `${t('desktop.saveMessage')}\n${String(error)}`)).finally(() => {
    shutdownFinished = true;
    trace('stopped');
    app.quit();
  });
});
app.whenReady().then(async () => {
  trace('ready');
  const probe = process.env.LONG_STARTUP_TRACE === '1' && process.env.HARNESS_MODE === 'demo'
    ? setTimeout(() => trace('tick'), 100) : undefined;
  const workspace = join(app.getPath('userData'), 'workspace');
  await mkdir(workspace, { recursive: true });
  const webRoot = app.isPackaged ? join(process.resourcesPath, 'web') : fileURLToPath(new URL('../../examples/web/', import.meta.url));
  trace('directory');
  server = withRequestLocale(locale.getLocale(), () => createChatServer({ workspace, webRoot }));
  trace('created');
  await server.ready;
  clearTimeout(probe);
  if (shutdownStarted) return;
  trace('server');
  // Only this window may use the local agent, not another browser or local website.
  const token = randomUUID();
  const [handle] = server.listeners('request');
  server.removeListener('request', handle);
  server.on('request', (req, res) => {
    if (req.headers['x-long-client'] !== token) { res.writeHead(403).end(); return; }
    handle.call(server, req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  trace('listening');
  if (shutdownStarted) return;
  const origin = `http://127.0.0.1:${server.address().port}`;
  window = new BrowserWindow({ width: 1200, height: 800, webPreferences: { preload: fileURLToPath(new URL('./locale-preload.cjs', import.meta.url)), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  trace('window');
  if(process.env.LONG_STARTUP_TRACE==='1' && process.env.HARNESS_MODE==='demo'){
    for(const event of ['did-start-navigation','did-navigate','dom-ready','did-finish-load']){
      window.webContents.once(event,()=>trace(event));
    }
    window.once('ready-to-show',()=>trace('ready-to-show'));
  }
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  const selectionPath = join(app.getPath('userData'), 'v2-session.txt');
  ipcMain.on('long:v2-selection', (event, value) => {
    let result = null;
    const frame = event.senderFrame;
    if (!frame || event.sender !== window.webContents || frame !== window.webContents.mainFrame) { event.returnValue = null; return; }
    const page = new URL(frame.url);
    if (page.origin !== origin || !['/', '/v2/'].includes(page.pathname)) { event.returnValue = null; return; }
    const valid = id => typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id);
    try {
      if (value === undefined) {
        const saved = readFileSync(selectionPath, 'utf8');
        if (valid(saved)) result = saved;
      } else if (value === '' || valid(value)) writeFileSync(selectionPath, value, 'utf8');
    } catch { /* Selection persistence is optional. */ }
    event.returnValue = result;
  });
  const localePath = join(app.getPath('userData'), 'ui-locale.txt');
  ipcMain.on('long:ui-locale', (event, value) => {
    let result = null;
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !event.senderFrame.url.startsWith(origin + '/')) { event.returnValue = null; return; }
    try {
      if (value === undefined) result = readFileSync(localePath, 'utf8');
      else if (value === 'en' || value === 'zh-CN') {
        locale.setLocale(value);
        writeFileSync(localePath, value, 'utf8');
      }
    } catch { /* Missing file or blocked persistence: keep the in-memory preference. */ }
    event.returnValue = result;
  });
  window.webContents.session.webRequest.onBeforeSendHeaders((details, done) => {
    if (new URL(details.url).origin !== origin) return done({ cancel: true });
    details.requestHeaders['X-Long-Client'] = token;
    done({ requestHeaders: details.requestHeaders });
  });
  const directDemo = process.env.HARNESS_MODE === 'demo' && process.env.LONG_STARTUP_TRACE === '1' && process.env.LONG_DEMO_DIRECT_V2 === '1';
  if (directDemo) await window.loadURL(origin + '/v2/');
  else await window.loadURL(origin);
  trace('loaded');
}).catch(error => { if (shutdownStarted || window?.isDestroyed()) return; dialog.showErrorBox(t('desktop.startTitle'), String(error)); app.quit(); });
