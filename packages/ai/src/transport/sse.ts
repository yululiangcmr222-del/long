import { AbortedError, ProviderError } from '../errors.ts';

export interface ReadSSEOptions {
  /** Abort reading (the caller's signal plus any provider-level timeout). */
  signal?: AbortSignal;
  /** Abort when no bytes arrive for this long. 0 disables the check. */
  idleTimeoutMs?: number;
}

/**
 * Parse a `text/event-stream` body into `data:` payloads.
 *
 * Yields one string per event, with multi-line `data:` fields joined by `\n`
 * as the SSE spec requires. Comment lines (`:`), `event:`, `id:` and `retry:`
 * fields are ignored: model APIs only use the data field.
 */
export async function* readSSE(
  body: ReadableStream<Uint8Array>,
  options: ReadSSEOptions = {},
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let idleTimer: NodeJS.Timeout | undefined;
  const idleTimeoutMs = options.idleTimeoutMs ?? 0;

  const armIdleTimer = (reject: (error: unknown) => void) => {
    if (idleTimeoutMs <= 0) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      // A stalled connection is a transport failure, not a user cancellation:
      // reporting it as aborted would make the UI claim "stopped by you" and
      // hide the fact that the answer never arrived.
      reject(
        new ProviderError(`The response stream was idle for ${idleTimeoutMs}ms.`, { retryable: true }),
      );
    }, idleTimeoutMs);
  };

  try {
    for (;;) {
      if (options.signal?.aborted) throw new AbortedError();

      // Race the read against the idle timeout so a stalled connection cannot
      // hang the loop forever.
      let read: ReadableStreamReadResult<Uint8Array>;
      if (idleTimeoutMs > 0) {
        let rejectIdle: (error: unknown) => void = () => {};
        const idle = new Promise<never>((_, reject) => {
          rejectIdle = reject;
        });
        armIdleTimer(rejectIdle);
        try {
          read = await Promise.race([reader.read(), idle]);
        } catch (error) {
          await reader.cancel().catch(() => {});
          throw error;
        }
      } else {
        read = await reader.read();
      }

      if (read.done) break;

      buffer += decoder.decode(read.value, { stream: true });

      // Events are separated by a blank line (\n\n, \r\n\r\n or \r\r).
      for (;;) {
        const boundary = findEventBoundary(buffer);
        if (boundary === undefined) break;
        const rawEvent = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.length);
        const payload = extractData(rawEvent);
        if (payload !== undefined) yield payload;
      }
    }

    // Flush a trailing event that was not terminated by a blank line.
    buffer += decoder.decode();
    const payload = extractData(buffer);
    if (payload !== undefined) yield payload;
  } finally {
    clearTimeout(idleTimer);
    reader.releaseLock();
  }
}

function findEventBoundary(buffer: string): { index: number; length: number } | undefined {
  // Pick the *earliest* separator, not the first kind that happens to exist:
  // a stream that mixes `\n\n` and `\r\n\r\n` must still split at the first one,
  // otherwise two events would be glued into one unparseable payload.
  let found: { index: number; length: number } | undefined;
  for (const separator of ['\r\n\r\n', '\n\n', '\r\r']) {
    const index = buffer.indexOf(separator);
    if (index === -1) continue;
    if (found === undefined || index < found.index) found = { index, length: separator.length };
  }
  return found;
}

function extractData(rawEvent: string): string | undefined {
  const dataLines: string[] = [];
  for (const line of rawEvent.split(/\r\n|\n|\r/)) {
    if (!line.startsWith('data:')) continue;
    const value = line.slice(5);
    // A single leading space after the colon is part of the format, not data.
    dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
  }
  return dataLines.length > 0 ? dataLines.join('\n') : undefined;
}

/** Parse a JSON payload, throwing a descriptive error on malformed chunks. */
export function parseJsonChunk(payload: string): unknown {
  try {
    return JSON.parse(payload);
  } catch (error) {
    throw new Error(
      `Malformed JSON in stream (${error instanceof Error ? error.message : String(error)}): ${payload.slice(0, 500)}`,
    );
  }
}
