/** Error types thrown or reported by the harness. */

export class HarnessError extends Error {
  override name = 'HarnessError';
}

/** A provider call failed (HTTP status, malformed stream, network failure...). */
export class ProviderError extends HarnessError {
  override name = 'ProviderError';
  readonly status: number | undefined;
  readonly body: string | undefined;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;

  constructor(
    message: string,
    options: { status?: number; body?: string; retryable?: boolean; retryAfterMs?: number | undefined; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.body = options.body;
    this.retryable = options.retryable ?? false;
  }
}

/** The caller aborted the run (or a timeout fired). */
export class AbortedError extends HarnessError {
  override name = 'AbortedError';
  constructor(message = 'The operation was aborted.') {
    super(message);
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    error instanceof AbortedError ||
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
  );
}

/** Best-effort message for anything that was thrown. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
