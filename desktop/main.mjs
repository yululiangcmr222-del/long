import { app, BrowserWindow, dialog } from 'electron';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createChatServer } from '../examples/chat-server.ts';

let window;
let server;
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => server?.close());
app.whenReady().then(async () => {
  const workspace = join(app.getPath('userData'), 'workspace');
  await mkdir(workspace, { recursive: true });
  server = createChatServer({ workspace, webRoot: join(process.resourcesPath, 'web') });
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
  window = new BrowserWindow({ width: 1200, height: 800, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  window.webContents.session.webRequest.onBeforeSendHeaders((details, done) => {
    if (new URL(details.url).origin !== origin) return done({ cancel: true });
    details.requestHeaders['X-Long-Client'] = token;
    done({ requestHeaders: details.requestHeaders });
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  await window.loadURL(origin);
}).catch(error => { dialog.showErrorBox('Long 启动失败', String(error)); app.quit(); });
