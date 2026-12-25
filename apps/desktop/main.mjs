import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { createLocale } from '@long/shared/i18n';
import { defaultDataDirectory, ensureLocalDaemon } from '@long/host/daemon';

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
let origin;
let token;
let themeMode = 'system';
const isThemeMode = value => value === 'system' || value === 'light' || value === 'dark';
const windowBackground = () => nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff';
function externalLinkTarget(raw) {
  try {
    const url = new URL(raw);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.toString() : null;
  } catch { return null; }
}
function openExternalLink(raw) {
  const target = externalLinkTarget(raw);
  if (!target) return false;
  void shell.openExternal(target).catch(error => console.error('Failed to open external link:', error));
  return true;
}
nativeTheme.on('updated', () => {
  if (window && !window.isDestroyed()) window.setBackgroundColor(windowBackground());
});
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  trace('ready');
  const themePath = join(app.getPath('userData'), 'ui-theme.txt');
  try {
    const saved = readFileSync(themePath, 'utf8');
    if (isThemeMode(saved)) themeMode = saved;
  } catch { /* First launch: use the system theme until the renderer reports its preference. */ }
  nativeTheme.themeSource = themeMode;
  const probe = process.env.LONG_STARTUP_TRACE === '1' && process.env.HARNESS_MODE === 'demo'
    ? setTimeout(() => trace('tick'), 100) : undefined;
  const webRoot = app.isPackaged ? join(process.resourcesPath, 'web') : resolve(fileURLToPath(new URL('../../..', import.meta.url)), 'web-dist');
  trace('directory');
  trace('created');
  const daemon = await ensureLocalDaemon({
    entry: fileURLToPath(new URL('./daemon.mjs', import.meta.url)),
    dataDir: defaultDataDirectory(),
    port: Number(process.env.PORT ?? 3210),
    env: { LONG_WEB_ROOT: webRoot },
  });
  trace('server');
  trace('listening');
  clearTimeout(probe);
  origin = `http://127.0.0.1:${daemon.port}`;
  token = daemon.token;
  window = new BrowserWindow({ width: 1200, height: 800, backgroundColor: windowBackground(), icon: fileURLToPath(new URL('../long.ico', import.meta.url)), webPreferences: { preload: fileURLToPath(new URL('./locale-preload.cjs', import.meta.url)), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  trace('window');
  if(process.env.LONG_STARTUP_TRACE==='1' && process.env.HARNESS_MODE==='demo'){
    for(const event of ['did-start-navigation','did-navigate','dom-ready','did-finish-load']){
      window.webContents.once(event,()=>trace(event));
    }
    window.once('ready-to-show',()=>trace('ready-to-show'));
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalLink(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    const next = new URL(url);
    if (next.origin === origin) return;
    event.preventDefault();
    openExternalLink(url);
  });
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
  ipcMain.on('long:theme', (event, value) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !event.senderFrame.url.startsWith(origin + '/')) { event.returnValue = null; return; }
    if (value === undefined) { event.returnValue = themeMode; return; }
    if (!isThemeMode(value)) { event.returnValue = null; return; }
    themeMode = value;
    nativeTheme.themeSource = value;
    try { writeFileSync(themePath, value, 'utf8'); } catch { /* Session-only theme still works if persistence is unavailable. */ }
    if (!window.isDestroyed()) window.setBackgroundColor(windowBackground());
    event.returnValue = value;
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
}).catch(error => { dialog.showErrorBox(t('desktop.startTitle'), String(error)); app.quit(); });
