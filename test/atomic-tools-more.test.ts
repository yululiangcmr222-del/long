import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, unlinkSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

interface ToolEnvelope {
  isError: boolean;
  content: string;
}

function parse(result: ToolEnvelope): Record<string, any> {
  return JSON.parse(result.content) as Record<string, any>;
}

before(() => {
  workspace = mkdtempSync(join(tmpdir(), 'harness-atomic-more-'));
  registry = new ToolRegistry(createAtomicTools({ workspace }));
});

after(() => {
  rmSync(workspace, { recursive: true, force: true });
});

describe('edit', () => {
  test('read then multiline edit works for LF and CRLF, preserving BOM and surrounding bytes', async () => {
    for (const eol of ['\n', '\r\n']) {
      const file = join(workspace, 'eol.txt');
      writeFileSync(file, '\uFEFF前😀' + eol + 'alpha' + eol + 'beta' + eol + '尾');
      const read = parse(await registry.execute(call('read', { path: 'eol.txt', offset: 2, limit: 2 }), context));
      const result = await registry.execute(call('edit', {
        path: 'eol.txt', oldText: read.content, newText: 'one\ntwo',
      }), context);
      assert.equal(result.isError, false);
      assert.deepEqual(readFileSync(file), Buffer.from('\uFEFF前😀' + eol + 'one' + eol + 'two' + eol + '尾'));
      const single = await registry.execute(call('edit', { path: 'eol.txt', oldText: '尾', newText: 'x\r\ny' }), context);
      assert.equal(single.isError, false);
      assert.equal(readFileSync(file, 'utf8'), '\uFEFF前😀' + eol + 'one' + eol + 'two' + eol + 'x' + eol + 'y');
    }
  });

  test('normalizes match ambiguity and preserves local mixed line endings with all=true', async () => {
    const file = join(workspace, 'mixed.txt');
    const original = 'a\r\nb\r\nKEEP\na\nb';
    writeFileSync(file, original);
    const ambiguous = await registry.execute(call('edit', { path: 'mixed.txt', oldText: 'a\r\nb', newText: 'x\ny' }), context);
    assert.equal(ambiguous.isError, true);
    assert.equal(readFileSync(file, 'utf8'), original);
    const result = await registry.execute(call('edit', { path: 'mixed.txt', oldText: 'a\nb', newText: 'x\ny', all: true }), context);
    assert.equal(result.isError, false);
    assert.equal(readFileSync(file, 'utf8'), 'x\r\ny\r\nKEEP\nx\ny');
  });

  test('CRLF batch spans use original offsets and failures do not write', async () => {
    const file = join(workspace, 'crlf-batch.txt');
    const original = 'a\r\nb\r\nc\r\nd';
    for (const edits of [
      [{ oldText: 'a\nb', newText: 'x' }, { oldText: 'b\nc', newText: 'y' }],
      [{ oldText: 'a\nb', newText: 'x' }, { oldText: 'absent', newText: 'y' }],
    ]) {
      writeFileSync(file, original);
      const result = await registry.execute(call('edit', { path: 'crlf-batch.txt', edits }), context);
      assert.equal(result.isError, true);
      assert.deepEqual(readFileSync(file), Buffer.from(original));
    }
    const result = await registry.execute(call('edit', { path: 'crlf-batch.txt', edits: [
      { oldText: 'a\nb', newText: '$&\nx' }, { oldText: 'c\nd', newText: 'y\nz' },
    ] }), context);
    assert.equal(result.isError, false);
    assert.equal(readFileSync(file, 'utf8'), '$&\r\nx\r\ny\r\nz');
  });

  test('batches original-file matches and treats replacement dollars literally', async () => {
    writeFileSync(join(workspace, 'batch.txt'), 'alpha beta');
    const result = await registry.execute(call('edit', {
      path: 'batch.txt', edits: [
        { oldText: 'alpha', newText: 'beta' },
        { oldText: 'beta', newText: '$& $$' },
      ],
    }), context);
    assert.equal(result.isError, false);
    assert.equal(parse(result).replacements, 2);
    assert.equal(readFileSync(join(workspace, 'batch.txt'), 'utf8'), 'beta $& $$');
  });

  test('rejects overlap or a missing later edit without writing partial changes', async () => {
    for (const edits of [
      [{ oldText: 'abc', newText: 'x' }, { oldText: 'bc', newText: 'y' }],
      [{ oldText: 'abc', newText: 'x' }, { oldText: 'missing', newText: 'y' }],
    ]) {
      writeFileSync(join(workspace, 'invalid-batch.txt'), 'abcdef');
      const result = await registry.execute(call('edit', { path: 'invalid-batch.txt', edits }), context);
      assert.equal(result.isError, true);
      assert.equal(readFileSync(join(workspace, 'invalid-batch.txt'), 'utf8'), 'abcdef');
    }
  });

  test('replaces one unique fragment', async () => {
    writeFileSync(join(workspace, 'edit.ts'), 'const a = 1;\nconst b = 2;\n');

    const result = await registry.execute(
      call('edit', { path: 'edit.ts', oldText: 'const b = 2;', newText: 'const b = 20;' }),
      context,
    );
    assert.equal(result.isError, false);
    const payload = parse(result);
    assert.equal(payload.replacements, 1);
    assert.equal(payload.occurrences, 1);

    const read = parse(await registry.execute(call('read', { path: 'edit.ts' }), context));
    assert.match(read['content'], /const b = 20;/);
  });

  test('refuses an ambiguous fragment unless all=true', async () => {
    writeFileSync(join(workspace, 'dup.txt'), 'foo\nfoo\n');

    const ambiguous = await registry.execute(
      call('edit', { path: 'dup.txt', oldText: 'foo', newText: 'bar' }),
      context,
    );
    assert.equal(ambiguous.isError, true);
    assert.match(ambiguous.content, /出现 2 次/);

    const all = await registry.execute(
      call('edit', { path: 'dup.txt', oldText: 'foo', newText: 'bar', all: true }),
      context,
    );
    assert.equal(all.isError, false);
    assert.equal(parse(all).replacements, 2);
  });

  test('ambiguity identifies the batch item and match lines without writing', async () => {
    for (const eol of ['\n', '\r\n']) {
      const original = ['header', 'foo', 'middle', 'foo'].join(eol);
      writeFileSync(join(workspace, 'diagnostic.txt'), original);
      const result = await registry.execute(call('edit', {
        path: 'diagnostic.txt', edits: [
          { oldText: 'header', newText: 'changed' },
          { oldText: 'foo', newText: 'bar' },
        ],
      }), context);
      assert.equal(result.isError, true);
      assert.match(result.content, /diagnostic\.txt: edits\[1\]\.oldText/);
      assert.match(result.content, /匹配起始行：2, 4/);
      assert.equal(readFileSync(join(workspace, 'diagnostic.txt'), 'utf8'), original);
    }
  });

  test('ambiguity limits match locations and handles multiple matches on one line', async () => {
    writeFileSync(join(workspace, 'many-matches.txt'), 'foo foo\n' + 'foo\n'.repeat(10));
    const result = await registry.execute(call('edit', {
      path: 'many-matches.txt', oldText: 'foo', newText: 'bar',
    }), context);
    assert.equal(result.isError, true);
    assert.match(result.content, /出现 12 次/);
    assert.match(result.content, /匹配起始行：1, 1, 2, 3, 4, 5, 6, 7, 8, 9（仅显示前 10 处）/);
  });

  test('overlap and missing matches identify the offending edits', async () => {
    const file = join(workspace, 'diagnostic-batch.txt');
    writeFileSync(file, 'abcdef');
    for (const [oldText, expected] of [
      ['bc', /diagnostic-batch\.txt: edits\[0\] 与 edits\[1\] 替换区域重叠/],
      ['absent', /diagnostic-batch\.txt: edits\[1\] 未找到/],
    ] as const) {
      const result = await registry.execute(call('edit', {
        path: 'diagnostic-batch.txt', edits: [
          { oldText: 'abc', newText: 'x' }, { oldText, newText: 'y' },
        ],
      }), context);
      assert.equal(result.isError, true);
      assert.match(result.content, expected);
      assert.equal(readFileSync(file, 'utf8'), 'abcdef');
    }
  });

  test('reports a missing fragment as an error', async () => {
    writeFileSync(join(workspace, 'missing.txt'), 'hello');
    const result = await registry.execute(
      call('edit', { path: 'missing.txt', oldText: 'nope', newText: 'x' }),
      context,
    );
    assert.equal(result.isError, true);
    assert.match(result.content, /未找到/);
  });
});

describe('stat / move / delete', () => {
  test('reports existence, type and size', async () => {
    writeFileSync(join(workspace, 'stat.txt'), 'abc');

    const existing = parse(await registry.execute(call('stat', { path: 'stat.txt' }), context));
    assert.equal(existing['exists'], true);
    assert.equal(existing['type'], 'file');
    assert.equal(existing['size'], 3);

    const missing = await registry.execute(call('stat', { path: 'no-such-file.txt' }), context);
    assert.equal(missing.isError, false);
    assert.equal(parse(missing)['exists'], false);
  });

  test('moves a file and creates destination directories', async () => {
    writeFileSync(join(workspace, 'move-me.txt'), 'payload');
    const moved = await registry.execute(
      call('move', { from: 'move-me.txt', to: 'nested/deeper/moved.txt' }),
      context,
    );
    assert.equal(moved.isError, false);

    const oldPath = parse(await registry.execute(call('stat', { path: 'move-me.txt' }), context));
    assert.equal(oldPath['exists'], false);
    const newPath = parse(await registry.execute(call('read', { path: 'nested/deeper/moved.txt' }), context));
    assert.match(newPath['content'], /payload/);
  });

  test('refuses to delete a non-empty directory without recursive', async () => {
    mkdirSync(join(workspace, 'full-dir'), { recursive: true });
    writeFileSync(join(workspace, 'full-dir', 'child.txt'), 'x');

    const refused = await registry.execute(call('delete', { path: 'full-dir' }), context);
    assert.equal(refused.isError, true);
    assert.match(refused.content, /目录非空/);

    const deleted = await registry.execute(call('delete', { path: 'full-dir', recursive: true }), context);
    assert.equal(deleted.isError, false);
    const after = parse(await registry.execute(call('stat', { path: 'full-dir' }), context));
    assert.equal(after['exists'], false);
  });

  test('deletes a single file', async () => {
    writeFileSync(join(workspace, 'bye.txt'), 'x');
    const deleted = await registry.execute(call('delete', { path: 'bye.txt' }), context);
    assert.equal(deleted.isError, false);
    assert.equal(parse(deleted)['deleted'], true);
  });
});

describe('search', () => {
  test('finds regex matches with file and line, honoring glob and ignores', async () => {
    mkdirSync(join(workspace, 'src'), { recursive: true });
    mkdirSync(join(workspace, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(workspace, 'src', 'a.ts'), 'line one\n// TODO: fix me\nline three\n');
    writeFileSync(join(workspace, 'src', 'b.js'), '// todo in javascript\n');
    writeFileSync(join(workspace, 'node_modules', 'pkg', 'c.ts'), '// TODO: hidden\n');

    const result = await registry.execute(call('search', { pattern: 'TODO', glob: '*.ts' }), context);
    assert.equal(result.isError, false);
    const payload = parse(result);
    const matches = payload['matches'] as Array<{ file: string; line: number; text: string }>;
    assert.equal(matches.length, 1);
    assert.match(matches[0]?.file ?? '', /a\.ts$/);
    assert.equal(matches[0]?.line, 2);
    assert.match(matches[0]?.text ?? '', /TODO/);
  });

  test('reports an invalid regular expression', async () => {
    const result = await registry.execute(call('search', { pattern: '[' }), context);
    assert.equal(result.isError, true);
    assert.match(result.content, /正则表达式无效/);
  });
});

describe('http_request', () => {
  test('a sent write with no response has unknown outcome; a read or pre-aborted write does not', async () => {
    const methods: string[] = [];
    const server = createServer(req => { methods.push(req.method!); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/pending`;
    try {
      const write = await registry.execute(call('http_request', { url, method: 'POST', timeoutMs: 500 }), context);
      assert.deepEqual(methods, ['POST']);
      assert.equal(write.outcomeUnknown, true);
      assert.equal(write.isError, true);
      const read = await registry.execute(call('http_request', { url, timeoutMs: 100 }), context);
      assert.equal(read.isError, true);
      assert.equal(read.outcomeUnknown, undefined);
      const cancelled = await registry.execute(call('http_request', { url, method: 'POST' }), { ...context, signal: AbortSignal.abort() });
      assert.equal(cancelled.outcomeUnknown, undefined);
      assert.deepEqual(methods, ['POST', 'GET']);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
  test('returns status, headers and body, and sends a POST body', async () => {
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        response.writeHead(201, { 'content-type': 'application/json', 'x-test': 'yes' });
        response.end(JSON.stringify({ method: request.method, body, ok: true }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const get = await registry.execute(
        call('http_request', { url: `http://127.0.0.1:${port}/hello` }),
        context,
      );
      assert.equal(get.isError, false);
      const payload = parse(get);
      assert.equal(payload['status'], 201);
      assert.equal(payload['headers']['x-test'], 'yes');
      assert.match(payload['body'], /"ok":true/);

      const post = await registry.execute(
        call('http_request', { url: `http://127.0.0.1:${port}/echo`, method: 'POST', body: 'ping' }),
        context,
      );
      assert.equal(parse(post)['body'].includes('ping'), true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('caps raw responses by default and allows an explicit larger read', async () => {
    const body = 'x'.repeat(20_000);
    const server = createServer((_request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/`;
    try {
      const capped = parse(await registry.execute(call('http_request', { url }), context));
      assert.equal(capped['body'].length, 16 * 1024);
      assert.equal(capped['truncated'], true);
      const full = parse(await registry.execute(call('http_request', { url, maxBytes: 24_000 }), context));
      assert.equal(full['body'], body);
      assert.equal(full['truncated'], false);
      const invalid = await registry.execute(call('http_request', { url, maxBytes: 0 }), context);
      assert.equal(invalid.isError, true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('rejects non-http protocols', async () => {
    const result = await registry.execute(call('http_request', { url: 'ftp://example.com/x' }), context);
    assert.equal(result.isError, true);
    assert.match(result.content, /只支持 http/);
  });
});

describe('globToRegExp', () => {
  test('handles *, ** and ?', () => {
    assert.equal(globToRegExp('*.ts').test('a.ts'), true);
    assert.equal(globToRegExp('*.ts').test('dir/a.ts'), false);
    assert.equal(globToRegExp('src/**/*.ts').test('src/a/b/c.ts'), true);
    assert.equal(globToRegExp('src/**/*.ts').test('src/a.ts'), true);
    assert.equal(globToRegExp('file?.md').test('file1.md'), true);
    assert.equal(globToRegExp('*.{ts,js}').test('main.js'), true);
  });
});

describe('open workspace mode', () => {
  test('restrictToWorkspace=false allows paths outside the workspace', async () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'harness-open-'));
    const outside = join(tmpdir(), `harness-outside-${Date.now()}.txt`);
    const openRegistry = new ToolRegistry(
      createAtomicTools({ workspace: sandbox, restrictToWorkspace: false, allowShell: false }),
    );

    try {
      const write = await openRegistry.execute(
        call('write', { path: outside, content: 'outside the box' }),
        context,
      );
      assert.equal(write.isError, false);

      const read = await openRegistry.execute(call('read', { path: outside }), context);
      assert.equal(read.isError, false);
      assert.match(parse(read)['content'], /outside the box/);
      unlinkSync(outside);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
