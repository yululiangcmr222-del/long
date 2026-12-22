import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ToolRegistry } from '@long/agent-core';
import { createAtomicTools, globToRegExp } from '@long/coding-agent';
import type { ToolCall } from '@long/ai';

let workspace: string;
let registry: ToolRegistry;

const context = {
  toolCallId: 'call_1',
  signal: new AbortController().signal,
  messages: [],
};

function call(name: string, args: Record<string, unknown>): ToolCall {
  return { id: 'call_1', name, arguments: args as ToolCall['arguments'], rawArguments: JSON.stringify(args) };
}

before(() => {
  workspace = mkdtempSync(join(tmpdir(), 'harness-atomic-'));
  registry = new ToolRegistry(createAtomicTools({ workspace }));
});

after(() => {
  // Windows can retain directory handles briefly after process-tree termination.
  rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('write limit renders byte counts in the execution language', async () => {
  const tools = new ToolRegistry(createAtomicTools({ workspace, maxWriteBytes: 2 }));
  const { createLocale } = await import('@long/shared/i18n');
  const locale = createLocale();
  for (const language of ['zh-CN', 'en']) {
    locale.setLocale(language);
    const result = await tools.execute(call('write', { path: 'limit.txt', content: 'abc' }), { ...context, translate: locale.t });
    assert.equal(result.failure, undefined);
    assert.match(result.content, language === 'en' ? /Content size \(3 bytes\)/ : /内容 3 字节/);
  }
});

test('compact model views preserve file text and shell diagnostics', async () => {
  const body = 'quotes " and \\ slash\n第二行';
  writeFileSync(join(workspace, 'model-view.txt'), body);
  const read = await registry.execute(call('read', { path: 'model-view.txt' }), context);
  assert.equal(JSON.parse(read.content).content, body);
  assert.ok(read.modelContent?.endsWith(body));
  const bash = createAtomicTools({ workspace }).find((tool) => tool.name === 'bash')!;
  const value = { command: 'private command', cwd: workspace, exitCode: 1, stdout: body, stderr: 'failure',
    timedOut: true, aborted: true, cleanupConfirmed: true, outcomeUnknown: true, stdoutTruncated: true, stderrTruncated: true,
    outputFile: '/tmp/output.log', outputFileTruncated: true, warning: 'incomplete output' };
  const compact = bash.renderForModel!(value, 100_000);
  for (const text of [body, 'failure', 'exitCode=1', 'timedOut=true', 'aborted=true', 'cleanupConfirmed=true', 'outcomeUnknown=true', 'stdoutTruncated=true', 'stderrTruncated=true', 'outputFileTruncated=true', '/tmp/output.log', 'incomplete output']) assert.ok(compact.includes(text));
  assert.ok(!compact.includes(value.command));
  assert.equal(bash.renderForModel!({ ...value, stdout: 'ok', stderr: '', exitCode: 0, timedOut: false, aborted: false, cleanupConfirmed: false, outcomeUnknown: false,
    stdoutTruncated: false, stderrTruncated: false, outputFile: undefined, outputFileTruncated: false, warning: undefined }, 100_000), 'ok');
});

test('edit persists bounded diff while keeping model output compact', async () => {
  writeFileSync(join(workspace, 'diff.txt'), 'a\r\nb\r\na\r\n');
  const result = await registry.execute(call('edit', { path: 'diff.txt', oldText: 'a', newText: 'A', all: true }), context);
  assert.equal(result.isError, false);
  const payload = JSON.parse(result.content);
  assert.ok(payload.diff.rows.some((row: any) => row.oldText === 'a' && row.newText === 'A'));
  assert.equal(payload.replacements, 2);
  assert.equal(JSON.parse(result.modelContent!).replacements, 2);
  assert.equal(JSON.parse(result.modelContent!).diff, undefined);
  assert.equal(readFileSync(join(workspace, 'diff.txt'), 'utf8'), 'A\r\nb\r\nA\r\n');
});

test('file tools expose generic names without legacy aliases', async () => {
  const names = registry.specs().map((tool) => tool.name);
  for (const name of ['read', 'write', 'edit', 'list', 'search', 'stat', 'move', 'delete']) {
    assert.ok(names.includes(name), `missing ${name}`);
  }
  assert.ok(!names.some((name) => name.startsWith('fs_')));
  const legacy = await registry.execute(call('fs_read', { path: 'anything' }), context);
  assert.equal(legacy.isError, true);
});

describe('write / read', () => {
  test('writes then reads a file', async () => {
    const written = await registry.execute(call('write', { path: 'notes/todo.md', content: 'first\nsecond\n' }), context);
    assert.equal(written.isError, false);
    const writePayload = JSON.parse(written.content) as { path: string; bytesWritten: number };
    assert.equal(writePayload.path, join('notes', 'todo.md'));
    assert.equal(writePayload.bytesWritten, 13);

    const read = await registry.execute(call('read', { path: 'notes/todo.md' }), context);
    assert.equal(read.isError, false);
    const payload = JSON.parse(read.content) as { content: string; totalLines: number; truncated: boolean };
    assert.equal(payload.content.startsWith('first\nsecond'), true);
    assert.equal(payload.totalLines, 3); // trailing newline produces an empty last line
    assert.equal(payload.truncated, false);
  });

  test('pages through lines with offset and limit', async () => {
    const lines = Array.from({ length: 10 }, (_, index) => `line-${index + 1}`).join('\n');
    await registry.execute(call('write', { path: 'many.txt', content: lines }), context);

    const read = await registry.execute(call('read', { path: 'many.txt', offset: 3, limit: 2 }), context);
    const payload = JSON.parse(read.content) as { content: string; truncated: boolean; offset: number };
    assert.equal(payload.offset, 3);
    assert.equal(payload.content, 'line-3\nline-4');
    assert.equal(payload.truncated, true);
    assert.ok(read.modelContent?.endsWith('line-4\n[Continue with offset=5]'));
    const last = await registry.execute(call('read', { path: 'many.txt', offset: 5 }), context);
    assert.ok(last.modelContent?.endsWith('line-10'));
  });

  test('character-limited reads resume at the first unseen line, including empty lines', async () => {
    const small = new ToolRegistry(createAtomicTools({ workspace }), { maxResultChars: 100 });
    const lines = ['', '中'.repeat(30), 'x'.repeat(40), ''];
    writeFileSync(join(workspace, 'page.txt'), lines.join('\r\n'));
    const page = async (offset: number) => (await small.execute(call('read', { path: 'page.txt', offset }), context)).modelContent;
    assert.equal(await page(1), `[page.txt: offset=1, lines=2, total=4]\n\n${lines[1]}\n[Continue with offset=3]`);
    assert.equal(await page(3), `[page.txt: offset=3, lines=2, total=4]\n${lines[2]}\n`);
    assert.equal(await page(5), '[EOF: 4 lines]');
    writeFileSync(join(workspace, 'page.txt'), `ok\n${'x'.repeat(101)}\nlast`);
    assert.ok((await page(1))?.endsWith('ok\n[Continue with offset=2]'));
    assert.match((await page(2))!, /Line 2.*Bash.*chunks/);
  });

  test('appends in append mode', async () => {
    await registry.execute(call('write', { path: 'log.txt', content: 'a\n' }), context);
    await registry.execute(call('write', { path: 'log.txt', content: 'b\n', mode: 'append' }), context);
    const read = await registry.execute(call('read', { path: 'log.txt' }), context);
    const payload = JSON.parse(read.content) as { content: string };
    assert.equal(payload.content.startsWith('a\nb'), true);
  });

  test('rejects binary files', async () => {
    writeFileSync(join(workspace, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02]));
    const read = await registry.execute(call('read', { path: 'blob.bin' }), context);
    assert.equal(read.isError, true);
    assert.match(read.content, /二进制/);
  });

  test('reports a missing file as an error result', async () => {
    const read = await registry.execute(call('read', { path: 'nope.txt' }), context);
    assert.equal(read.isError, true);
  });

  test('enforces the write size cap', async () => {
    const small = new ToolRegistry(createAtomicTools({ workspace, maxWriteBytes: 4 }));
    const written = await small.execute(call('write', { path: 'big.txt', content: '12345' }), context);
    assert.equal(written.isError, true);
    assert.match(written.content, /超过单次写入上限/);
  });
});

describe('list', () => {
  test('lists directories first with types and sizes', async () => {
    const listed = await registry.execute(call('list', { path: '.' }), context);
    assert.equal(listed.isError, false);
    const payload = JSON.parse(listed.content) as {
      path: string;
      entries: Array<{ name: string; type: string; size: number }>;
    };
    assert.equal(payload.path, '.');

    const types = payload.entries.map((entry) => entry.type);
    const firstFile = types.indexOf('file');
    const lastDir = types.lastIndexOf('dir');
    assert.ok(lastDir < firstFile, 'directories must come before files');

    const notes = payload.entries.find((entry) => entry.name === 'notes');
    assert.equal(notes?.type, 'dir', 'the notes directory should be listed');
    const many = payload.entries.find((entry) => entry.name === 'many.txt');
    assert.equal(many?.type, 'file');
    assert.ok((many?.size ?? 0) > 0);
  });

  test('lists an empty directory', async () => {
    await registry.execute(call('write', { path: 'empty/.keep', content: '' }), context);
    const listed = await registry.execute(call('list', { path: 'empty' }), context);
    const payload = JSON.parse(listed.content) as { entries: Array<{ name: string }> };
    assert.deepEqual(
      payload.entries.map((entry) => entry.name),
      ['.keep'],
    );
  });
});

describe('workspace confinement', () => {
  test('rejects parent-directory traversal', async () => {
    const write = await registry.execute(call('write', { path: '../escape.txt', content: 'x' }), context);
    assert.equal(write.isError, true);
    assert.match(write.content, /超出工作区/);

    const read = await registry.execute(call('read', { path: '../../etc/passwd' }), context);
    assert.equal(read.isError, true);
  });

  test('rejects absolute paths outside the workspace', async () => {
    const outside = join(tmpdir(), 'harness-outside.txt');
    const write = await registry.execute(call('write', { path: outside, content: 'x' }), context);
    assert.equal(write.isError, true);
    assert.match(write.content, /超出工作区/);
  });

  test('accepts absolute paths inside the workspace', async () => {
    const inside = join(workspace, 'absolute.txt');
    const write = await registry.execute(call('write', { path: inside, content: 'ok' }), context);
    assert.equal(write.isError, false);
  });

  test('rejects a shell cwd outside the workspace', async () => {
    const result = await registry.execute(call('bash', { command: 'echo hi', cwd: '..' }), context);
    assert.equal(result.isError, true);
    assert.match(result.content, /超出工作区/);
  });
});

describe('shell', () => {
  test('describes the actual platform shell rather than implying PowerShell', () => {
    const shell = createAtomicTools().find((tool) => tool.name === 'bash')!;
    assert.match(shell.description, /Always Bash/);
    assert.match(JSON.stringify(shell.parameters), /no default timeout/);
    assert.match(JSON.stringify(shell.parameters), /2147483647/);
    assert.ok(!JSON.stringify(shell.parameters).includes('Get-PSDrive'));
  });

  test('captures stdout and the exit code', async () => {
    const result = await registry.execute(
      call('bash', { command: 'node -e "console.log(\'hello from shell\')"' }),
      context,
    );
    assert.equal(result.isError, false);
    const payload = JSON.parse(result.content) as {
      exitCode: number;
      stdout: string;
      stderr: string;
      timedOut: boolean;
      durationMs: number;
    };
    assert.equal(payload.exitCode, 0);
    assert.match(payload.stdout, /hello from shell/);
    assert.equal(payload.timedOut, false);
    assert.ok(payload.durationMs >= 0);
  });

  test('returns non-zero exit codes as data, not tool failure', async () => {
    const result = await registry.execute(call('bash', { command: 'node -e "process.exit(3)"' }), context);
    assert.equal(result.isError, false);
    const payload = JSON.parse(result.content) as { exitCode: number };
    assert.equal(payload.exitCode, 3);
  });

  test('kills a command that exceeds its timeout', async () => {
    const started = Date.now();
    const result = await registry.execute(
      call('bash', { command: 'node -e "setTimeout(() => console.log(\'late\'), 30000)"', timeoutMs: 400 }),
      context,
    );
    assert.equal(result.isError, true);
    const payload = JSON.parse(result.content) as {
      timedOut: boolean;
      stdout: string;
      durationMs: number;
      terminationRequested: boolean;
      cleanupConfirmed?: boolean;
      cleanupTimedOut?: boolean;
      warning?: string;
    };
    assert.equal(payload.timedOut, true);
    assert.equal(payload.terminationRequested, true);
    assert.ok(payload.durationMs >= 400);
    assert.equal(payload.cleanupTimedOut, undefined);
    if (process.platform === 'win32') {
      assert.equal(result.outcomeUnknown, undefined);
      assert.equal(payload.cleanupConfirmed, true);
      assert.match(payload.warning ?? '', /process tree was stopped/);
    } else {
      assert.equal(result.outcomeUnknown, true);
      assert.equal(payload.cleanupConfirmed, undefined);
      assert.match(payload.warning ?? '', /cleanup could not be confirmed/i);
    }
    assert.doesNotMatch(payload.stdout, /late/);
    // Cleanup has its own 5s deadline; the assertion must allow that documented grace period.
    assert.ok(Date.now() - started < 10000, 'timeout plus bounded cleanup must finish before the 30s command');
  });

  test('timeoutMs does not include the Windows guard startup', { skip: process.platform !== 'win32', timeout: 15000 }, async () => {
    const result = await registry.execute(
      call('bash', { command: 'printf guard-ready', timeoutMs: 1000 }),
      context,
    );
    assert.equal(result.isError, false);
    const payload = JSON.parse(result.content) as { timedOut: boolean; exitCode: number | null; stdout: string; durationMs: number };
    assert.equal(payload.timedOut, false, `immediate command timed out after ${payload.durationMs}ms`);
    assert.equal(payload.exitCode, 0);
    assert.equal(payload.stdout, 'guard-ready');
  });

  test('truncates large output', async () => {
    const small = new ToolRegistry(createAtomicTools({ workspace, maxOutputBytes: 100 }));
    const result = await small.execute(
      call('bash', { command: 'node -e "console.log(\'x\'.repeat(5000))"' }),
      context,
    );
    const payload = JSON.parse(result.content);
    try {
      assert.equal(payload.stdoutTruncated, true);
      assert.ok(Buffer.byteLength(payload.stdout.replace('\n[... output omitted ...]\n', '') + payload.stderr) <= 100);
      assert.match(payload.stdout, /output omitted/);
      assert.match(payload.warning, /head\/tail/);
      assert.equal(readFileSync(payload.outputFile, 'utf8').trim(), 'x'.repeat(5000));
      assert.equal(payload.outputFileTruncated, false);
    } finally { rmSync(dirname(payload.outputFile), { recursive: true, force: true }); }
  });

  test('runs Bash arrays and Unix find on every platform', async () => {
    const result = await registry.execute(call('bash', { command: 'items=(one two); printf "%s\\n" "${items[1]}"; find . -maxdepth 0' }), context);
    const payload = JSON.parse(result.content);
    assert.equal(payload.exitCode, 0);
    assert.match(payload.stdout, /two\r?\n\.\r?\n/);
  });

  test('keeps both ends of output and preserves stderr in the saved file', async () => {
    const small = new ToolRegistry(createAtomicTools({ workspace, maxOutputBytes: 100 }));
    const result = await small.execute(call('bash', { command: 'node -e "process.stdout.write(\'HEAD\'+\'x\'.repeat(5000)+\'TAIL\');process.stderr.write(\'ERROR\')"' }), context);
    const payload = JSON.parse(result.content);
    try {
      assert.ok(payload.stdout.startsWith('HEAD'));
      assert.ok(payload.stdout.endsWith('TAIL'));
      assert.equal(payload.stderr, 'ERROR');
      assert.match(readFileSync(payload.outputFile, 'utf8'), /ERROR/);
    } finally { rmSync(dirname(payload.outputFile), { recursive: true, force: true }); }
  });

  test('omits the shell tool when allowShell is false', () => {
    const sandboxed = new ToolRegistry(createAtomicTools({ workspace, allowShell: false }));
    assert.ok(!sandboxed.names().includes('bash'));
    assert.ok(sandboxed.names().includes('read'));
  });

  test('omits the http tool when allowNetwork is false', () => {
    const offline = new ToolRegistry(createAtomicTools({ workspace, allowNetwork: false }));
    assert.ok(!offline.names().includes('http_request'));
  });
});
