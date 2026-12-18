import { createChatServer } from '@long/host';
import { loadEnvFile } from '@long/host/env';
import { fileURLToPath } from 'node:url';

loadEnvFile();
const server = createChatServer({ webRoot: fileURLToPath(new URL('../../../web-dist/', import.meta.url)) });
const requestedPort = Number(process.env.PORT ?? 3210);
let shuttingDown = false;

const shutdown = async (signal: NodeJS.Signals) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Long shutting down (${signal})`);
  try {
    await server.shutdown();
    process.exitCode = 0;
  } catch (error) {
    console.error('Long shutdown failed:', error);
    process.exitCode = 1;
  }
};

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
void server.ready.then(() => {
  if (shuttingDown) return;
  server.once('error', error => {
    console.error(error);
    process.exitCode = 1;
    void server.shutdown().catch(console.error);
  });
  server.listen(requestedPort, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address !== 'string') {
      console.log(`Long listening on http://127.0.0.1:${address.port}`);
    }
  });
}).catch(async error => {
  console.error('Long failed to initialize:', error);
  process.exitCode = 1;
  await server.shutdown().catch(() => {});
});
