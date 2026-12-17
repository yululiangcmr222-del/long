// Uses an installed Chrome/Edge; no browser package or download required.
// Run: npm run test:scroll-browser (set CHROME_PATH if the browser is elsewhere).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const candidates = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
let executable;
for (const candidate of candidates) {
  try { await access(candidate); executable = candidate; break; } catch {}
}
assert.ok(executable, 'Install Chrome/Edge or set CHROME_PATH');
const allowed = new Set(['/examples/web/i18n.js', '/examples/web/tool-locale.js', '/examples/web/vendor/i18next.js',
  ...['en', 'zh-CN', 'feedback', 'overview', 'activity', 'settings', 'server'].map(name => `/examples/web/locales/${name}.js`),
  '/scripts/check-chat-scroll.html', '/examples/web/styles.css', '/examples/web/conversation-outline.css', '/examples/web/app.js',
  '/examples/web/markdown.js', '/examples/web/chat-scroll.js', '/examples/web/scroll-diagnostics.js', '/examples/web/run-progress.js', '/examples/web/conversation-outline.js']);
const server = createServer(async (req, res) => {
  if (!allowed.has(req.url)) { res.writeHead(404).end(); return; }
  try {
    res.setHeader('Content-Type', req.url.endsWith('.js') ? 'text/javascript' : req.url.endsWith('.css') ? 'text/css' : 'text/html');
    res.end(await readFile(new URL(`..${req.url}`, import.meta.url)));
  } catch { res.writeHead(500).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const profile = await mkdtemp(join(tmpdir(), 'long-scroll-'));
const browser = spawn(executable, ['--headless=new', '--no-first-run', '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank']);
const exited = new Promise(resolve => browser.once('exit', resolve));
let socket;
let sequence = 0;
const pending = new Map();
const deadline = setTimeout(() => { console.error('Browser check timed out'); browser.kill(); process.exitCode = 1; socket?.close(); server.close(); }, 150_000);
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++sequence;
  pending.set(id, { resolve, reject });
  socket.send(JSON.stringify({ id, method, params, sessionId }));
});
try {
  const endpoint = await new Promise((resolve, reject) => {
    let stderr = '';
    browser.once('error', reject);
    browser.once('exit', () => reject(new Error('Browser exited before debugging was ready')));
    browser.stderr.on('data', chunk => {
      stderr += chunk;
      const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) resolve(match[1]);
    });
  });
  socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) request.reject(new Error('Browser disconnected'));
    pending.clear();
  });
  for (const width of [480, 1000, 1440]) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1.25, mobile: false }, sessionId);
    await send('Target.activateTarget', { targetId });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/scripts/check-chat-scroll.html` }, sessionId);
    let outcome;
    const until = Date.now() + 40_000;
    do {
      await new Promise(resolve => setTimeout(resolve, 250));
      const { result, exceptionDetails } = await send('Runtime.evaluate', {
        expression: '({title:document.title, detail:document.querySelector("#result")?.textContent})', returnByValue: true,
      }, sessionId);
      assert.ok(!exceptionDetails, JSON.stringify(exceptionDetails));
      outcome = result.value;
    } while (!['PASS', 'FAIL'].includes(outcome.title) && Date.now() < until);
    assert.equal(outcome.title, 'PASS', `${width}px: ${outcome.detail}`);
    console.log(`${width}px: ${outcome.detail}`);
    await send('Target.closeTarget', { targetId });
  }
} finally {
  clearTimeout(deadline);
  socket?.close();
  browser.kill();
  await exited;
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
