import { once } from 'node:events';
import { createChatServer } from '@long/host';
import { withRequestLocale } from '@long/host/server-locale';

let server;
let shutdownPromise;
let started = false;
let messages = Promise.resolve();
let exiting;

function stopServer() {
  if (!server) return Promise.resolve();
  return shutdownPromise ??= server.shutdown();
}

function notify(message) {
  return new Promise(resolve => {
    if (!process.send) { resolve(); return; }
    try { process.send(message, () => resolve()); }
    catch { resolve(); }
  });
}

function closeAndExit(code) {
  return exiting ??= (async () => {
    try { await stopServer(); }
    catch (error) {
      await notify({ type: 'shutdown-error', message: error instanceof Error ? error.message : String(error) });
      code = 1;
    }
    await notify({ type: code === 0 ? 'stopped' : 'exit-error' });
    process.exit(code);
  })();
}

async function start(message) {
  if (started) throw new Error('Desktop host already started');
  started = true;
  const { workspace, webRoot, token, locale } = message;
  if (typeof workspace !== 'string' || typeof webRoot !== 'string'
    || typeof token !== 'string' || !token || (locale !== 'en' && locale !== 'zh-CN')) {
    throw new Error('Invalid desktop host start message');
  }
  server = withRequestLocale(locale, () => createChatServer({ workspace, webRoot }));
  await server.ready;
  // Only requests from the desktop window token may use this local agent.
  const [handle] = server.listeners('request');
  server.removeListener('request', handle);
  server.on('request', (request, response) => {
    if (request.headers['x-long-client'] !== token) { response.writeHead(403).end(); return; }
    handle.call(server, request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Desktop host did not bind a TCP port');
  await notify({ type: 'ready', port: address.port });
}

async function handle(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'start') {
    try { await start(message); }
    catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`Long desktop host startup failed: ${detail}`);
      await notify({ type: 'startup-error', message: detail });
      await closeAndExit(1);
    }
  } else if (message.type === 'shutdown') {
    await closeAndExit(0);
  }
}

process.on('message', message => {
  messages = messages.then(() => handle(message)).catch(error => {
    console.error('Long desktop host message handling failed:', error);
    return closeAndExit(1);
  });
});
process.on('disconnect', () => {
  messages = messages.then(() => closeAndExit(0)).catch(error => {
    console.error('Long desktop host shutdown failed:', error);
    process.exit(1);
  });
});
process.once('SIGTERM', () => { void closeAndExit(0); });
process.once('SIGINT', () => { void closeAndExit(0); });
