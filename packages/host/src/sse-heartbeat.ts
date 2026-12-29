import type { ServerResponse } from 'node:http';

/** Transport-only comments: never enter run history or ACP message content. */
export function startSseHeartbeat(response: ServerResponse, intervalMs = 15_000): void {
  const timer = setInterval(() => {
    if (!response.destroyed && !response.writableEnded && !response.writableNeedDrain) {
      response.write(': keepalive\n\n');
    }
  }, intervalMs);
  timer.unref();
  const stop = () => {
    clearInterval(timer);
    response.off('close', stop);
    response.off('finish', stop);
  };
  response.once('close', stop);
  response.once('finish', stop);
  if (response.destroyed || response.writableEnded) stop();
}
