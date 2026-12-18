/**
 * Code tool: one primitive that can do everything a shell can, but structured.
 *
 * The agent writes JavaScript, it runs in a separate Node process (crash and
 * infinite-loop isolation), and the returned value comes back as JSON. That
 * makes "one tool" reachable: fs, network, child processes, computation.
 *
 * Safety model:
 * - separate child process, killed on timeout (process tree on Windows)
 * - `--max-old-space-size` bounds the heap
 * - stdout is reserved for the result payload; console output is captured
 * - it is still arbitrary code execution: enable it only where you would allow
 *   a shell
 */
import { spawn } from 'node:child_process';
import { killProcessTree, watchProcessClose } from './process-control.ts';
import type { ToolDefinition } from '@long/agent-core';
import { defineTool, ToolInputError, tryTranslate } from '@long/agent-core';

export interface CodeRunOptions {
  cwd: string;
  timeoutMs: number;
  memoryMb: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

export interface CodeRunResult {
  ok: boolean;
  result?: unknown;
  logs: string[];
  error?: { name: string; message: string; stack?: string };
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  aborted?: boolean;
  terminationRequested?: boolean;
  /** Child `close` observed after a termination request; not proof that detached work stopped. */
  cleanupConfirmed?: boolean;
  cleanupTimedOut?: boolean;
  outcomeUnknown?: boolean;
  durationMs: number;
  errorKey?: string;
}

type Translate = NonNullable<Parameters<typeof tryTranslate>[0]>;

// Keep the diagnostic envelope parseable under the registry's default 100k
// character cap, even when a child wrote a full result before being interrupted.
function boundInterruptedResult(value: CodeRunResult, translate?: Translate): CodeRunResult & { warning?: string } {
  const budget = 64_000;
  const fits = (part: unknown, limit: number) => {
    try { return JSON.stringify(part, null, 2).length <= limit; }
    catch { return false; }
  };
  if (fits(value, budget)) return value;
  const { result, logs, error, ...diagnostics } = value;
  const bounded: CodeRunResult = { ...diagnostics, logs: [], result: null };
  if (error && fits(error, 8_000)) bounded.error = error;
  let logBudget = 12_000;
  for (const log of logs) {
    const size = JSON.stringify(log).length + 6;
    if (size > logBudget) break;
    bounded.logs.push(log);
    logBudget -= size;
  }
  if (fits({ ...bounded, result }, budget)) bounded.result = result;
  return { ...bounded, warning: tryTranslate(translate, 'feedback.codeOutputOmitted') ?? 'Some JavaScript output was omitted to preserve interruption diagnostics.' };
}

export interface CodeToolOptions {
  cwd?: string;
  timeoutMs?: number;
  memoryMb?: number;
}

const RESULT_MARKER = '@@HARNESS_RESULT@@';

/**
 * Preamble: module scope gets the common Node modules, then the agent's code is
 * wrapped in an async function so it can use `await` and `return`.
 */
const PREAMBLE = [
  "import { createRequire } from 'node:module';",
  'const require = createRequire(import.meta.url);',
  "const fs = await import('node:fs');",
  "const fsp = await import('node:fs/promises');",
  "const path = await import('node:path');",
  "const os = await import('node:os');",
  "const cp = await import('node:child_process');",
  'const __logs = [];',
  'const __fmt = (value) => {',
  '  if (typeof value === "string") return value;',
  '  if (value instanceof Error) return value.stack ?? value.message;',
  '  try { return JSON.stringify(value); } catch { return String(value); }',
  '};',
  'const __emit = (value) => {',
  '  let text;',
  '  try { text = JSON.stringify(value === undefined ? null : value); }',
  '  catch (error) { text = JSON.stringify({ ok: false, error: { name: "SerializeError", message: String(error) }, logs: __logs }); }',
  `  process.stdout.write("\\n${RESULT_MARKER}" + text);`,
  '};',
  "for (const level of ['log', 'info', 'warn', 'error']) {",
  '  console[level] = (...args) => { __logs.push(level + ": " + args.map(__fmt).join(" ")); };',
  '}',
  'try {',
  '  const __value = await (async () => {',
].join('\n');

const POSTAMBLE = [
  '  })();',
  '  __emit({ ok: true, result: __value === undefined ? null : __value, logs: __logs });',
  '} catch (__error) {',
  '  __emit({ ok: false, error: { name: (__error && __error.name) || "Error", message: (__error && __error.message) || String(__error), stack: String((__error && __error.stack) || "").slice(0, 4000) }, logs: __logs });',
  '}',
].join('\n');

/** Run agent-written JavaScript in an isolated child process. */
export function runCode(code: string, options: CodeRunOptions): Promise<CodeRunResult> {
  options.signal?.throwIfAborted();
  const startedAt = Date.now();

  return new Promise<CodeRunResult>((resolvePromise) => {
    const child = spawn(
      process.execPath,
      ['--input-type=module', `--max-old-space-size=${options.memoryMb}`, '-'],
      {
        cwd: options.cwd,
        windowsHide: true,
        detached: process.platform !== 'win32',
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let terminationRequested = false;
    let cleanupTimedOut = false;
    const closing = watchProcessClose(child, () => {
      cleanupTimedOut = true;
      finish(child.exitCode, {
        ok: false, errorKey: 'feedback.codeCleanup',
        error: { name: 'CleanupTimeout', message: 'Process cleanup could not be confirmed within 5000ms; background work may remain.' },
      });
    });
    const requestTermination = () => {
      if (terminationRequested) return;
      terminationRequested = true;
      killProcessTree(child.pid);
      closing.arm();
    };
    const onAbort = () => { aborted = true; requestTermination(); };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    let settled = false;
    const maxOutput = options.maxOutputBytes ?? 256 * 1024;

    const timer = setTimeout(() => {
      timedOut = true;
      requestTermination();
    }, options.timeoutMs);

    function finish(exitCode: number | null, extra?: Partial<CodeRunResult>, closeObserved = false): void {
      if (settled) return;
      settled = true;
      closing.dispose();
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);

      const parsed = parsePayload(stdout);
      resolvePromise({
        ok: !aborted && !timedOut && parsed?.ok === true,
        result: parsed?.result ?? null,
        logs: Array.isArray(parsed?.logs) ? parsed.logs.filter((log): log is string => typeof log === 'string') : [],
        ...(parsed?.error !== undefined ? { error: parsed.error } : {}),
        stderr: stderr.slice(-4000),
        exitCode,
        timedOut,
        aborted,
        durationMs: Date.now() - startedAt,
        ...(terminationRequested ? { terminationRequested } : {}),
        ...(terminationRequested && closeObserved ? { cleanupConfirmed: true } : {}),
        ...(cleanupTimedOut ? { cleanupTimedOut } : {}),
        ...((timedOut || aborted || cleanupTimedOut) ? { outcomeUnknown: true } : {}),
        ...extra,
      });
    }

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < maxOutput) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < maxOutput) stderr += chunk.toString('utf8');
    });
    child.on('error', (error: Error) => finish(null, { error: { name: 'SpawnError', message: error.message } }));
    child.on('close', (code: number | null) => finish(code, undefined, true));

    child.stdin.on('error', () => {
      // EPIPE when the child died early; the close handler reports the real state.
    });
    child.stdin.end(`${PREAMBLE}\n${code}\n${POSTAMBLE}\n`);
  });
}

interface ParsedPayload {
  ok: boolean;
  result?: unknown;
  logs?: string[];
  error?: { name: string; message: string; stack?: string };
}

function parsePayload(stdout: string): ParsedPayload | undefined {
  const marker = stdout.lastIndexOf(RESULT_MARKER);
  if (marker === -1) return undefined;
  const json = stdout.slice(marker + RESULT_MARKER.length).trim();
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed !== null && typeof parsed === 'object') return parsed as ParsedPayload;
    return undefined;
  } catch {
    return undefined;
  }
}

/** The one-tool-that-does-everything, for agents that prefer code over tools. */
export function createCodeTool(options: CodeToolOptions = {}): ToolDefinition<any> {
  const cwd = options.cwd ?? process.cwd();
  const timeoutMs = options.timeoutMs ?? 30_000;
  const memoryMb = options.memoryMb ?? 256;

  return defineTool({
    name: 'run_js',
    outcomeUnknown: (value) => {
      const result = value as CodeRunResult;
      return result.timedOut === true || result.aborted === true || result.outcomeUnknown === true;
    },
    isError: (value) => {
      const result = value as CodeRunResult;
      // A child-process failure (syntax error, thrown error, non-zero exit) is
      // returned as `ok:false` rather than thrown, so it must be surfaced to the
      // loop as an error result. Timeouts/outcomeUnknown are already covered by
      // outcomeUnknown above; this also covers the plain `ok:false` case.
      return result.ok === false;
    },
    description: [
      'Run JavaScript in a fresh Node process and return its result. This single tool can do anything the other tools do:',
      'files (fs, fsp, path), network (fetch), processes (cp), computation (any npm-free JS).',
      'Available in scope: fs, fsp, path, os, cp, require, fetch, process. Use `return` to send a value back.',
      'Prefer it for multi-step work (loops, branching, several files at once); prefer read/write for single simple operations.',
      'Always provide description: a short task label in the user’s language explaining what this script will do, without secrets or code.',
      'console.* output is captured and returned separately. Runs with a timeout and a bounded heap.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description:
            'Async function body JS. Example: `const f = await fsp.readFile("a.txt","utf8"); return { lines: f.split("\\n").length };`',
          minLength: 1,
        },
        description: {
          type: 'string',
          description: 'Brief user-facing task label in the user’s language, e.g. 查询上海天气 or 运行测试. Describe intent, not progress; omit secrets and code.',
          maxLength: 120,
        },
        timeoutMs: {
          type: 'integer',
          description: `Timeout in milliseconds (default ${timeoutMs}, max 120000)`,
          minimum: 100,
          maximum: 120_000,
        },
      },
      required: ['code'],
      additionalProperties: false,
    },
    execute: async (args: { code: string; description?: string; timeoutMs?: number }, context) => {
      if (args.code.trim() === '') throw new ToolInputError('code 不能为空。', 'feedback.emptyCode');
      const result = await runCode(args.code, {
        cwd,
        timeoutMs: Math.min(120_000, Math.max(100, args.timeoutMs ?? timeoutMs)),
        memoryMb,
        signal: context.signal,
      });
      if (result.errorKey === 'feedback.codeCleanup') {
        if (context.translate && result.error) result.error.message = tryTranslate(context.translate, result.errorKey) ?? result.error.message;
        delete result.errorKey;
      }
      return result.outcomeUnknown ? boundInterruptedResult(result, context.translate) : result;
    },
  });
}


