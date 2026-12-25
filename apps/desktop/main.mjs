import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { fork } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLocale } from '@long/shared/i18n';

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
let host;
let origin;
let token;
let hostStarted = false;
let shutdownStarted = false;
let shutdownFinished = false;
let shutdownError;
app.on('window-all-closed', () => app.quit());

function hostRunning() {
  return Boolean(host) && host.pid !== undefined && host.exitCode === null && host.signalCode === null;
}

function stopHost() {
  if (!hostRunning()) return Promise.resolve();
  return new Promise(resolveStop => {
    host.once('exit', () => resolveStop());
    try { host.send({ type: 'shutdown' }); }
    catch { host.kill(); }
  });
}

app.on('before-quit', event => {
  if (shutdownFinished || !hostRunning()) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  trace('shutdown');
  void stopHost().then(() => {
    if (shutdownError) dialog.showErrorBox(t('desktop.saveTitle'), `${t('desktop.saveMessage')}\n${shutdownError.message}`);
  }).catch(error => dialog.showErrorBox(t('desktop.saveTitle'), `${t('desktop.saveMessage')}\n${String(error)}`))
    .finally(() => {
      shutdownFinished = true;
      trace('stopped');
      app.quit();
    });
});

function startHost(workspace, webRoot) {
  return new Promise((resolvePort, reject) => {
    const hostEntry = fileURLToPath(new URL('./host.mjs', import.meta.url));
    const child = fork(hostEntry, [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      execArgv: [],
      windowsHide: true,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    host = child;
    let settled = false;
    child.on('message', message => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'ready' && !settled) {
        if (!Number.isInteger(message.port) || message.port < 1 || message.port > 65535) {
          settled = true;
          reject(new Error('Invalid desktop host port'));
          return;
        }
        settled = true;
        hostStarted = true;
        resolvePort(message.port);
      } else if (message.type === 'startup-error' && !settled) {
        settled = true;
        reject(new Error(String(message.message ?? 'Desktop host failed to start')));
      } else if (message.type === 'shutdown-error') {
        shutdownError = new Error(String(message.message ?? 'Desktop host shutdown failed'));
      }
    });
    child.once('error', error => { if (!settled) { settled = true; reject(error); } });
    child.once('exit', (code, signal) => {
      if (!settled) {
        settled = true;
        reject(new Error(`Long desktop host exited during startup (${code ?? signal ?? 'unknown'})`));
      }
      if (hostStarted && !shutdownStarted && !shutdownFinished) {
        hostStarted = false;
        dialog.showErrorBox(t('desktop.hostTitle'), `${t('desktop.hostMessage')}\n${code ?? signal ?? 'unknown'}`);
        shutdownFinished = true;
        app.quit();
      }
    });
    try { child.send({ type: 'start', workspace, webRoot, token, locale: locale.getLocale() }); }
    catch (error) { settled = true; reject(error); }
  });
}

app.whenReady().then(async () => {
  trace('ready');
  const probe = process.env.LONG_STARTUP_TRACE === '1' && process.env.HARNESS_MODE === 'demo'
    ? setTimeout(() => trace('tick'), 100) : undefined;
  const workspace = join(app.getPath('userData'), 'workspace');
  await mkdir(workspace, { recursive: true });
  const webRoot = app.isPackaged ? join(process.resourcesPath, 'web') : resolve(fileURLToPath(new URL('../../..', import.meta.url)), 'web-dist');
  trace('directory');
  token = randomUUID();
  const start = startHost(workspace, webRoot);
  trace('created');
  const port = await start;
  trace('server');
  trace('listening');
  clearTimeout(probe);
  if (shutdownStarted) return;
  origin = `http://127.0.0.1:${port}`;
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
  const selectionPath = join(app.getPath('userData'), 'session.txt');
  ipcMain.on('long:selection', (event, value) => {
    let result = null;
    const frame = event.senderFrame;
    if (!frame || event.sender !== window.webContents || frame !== window.webContents.mainFrame) { event.returnValue = null; return; }
    const page = new URL(frame.url);
    if (page.origin !== origin || !['/'].includes(page.pathname)) { event.returnValue = null; return; }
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
  const directDemo = process.env.HARNESS_MODE === 'demo' && process.env.LONG_STARTUP_TRACE === '1' && process.env.LONG_DEMO_DIRECT === '1';
  if (directDemo) await window.loadURL(origin + '/');
  else await window.loadURL(origin);
  trace('loaded');
}).catch(error => { if (shutdownStarted || window?.isDestroyed()) return; dialog.showErrorBox(t('desktop.startTitle'), String(error)); app.quit(); });
