import { createChatServer } from '@long/host';
import { loadEnvFile } from '@long/host/env';
import {
  DAEMON_PROTOCOL_VERSION, defaultDataDirectory, newDaemonToken, probeDaemon,
  readDaemonInfo, removeDaemonInfo, stopLocalDaemon, writeDaemonInfo, type LocalDaemonInfo,
} from '@long/host/daemon';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';

if (process.env['LONG_DAEMON_NO_DOTENV'] !== '1') loadEnvFile();

if (process.argv.includes('--stop')) {
  const result = await stopLocalDaemon();
  console.log(!result.running ? 'No running Long daemon.' : result.stopped ? 'Long daemon stopped.' : 'Long daemon did not stop.');
  process.exitCode = result.running && !result.stopped ? 1 : 0;
} else {
  await startDaemon();
}

async function startDaemon() {
  const dataDir = defaultDataDirectory();
  const existing = await readDaemonInfo(dataDir);
  if (existing && await probeDaemon(existing)) {
    console.log(`Long daemon already running at http://127.0.0.1:${existing.port}`);
    return;
  }
  const requestedPort = Number(process.env['PORT'] ?? 3210);
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) throw new Error('Invalid PORT');
  const webRoot = process.env['LONG_WEB_ROOT'] ?? fileURLToPath(new URL('../../../web-dist/', import.meta.url));
  const token = newDaemonToken();
  const server = createChatServer({ dataDir, webRoot });
  let info: LocalDaemonInfo | undefined;
  let shuttingDown = false;

  const allowed = (request: IncomingMessage) => {
    if (request.headers['x-long-client'] === token) return true;
    // Browser clients loaded from this daemon need no bearer token, but a
    // non-browser/local process must present it and cross-site pages never pass.
    const site = request.headers['sec-fetch-site'];
    const origin = request.headers.origin;
    if (site === undefined && origin === undefined) return false;
    if (site === 'cross-site') return false;
    const host = request.headers.host;
    if (typeof host !== 'string') return false;
    const hostname = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0];
    if (!['127.0.0.1', 'localhost', '::1'].includes(hostname ?? '')) return false;
    if (origin === undefined) return site === 'same-origin' || site === 'none';
    try {
      const parsed = new URL(origin);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host === host;
    } catch { return false; }
  };

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Long shutting down (${signal})`);
    try {
      if (info) await removeDaemonInfo(info, dataDir);
      await server.shutdown();
      process.exitCode = 0;
    } catch (error) {
      console.error('Long shutdown failed:', error);
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await server.ready;
    const [handle] = server.listeners('request') as [(request: IncomingMessage, response: ServerResponse) => void];
    server.removeListener('request', handle);
    server.on('request', (request: IncomingMessage, response: ServerResponse) => {
      if (!allowed(request)) { response.writeHead(403).end(); return; }
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (request.method === 'POST' && url.pathname === '/api/daemon/shutdown') {
        if (request.headers['x-long-client'] !== token) { response.writeHead(403).end(); return; }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"ok":true}');
        setImmediate(() => void shutdown('api'));
        return;
      }
      handle.call(server, request, response);
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once('error', onError);
      server.listen(requestedPort, '127.0.0.1', () => {
        server.removeListener('error', onError);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Long daemon did not bind a TCP port');
    info = {
      version: DAEMON_PROTOCOL_VERSION,
      pid: process.pid,
      port: address.port,
      token,
      startedAt: new Date().toISOString(),
    };
    await writeDaemonInfo(info, dataDir);
    console.log(`Long daemon listening on http://127.0.0.1:${address.port}`);
  } catch (error) {
    console.error('Long failed to initialize:', error);
    await server.shutdown().catch(() => undefined);
    console.error('Long daemon startup failed');
    process.exitCode = 1;
  }
}
