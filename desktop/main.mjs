import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createChatServer } from '../examples/chat-server.ts';
import { withRequestLocale } from '../examples/server-locale.ts';

import { createLocale } from '../examples/web/i18n.js';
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
  void server.shutdown().catch(error => dialog.showErrorBox(t('desktop.saveTitle'), `${t('desktop.saveMessage')}\n${String(error)}`)).finally(() => {
    shutdownFinished = true;
    app.quit();
  });
});
app.whenReady().then(async () => {
  const workspace = join(app.getPath('userData'), 'workspace');
  await mkdir(workspace, { recursive: true });
  server = withRequestLocale(locale.getLocale(), () => createChatServer({ workspace, webRoot: join(process.resourcesPath, 'web') }));
  await server.ready;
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
  const origin = `http://127.0.0.1:${server.address().port}`;
  window = new BrowserWindow({ width: 1200, height: 800, webPreferences: { preload: fileURLToPath(new URL('./locale-preload.cjs', import.meta.url)), sandbox: true, contextIsolation: true, nodeIntegration: false } });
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
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  await window.loadURL(origin);
}).catch(error => { dialog.showErrorBox(t('desktop.startTitle'), String(error)); app.quit(); });
