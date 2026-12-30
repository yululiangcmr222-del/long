import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ToolRegistry } from '@long/agent-core';
import { createAtomicTools } from '@long/coding-agent';
import type { ToolCall } from '@long/ai';

let workspace: string;
let registry: ToolRegistry;

const context = {
  toolCallId: 'call_1',
  signal: new AbortController().signal,
  messages: [],
};

function call(name: string, args: Record<string, unknown>, timeoutMs?: number): ToolCall {
  return {
    id: 'call_1',
    name,
    arguments: args as ToolCall['arguments'],
    rawArguments: JSON.stringify(args),
  };
}

interface CodeEnvelope {
  ok: boolean;
  result?: unknown;
  logs?: string[];
  error?: { name: string; message: string };
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  terminationRequested?: boolean;
  cleanupConfirmed?: boolean;
  cleanupTimedOut?: boolean;
  outcomeUnknown?: boolean;
}

before(() => {
  workspace = mkdtempSync(join(tmpdir(), 'harness-code-'));
  registry = new ToolRegistry(createAtomicTools({ workspace }));
});

after(() => {
  rmSync(workspace, { recursive: true, force: true });
});

describe('run_js', () => {
  test('returns a computed value', async () => {
    const result = await registry.execute(call('run_js', { code: 'return 6 * 7;', description: '计算结果' }), context);
    assert.equal(result.isError, false);
    const payload = JSON.parse(result.content) as CodeEnvelope;
    assert.equal(payload.ok, true);
    assert.equal(payload.result, 42);
    assert.equal(payload.exitCode, 0);
  });

  test('runs with the workspace as cwd and has node modules in scope', async () => {
    const result = await registry.execute(
      call('run_js', {
        code: [
          'await fsp.writeFile("from-code.txt", "written by run_js", "utf8");',
          'const text = await fsp.readFile("from-code.txt", "utf8");',
          'return { cwd: process.cwd(), text, hasFs: typeof fs.readFileSync === "function" };',
        ].join('\n'),
      }),
      context,
    );
    const payload = JSON.parse(result.content) as CodeEnvelope;
    assert.equal(payload.ok, true);
    const value = payload.result as { cwd: string; text: string; hasFs: boolean };
    assert.equal(value.text, 'written by run_js');
    assert.equal(value.hasFs, true);
    assert.equal(readFileSync(join(workspace, 'from-code.txt'), 'utf8'), 'written by run_js');
  });

  test('captures console output separately', async () => {
    const result = await registry.execute(
      call('run_js', { code: 'console.log("hello"); console.error("oops"); return null;' }),
      context,
    );
    const payload = JSON.parse(result.content) as CodeEnvelope;
    assert.equal(payload.ok, true);
    assert.deepEqual(payload.logs, ['log: hello', 'error: oops']);
  });

  test('reports a thrown error with name and message', async () => {
    const result = await registry.execute(
      call('run_js', { code: 'throw new Error("boom");' }),
      context,
    );
    const payload = JSON.parse(result.content) as CodeEnvelope;
    assert.equal(payload.ok, false);
    assert.equal(payload.error?.name, 'Error');
    assert.match(payload.error?.message ?? '', /boom/);
    assert.equal(payload.exitCode, 0);
    assert.equal(result.isError, true);
  });

  test('reports a syntax error from the child process', async () => {
    const result = await registry.execute(call('run_js', { code: 'return (;' }), context);
    const payload = JSON.parse(result.content) as CodeEnvelope;
    assert.equal(payload.ok, false);
    assert.notEqual(payload.exitCode, 0);
    assert.match(result.content, /SyntaxError|Unexpected|error/i);
    assert.equal(result.isError, true);
  });

  test('marks a JS syntax error from a real newline in a string literal as an error result', async () => {
    // Regression: a literal LF inside a JS string literal makes the child throw
    // SyntaxError. runCode returns ok:false (not a throw), so the tool must
    // surface it via isError. The structured content must be preserved.
    const code = 'const s = "a\nb"; return s;';
    const result = await registry.execute(call('run_js', { code }), context);
    const payload = JSON.parse(result.content) as CodeEnvelope;
    assert.equal(payload.ok, false);
    assert.match(result.content, /SyntaxError/);
    assert.equal(result.isError, true);
  });

  test('keeps a successful computation as a non-error result', async () => {
    const result = await registry.execute(call('run_js', { code: 'return 6 * 7;' }), context);
    assert.equal(result.isError, false);
  });

  test('kills code that exceeds the timeout', async () => {
    const result = await registry.execute(
      call('run_js', { code: 'await new Promise((resolve) => setTimeout(resolve, 5000)); return "late";', timeoutMs: 400 }),
      context,
    );
    const payload = JSON.parse(result.content) as CodeEnvelope;
    assert.equal(payload.timedOut, true);
    assert.equal(payload.ok, false);
    assert.equal(payload.terminationRequested, true);
    assert.equal(payload.cleanupConfirmed, undefined);
    assert.equal(payload.cleanupTimedOut, undefined);
    assert.equal(payload.outcomeUnknown, true);
    assert.equal(result.outcomeUnknown, true);
    assert.ok(payload.durationMs >= 0);
  });

  test('keeps interruption diagnostics parseable when the child already wrote a large result', async () => {
    const result = await registry.execute(call('run_js', {
      code: 'setInterval(() => {}, 1000); console.log("keep me"); return "x".repeat(150000);',
      timeoutMs: 2500,
    }), { ...context, translate: key => key === 'feedback.codeOutputOmitted' ? '输出已省略' : key });
    const payload = JSON.parse(result.content);
    assert.equal(payload.timedOut, true);
    assert.equal(payload.cleanupConfirmed, undefined);
    assert.equal(payload.outcomeUnknown, true);
    assert.equal(result.isError, true);
    assert.equal(payload.result, null);
    assert.deepEqual(payload.logs, ['log: keep me']);
    assert.equal(payload.warning, '输出已省略');
  });

  test('can be the only tool', () => {
    const minimal = new ToolRegistry(createAtomicTools({ workspace, only: ['run_js'] }));
    assert.deepEqual(minimal.names(), ['run_js']);
  });

  test('is omitted when allowCode is false', () => {
    const noCode = new ToolRegistry(createAtomicTools({ workspace, allowCode: false }));
    assert.ok(!noCode.names().includes('run_js'));
  });
});
