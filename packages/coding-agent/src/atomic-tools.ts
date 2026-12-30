/**
 * Atomic tools — the smallest composable primitives an agent needs to act on a
 * machine by itself. The rule: no per-task tools (weather, disk, deploy...),
 * only general capabilities the model can combine:
 *
 *   list  read  write  edit  stat  move  delete  search
 *   shell    http_request
 *
 * `shell` remains the universal escape hatch; the dedicated file tools exist so
 * common operations do not depend on shell quoting, encoding or platform quirks.
 *
 * Safety model:
 * - file paths are confined to `workspace` unless `restrictToWorkspace: false`
 * - symlinks are resolved, so a link cannot silently point outside
 * - read/write/output sizes are capped, shell has a hard timeout
 * - destructive operations (delete, move) are explicit, never implicit
 */
import { resolveBash } from './bash-path.ts';
import { launchShellCommand, watchProcessClose } from './process-control.ts';
import { existsSync, mkdtempSync, openSync, writeSync, closeSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { ToolDefinition } from '@long/agent-core';
import { createCodeTool } from './code-tool.ts';
import { defineTool, ToolInputError, tryTranslate } from '@long/agent-core';
import { buildEditDiff } from './edit-diff.ts';

export interface AtomicToolOptions {
  /** Root directory for file tools; also the default shell cwd. Defaults to `process.cwd()`. */
  workspace?: string;
  /**
   * Confine file tools to `workspace`. Defaults to `true`.
   * Set `false` to let the agent touch the whole filesystem (powerful, riskier).
   */
  restrictToWorkspace?: boolean;
  /** Expose the `shell` tool. Defaults to `true`. */
  allowShell?: boolean;
  /** Expose the `http_request` tool. Defaults to `true`. */
  allowNetwork?: boolean;
  /** Expose the `run_js` code tool. Defaults to `true`. */
  allowCode?: boolean;
  /** Keep only these tools, e.g. `['run_js']` for a single-tool agent. */
  only?: string[];
  codeTimeoutMs?: number;
  codeMemoryMb?: number;
  maxReadBytes?: number;
  maxWriteBytes?: number;
  maxOutputBytes?: number;
  maxResponseBytes?: number;
  shellTimeoutMs?: number;
  maxSearchFiles?: number;
}

/** Thrown when a path would escape the workspace. */
export class UnsafePathError extends ToolInputError {
  override name = 'UnsafePathError';
}

export interface ShellResult {
  command: string;
  cwd: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  aborted?: boolean;
  durationMs: number;
  terminationRequested?: boolean;
  /** The platform confirmed cleanup (currently the guarded Windows Job). POSIX/fallback never sets this. */
  cleanupConfirmed?: boolean;
  cleanupTimedOut?: boolean;
  outcomeUnknown?: boolean;
  outputFile?: string;
  outputFileTruncated?: boolean;
  warning?: string;
}

const DEFAULT_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.venv',
  'target',
]);

export function createAtomicTools(options: AtomicToolOptions = {}): ToolDefinition<any>[] {
  const root = resolve(options.workspace ?? process.cwd());
  const restrict = options.restrictToWorkspace !== false;
  const maxReadBytes = options.maxReadBytes ?? 512 * 1024;
  const maxWriteBytes = options.maxWriteBytes ?? 1024 * 1024;
  const maxOutputBytes = options.maxOutputBytes ?? 16 * 1024;
  const maxResponseBytes = options.maxResponseBytes ?? 256 * 1024;
  const shellTimeoutMs = options.shellTimeoutMs;
  const maxSearchFiles = options.maxSearchFiles ?? 2_000;

  let realRootPromise: Promise<string> | undefined;
  const realRoot = (): Promise<string> => (realRootPromise ??= realpath(root).catch(() => root));

  const safePath = (input: string): Promise<string> =>
    resolveSafePath(root, realRoot, input, restrict);
  const display = (absolute: string): string => {
    const rel = relative(root, absolute);
    return rel === '' ? '.' : rel;
  };

  const tools: ToolDefinition<any>[] = [
    defineTool({
      name: 'list',
      readOnly: true,
      description:
        'List a directory. Returns name, type (dir/file/other), size and modification time, directories first.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory path. Default "."' },
          limit: { type: 'integer', description: 'Maximum entries (default 200, max 1000)', minimum: 1, maximum: 1000 },
        },
        additionalProperties: false,
      },
      execute: async (args: { path?: string; limit?: number }) => {
        const directory = await safePath(args.path ?? '.');
        const limit = Math.min(1000, Math.max(1, args.limit ?? 200));
        const entries = await readdir(directory, { withFileTypes: true });
        const rows = await Promise.all(
          entries.slice(0, limit).map(async (entry) => {
            const absolute = resolve(directory, entry.name);
            let size = 0;
            let modifiedAt: string | undefined;
            try {
              const info = await stat(absolute);
              size = info.size;
              modifiedAt = info.mtime.toISOString();
            } catch {
              // Broken symlink or permission error: still list the name.
            }
            return {
              name: entry.name,
              type: entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other',
              size,
              ...(modifiedAt !== undefined ? { modifiedAt } : {}),
            };
          }),
        );
        rows.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
        return { path: display(directory), entries: rows, truncated: entries.length > limit };
      },
    }),

    defineTool({
      name: 'read',
      readOnly: true,
      promptGuidelines: ['用 read 检查文件，按需用 offset/limit 分页；读取足以理解行为的上下文，规则密集或互相引用的文件必要时完整读取。避免无目的重复读取，不得遗漏相关规则。'],
      renderForModel: (value, maxChars) => {
        const { path, offset, lines, totalLines, content } = value as {
          path: string; offset: number; lines: number; totalLines: number; content: string;
        };
        if (!lines) return `[EOF: ${totalLines} lines]`;
        // Include the continuation hint in the budget so the registry never cuts a page mid-line.
        let end = content.length;
        for (let count = lines; count > 0; count--) {
          const header = `[${path}: offset=${offset}, lines=${count}, total=${totalLines}]\n`;
          const next = offset + count;
          const footer = next <= totalLines ? `\n[Continue with offset=${next}]` : '';
          if (header.length + end + footer.length <= maxChars) return header + content.slice(0, end) + footer;
          if (count > 1) end = content.lastIndexOf('\n', end - 1);
        }
        return `[Line ${offset} cannot fit in this page. Use Bash to read it in chunks.]`;
      },
      description:
        'Read a UTF-8 text file. Use offset/limit to page through large files; binary files are rejected.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path' },
          offset: { type: 'integer', description: 'First line, 1-based (default 1)', minimum: 1 },
          limit: { type: 'integer', description: 'Maximum lines (default 400, max 2000)', minimum: 1, maximum: 2000 },
        },
        required: ['path'],
        additionalProperties: false,
      },
      execute: async (args: { path: string; offset?: number; limit?: number }) => {
        const filePath = await safePath(args.path);
        const info = await stat(filePath);
        if (!info.isFile()) throw new ToolInputError(`不是文件：${args.path}`, 'feedback.notFile', { path: args.path });
        if (info.size > maxReadBytes) {
          throw new ToolInputError(
            `文件 ${info.size} 字节，超过单次读取上限 ${maxReadBytes}；offset/limit 不会绕过文件大小限制，请用 bash 定向读取。`,
            'feedback.readLimit', { bytes: info.size, limit: maxReadBytes },
          );
        }
        const buffer = await readFile(filePath);
        if (buffer.includes(0)) throw new ToolInputError('这是二进制文件，read 只读取文本。', 'feedback.binaryFile');

        const lines = buffer.toString('utf8').split(/\r?\n/);
        const offset = Math.max(1, args.offset ?? 1);
        const limit = Math.min(2000, Math.max(1, args.limit ?? 400));
        const slice = lines.slice(offset - 1, offset - 1 + limit);
        return {
          path: display(filePath),
          offset,
          lines: slice.length,
          totalLines: lines.length,
          truncated: offset - 1 + slice.length < lines.length,
          content: slice.join('\n'),
        };
      },
    }),

    defineTool({
      name: 'write',
      promptGuidelines: ['write 用于新文件或完整重写；不要仅为确认成功写入而重复读取，验证逻辑或补充上下文时可以重读。'],
      description:
        'Write a UTF-8 text file. mode "overwrite" replaces the file, "append" adds to the end. Parent directories are created.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path' },
          content: { type: 'string', description: 'Full text to write' },
          mode: { type: 'string', enum: ['overwrite', 'append'], description: 'Default "overwrite"' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      execute: async (args: { path: string; content: string; mode?: 'overwrite' | 'append' }) => {
        const bytes = Buffer.byteLength(args.content, 'utf8');
        if (bytes > maxWriteBytes) {
          throw new ToolInputError(`内容 ${bytes} 字节，超过单次写入上限 ${maxWriteBytes}。`, 'feedback.writeLimit', { bytes, limit: maxWriteBytes });
        }
        const filePath = await safePath(args.path);
        const mode = args.mode ?? 'overwrite';
        await mkdir(dirname(filePath), { recursive: true });
        if (mode === 'append') await appendFile(filePath, args.content, 'utf8');
        else await writeFile(filePath, args.content, 'utf8');
        const info = await stat(filePath);
        return { path: display(filePath), mode, bytesWritten: bytes, size: info.size };
      },
    }),

    defineTool({
      name: 'edit',
      renderForModel: (value) => {
        const { diff: _diff, ...stats } = value as Record<string, unknown>;
        return JSON.stringify(stats);
      },
      promptGuidelines: ['局部修改用 edit；同一文件多处修改合并为一次 edits 数组，各项匹配修改前原文且不能重叠，oldText 应提供足够上下文以唯一定位。'],
      description:
        'Edit a file with exact replacements. Prefer edits[] to batch multiple changes to the SAME file. All matches refer to the original file; missing, ambiguous or overlapping matches fail before writing. Alternatively use oldText/newText/all for a single edit. Matching ignores LF/CRLF differences; replacement line endings follow the matched region (or the file). Other replacement text is literal. Prefer over rewriting files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path' },
          edits: {
            type: 'array', minItems: 1,
            items: {
              type: 'object',
              properties: {
                oldText: { type: 'string', minLength: 1 },
                newText: { type: 'string' },
                all: { type: 'boolean' },
              },
              required: ['oldText', 'newText'], additionalProperties: false,
            },
          },
          oldText: { type: 'string', description: 'Exact text to replace, including indentation', minLength: 1 },
          newText: { type: 'string', description: 'Replacement text (may be empty)' },
          all: { type: 'boolean', description: 'Replace every occurrence (default false: exactly one)' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      execute: async (args: { path: string; oldText?: string; newText?: string; all?: boolean; edits?: { oldText: string; newText: string; all?: boolean }[] }) => {
        const filePath = await safePath(args.path);
        const info = await stat(filePath);
        if (!info.isFile()) throw new ToolInputError(`不是文件：${args.path}`, 'feedback.notFile', { path: args.path });
        if (info.size > maxReadBytes) throw new ToolInputError(`文件 ${info.size} 字节，超过编辑上限 ${maxReadBytes}。`, 'feedback.editLimit', { bytes: info.size, limit: maxReadBytes });

        const original = await readFile(filePath, 'utf8');
        if (args.edits !== undefined && (args.oldText !== undefined || args.newText !== undefined || args.all !== undefined)) {
          throw new ToolInputError('edits 与 oldText/newText/all 不能混用。', 'feedback.mixedEdits');
        }
        const edits = args.edits ?? [{ oldText: args.oldText ?? '', newText: args.newText, all: args.all }];
        if (edits.length === 0) throw new ToolInputError('edits 不能为空。', 'feedback.emptyEdits');
        const normalized = original.replace(/\r\n/g, '\n');
        // Map normalized UTF-16 offsets back to the original, preserving untouched bytes.
        const offsets = new Uint32Array(normalized.length + 1);
        for (let source = 0, target = 0; source < original.length; source++, target++) {
          offsets[target] = source;
          if (original[source] === '\r' && original[source + 1] === '\n') source++;
        }
        offsets[normalized.length] = original.length;
        const fileEol = original.match(/\r?\n/)?.[0] ?? '\n';
        const spans: { start: number; end: number; text: string; editIndex: number }[] = [];
        let occurrences = 0;
        for (const [editIndex, edit] of edits.entries()) {
          const location = `${args.path}: edits[${editIndex}]`;
          if (!edit.oldText || typeof edit.newText !== 'string') throw new ToolInputError(`${location} 必须提供非空 oldText 和 newText。`, 'feedback.editFields', { location });
          const oldText = edit.oldText.replace(/\r\n/g, '\n');
          const count = countOccurrences(normalized, oldText);
          if (count === 0) throw new ToolInputError(`${location} 未找到要替换的文本，请先 read 确认内容。`, 'feedback.editMissing', { location });
          if (count > 1 && edit.all !== true) {
            const lines: number[] = [];
            let position = normalized.indexOf(oldText);
            let previous = 0;
            let line = 1;
            while (position !== -1 && lines.length < 10) {
              line += normalized.slice(previous, position).split('\n').length - 1;
              lines.push(line);
              previous = position;
              position = normalized.indexOf(oldText, position + oldText.length);
            }
            throw new ToolInputError(`${location}.oldText 文本出现 ${count} 次，匹配起始行：${lines.join(', ')}${count > lines.length ? '（仅显示前 10 处）' : ''}。请提供更长的上下文以唯一定位；仅当确实需要全部替换时设置 all=true。`, 'feedback.editAmbiguous', { location, count, lines: lines.join(', '), shown: lines.length });
          }
          occurrences += count;
          let start = normalized.indexOf(oldText);
          while (start !== -1) {
            const rawStart = offsets[start]!;
            const rawEnd = offsets[start + oldText.length]!;
            const eol = original.slice(rawStart, rawEnd).match(/\r?\n/)?.[0] ?? fileEol;
            spans.push({ start: rawStart, end: rawEnd, text: edit.newText.replace(/\r?\n/g, eol), editIndex });
            if (!edit.all) break;
            start = normalized.indexOf(oldText, start + oldText.length);
          }
        }
        spans.sort((a, b) => a.start - b.start);
        for (let i = 1; i < spans.length; i++) {
          if (spans[i]!.start < spans[i - 1]!.end) {
            throw new ToolInputError(`${args.path}: edits[${spans[i - 1]!.editIndex}] 与 edits[${spans[i]!.editIndex}] 替换区域重叠，请合并相关编辑。`, 'feedback.editOverlap', { path: args.path, first: spans[i - 1]!.editIndex, second: spans[i]!.editIndex });
          }
        }
        let updated = original;
        for (const span of [...spans].reverse()) {
          updated = updated.slice(0, span.start) + span.text + updated.slice(span.end);
        }
        if (Buffer.byteLength(updated, 'utf8') > maxWriteBytes) throw new ToolInputError('编辑结果超过单次写入上限。', 'feedback.writeLimit', { bytes: Buffer.byteLength(updated), limit: maxWriteBytes });
        const diff = buildEditDiff(original, spans);
        await writeFile(filePath, updated, 'utf8');
        return {
          path: display(filePath),
          replacements: spans.length,
          occurrences,
          bytesBefore: Buffer.byteLength(original, 'utf8'),
          bytesAfter: Buffer.byteLength(updated, 'utf8'),
          diff,
        };
      },
    }),

    defineTool({
      name: 'stat',
      readOnly: true,
      description: 'Return type, size and modification time for a path, or exists=false when it is missing.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Path to inspect' } },
        required: ['path'],
        additionalProperties: false,
      },
      execute: async (args: { path: string }) => {
        const target = await safePath(args.path);
        try {
          const info = await stat(target);
          return {
            path: display(target),
            exists: true,
            type: info.isDirectory() ? 'dir' : info.isFile() ? 'file' : 'other',
            size: info.size,
            modifiedAt: info.mtime.toISOString(),
            isSymlink: info.isSymbolicLink(),
          };
        } catch {
          return { path: display(target), exists: false };
        }
      },
    }),

    defineTool({
      name: 'move',
      description: 'Move or rename a file or directory. Parent directories of the destination are created.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Source path' },
          to: { type: 'string', description: 'Destination path' },
        },
        required: ['from', 'to'],
        additionalProperties: false,
      },
      execute: async (args: { from: string; to: string }) => {
        const source = await safePath(args.from);
        const destination = await safePath(args.to);
        await mkdir(dirname(destination), { recursive: true });
        await rename(source, destination);
        return { from: display(source), to: display(destination) };
      },
    }),

    defineTool({
      name: 'delete',
      description:
        'Delete a file, or a directory with recursive=true. This is irreversible; prefer moving to a temp path when unsure.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File or directory to delete' },
          recursive: { type: 'boolean', description: 'Delete directories recursively (default false)' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      execute: async (args: { path: string; recursive?: boolean }) => {
        const target = await safePath(args.path);
        const info = await stat(target);
        if (info.isDirectory() && args.recursive !== true) {
          const children = await readdir(target);
          if (children.length > 0) throw new ToolInputError('目录非空；确认后传 recursive=true 才能删除。', 'feedback.notEmpty');
        }
        await rm(target, { recursive: args.recursive === true, force: false });
        return { path: display(target), deleted: true, type: info.isDirectory() ? 'dir' : 'file' };
      },
    }),

    defineTool({
      name: 'search',
      readOnly: true,
      description:
        'Search file contents by regular expression. Skips node_modules/.git/dist and binary files; returns file, line and matching text.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'JavaScript regular expression, e.g. "TODO|FIXME"', minLength: 1 },
          path: { type: 'string', description: 'Directory to search. Default "."' },
          glob: { type: 'string', description: 'Filename filter, e.g. "*.ts" or "src/**/*.ts"' },
          caseSensitive: { type: 'boolean', description: 'Default false' },
          maxResults: { type: 'integer', description: 'Maximum matches (default 100, max 500)', minimum: 1, maximum: 500 },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
      execute: async (args: {
        pattern: string;
        path?: string;
        glob?: string;
        caseSensitive?: boolean;
        maxResults?: number;
      }) => {
        let regex: RegExp;
        try {
          regex = new RegExp(args.pattern, args.caseSensitive === true ? '' : 'i');
        } catch (error) {
          throw new ToolInputError(`正则表达式无效：${error instanceof Error ? error.message : String(error)}`, 'feedback.invalidRegex', { reason: error instanceof Error ? error.message : String(error) });
        }

        const searchRoot = await safePath(args.path ?? '.');
        const maxResults = Math.min(500, Math.max(1, args.maxResults ?? 100));
        const matcher = args.glob !== undefined && args.glob !== '' ? createFileMatcher(args.glob) : undefined;
        const files = await collectFiles(searchRoot, {
          maxFiles: maxSearchFiles,
          maxDepth: 12,
          matcher,
          skipDirs: DEFAULT_SKIP_DIRS,
        });

        const matches: Array<{ file: string; line: number; text: string }> = [];
        let scanned = 0;

        for (const file of files) {
          if (matches.length >= maxResults) break;
          const info = await stat(file).catch(() => undefined);
          if (info === undefined || info.size > maxReadBytes) continue;
          const buffer = await readFile(file).catch(() => undefined);
          if (buffer === undefined || buffer.includes(0)) continue;
          scanned += 1;

          const lines = buffer.toString('utf8').split(/\r?\n/);
          for (const [index, line] of lines.entries()) {
            if (!regex.test(line)) continue;
            matches.push({ file: display(file), line: index + 1, text: line.trim().slice(0, 400) });
            if (matches.length >= maxResults) break;
          }
        }

        return { matches, scannedFiles: scanned, truncated: matches.length >= maxResults };
      },
    }),
  ];

  if (options.allowNetwork !== false) {
    tools.push(
      defineTool({
        name: 'http_request',
        outcomeUnknown: value => (value as { outcomeUnknown?: boolean }).outcomeUnknown === true,
        description:
          'Send an HTTP(S) request and return status, headers and raw body text (default 16 KiB). Check truncated before drawing conclusions. For HTML pages, prefer bash to extract relevant text before returning it; do not return entire HTML documents. Increase maxBytes only when raw content is needed.',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'Absolute http(s) URL' },
            method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'], description: 'Default GET' },
            headers: {
              type: 'object',
              description: 'Extra request headers, e.g. {"authorization": "Bearer ..."}',
              additionalProperties: { type: 'string' },
            },
            body: { type: 'string', description: 'Request body (ignored for GET/HEAD)' },
            maxBytes: { type: 'integer', description: 'Response body byte limit (default 16384, bounded by the host limit)', minimum: 1, maximum: maxResponseBytes },
            timeoutMs: { type: 'integer', description: 'Timeout (default 30000, max 120000)', minimum: 100, maximum: 120_000 },
          },
          required: ['url'],
          additionalProperties: false,
        },
        execute: async (args: {
          url: string;
          method?: string;
          headers?: Record<string, string>;
          body?: string;
          maxBytes?: number;
          timeoutMs?: number;
        }, context) => {
          const url = parseHttpUrl(args.url);
          const method = (args.method ?? 'GET').toUpperCase();
          const timeoutMs = Math.min(120_000, Math.max(100, args.timeoutMs ?? 30_000));
          const signal = context.signal
            ? AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)])
            : AbortSignal.timeout(timeoutMs);

          const headers = new Headers();
          try {
            for (const [key, value] of Object.entries(args.headers ?? {})) {
              if (typeof value === 'string') headers.append(key, value);
            }
          } catch {
            throw new ToolInputError('Invalid HTTP request headers.', 'feedback.invalidHttpHeaders');
          }

          const readOnly = method === 'GET' || method === 'HEAD';
          signal.throwIfAborted();
          let response: Response | undefined;
          let body: Awaited<ReturnType<typeof readCapped>>;
          try {
            response = await fetch(url, {
              method, headers, signal, redirect: 'follow',
              ...(!readOnly && args.body !== undefined ? { body: args.body } : {}),
            });
            body = await readCapped(response, Math.min(args.maxBytes ?? 16 * 1024, maxResponseBytes));
          } catch (error) {
            // Fetch cannot tell us whether a failed request reached or changed the server.
            if (readOnly) throw error;
            return { outcomeUnknown: true, ...(response && { status: response.status }), error: error instanceof Error ? error.message : String(error) };
          }
          const { text, truncated } = body;
          const responseHeaders: Record<string, string> = {};
          response.headers.forEach((value, key) => {
            responseHeaders[key] = value;
          });
          return {
            // The final URL can carry request credentials in its query string.
            url: response.url.replace(/[?#].*$/u, ''),
            status: response.status,
            statusText: response.statusText,
            headers: responseHeaders,
            body: text,
            truncated,
          };
        },
      }),
    );
  }

  if (options.allowShell !== false) {
    tools.push(
      defineTool({
        name: 'bash',
        promptGuidelines: ['用 bash 列目录、搜索、执行 git、构建、测试和脚本。搜索先限定目录、文件类型和结果上限；日志优先限定到 ./log 或明确日志目录，不要默认使用 grep -R ... . 扫描整个工作区；优先使用 rg 并排除 node_modules、.git 和临时目录。不要用 find 扫描 /、C:\\Users、AppData 或整个磁盘，优先检查已知路径；可能较慢的文件系统搜索至少给 60000 毫秒 timeoutMs。所有平台统一 Bash 语法，Windows 使用 Git Bash，不使用 CMD 语法。超时被终止且清理已确认时不要原样重跑旧命令，先看已有输出，再缩小范围或调大 timeoutMs；输出截断时先检查已有结果和副作用，再决定是否重试。'],
        outcomeUnknown: (value) => (value as ShellResult).outcomeUnknown === true,
        isError: (value) => {
          const result = value as ShellResult;
          return result.timedOut === true || result.cleanupTimedOut === true || result.outcomeUnknown === true;
        },
        renderForModel: (value) => {
          const result = value as ShellResult;
          const status = [
            result.exitCode !== 0 ? `exitCode=${result.exitCode}` : '',
            result.timedOut ? 'timedOut=true' : '',
            result.aborted ? 'aborted=true' : '',
            result.cleanupConfirmed ? 'cleanupConfirmed=true' : '',
            result.outcomeUnknown ? 'outcomeUnknown=true' : '',
            result.cleanupConfirmed ? 'Previous writes and remote effects are not rolled back or verified. Check state before retrying.' : '',
            result.stdoutTruncated ? 'stdoutTruncated=true' : '',
            result.stderrTruncated ? 'stderrTruncated=true' : '',
            result.outputFileTruncated ? 'outputFileTruncated=true' : '',
            result.outputFile ? `outputFile=${result.outputFile}` : '',
            result.warning ?? '',
          ].filter(Boolean);
          return [result.stdout, result.stderr ? `[stderr]\n${result.stderr}` : '', status.length ? `[${status.join('; ')}]` : ''].filter(Boolean).join('\n');
        },
        description: [
          'Run a shell command and return its exit code, stdout and stderr.',
          'Always Bash, including Git Bash on Windows: use ls, grep, find and Bash quoting, never CMD syntax. Use read to inspect files and bash for listing, searching, git, builds and scripts.',
          'The general escape hatch: system information, package managers, git, builds, tests, anything without a dedicated tool.',
          'Commands are non-interactive, with no default timeout unless configured by the host. Set timeoutMs when a deadline is needed. After a timeout, inspect partial output and side effects before deciding whether to retry; completed writes and remote operations are not undone. A timedOut result with cleanupConfirmed=true is a recoverable error: the guarded process tree was stopped, so continue with a narrower command or a larger timeoutMs instead of rerunning the old command unchanged. A timedOut result with outcomeUnknown=true means cleanup could not be confirmed and requires review. Long output returns a head/tail preview and outputFile for follow-up reading (read with offset/limit, or bash when outside the workspace). Check warning and truncation flags before drawing conclusions; a non-zero exit code is data, not a tool failure. Do not dump credentials or bulk database records; select only needed fields and records.',
        ].join(' '),
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Command line for the shell described above, e.g. "git status --short"' },
            cwd: { type: 'string', description: 'Working directory relative to the workspace. Default "."' },
            timeoutMs: {
              type: 'integer',
              description: `Optional timeout in milliseconds (${shellTimeoutMs === undefined ? 'no default timeout' : `default ${shellTimeoutMs}`})`,
              minimum: 1,
              maximum: 2_147_483_647,
            },
          },
          required: ['command'],
          additionalProperties: false,
        },
        execute: async (args: { command: string; cwd?: string; timeoutMs?: number }, context) => {
          if (args.command.trim() === '') throw new ToolInputError('command 不能为空。', 'feedback.emptyCommand');
          const cwd = await safePath(args.cwd ?? '.');
          const timeoutMs = args.timeoutMs ?? shellTimeoutMs;
          return runShell(args.command, { cwd, timeoutMs, maxOutputBytes, signal: context.signal, ...(context.translate && { translate: context.translate }) });
        },
      }),
    );
  }

  if (options.allowCode !== false) {
    tools.push(
      createCodeTool({
        cwd: root,
        timeoutMs: options.codeTimeoutMs ?? 30_000,
        memoryMb: options.codeMemoryMb ?? 256,
      }),
    );
  }

  const only = options.only?.map(name => name === 'shell' ? 'bash' : name);
  return only === undefined ? tools : tools.filter(tool => only.includes(tool.name));
}

/** Resolve `input` against the workspace and refuse anything that escapes it. */
export async function resolveSafePath(
  root: string,
  realRoot: () => Promise<string>,
  input: string,
  restrict = true,
): Promise<string> {
  const trimmed = input.trim();
  if (trimmed === '') throw new UnsafePathError('path 不能为空。', 'feedback.emptyPath');
  if (trimmed.includes('\0')) throw new UnsafePathError('path 包含非法字符。', 'feedback.invalidPath');

  const target = isAbsolute(trimmed) ? resolve(trimmed) : resolve(root, trimmed);
  if (!restrict) return target;

  if (!inside(root, target)) {
    throw new UnsafePathError(`路径超出工作区：${input}（工作区：${root}）`, 'feedback.outsideWorkspace', { path: input, root });
  }

  // A lexical check is not enough: a symlink inside the workspace can point out.
  let probe = target;
  for (;;) {
    try {
      const real = await realpath(probe);
      if (!inside(await realRoot(), real)) {
        throw new UnsafePathError(`路径经符号链接指向工作区外：${input}`, 'feedback.outsideSymlink', { path: input });
      }
      return target;
    } catch (error) {
      if (error instanceof UnsafePathError) throw error;
      const parent = dirname(probe);
      if (parent === probe) return target;
      probe = parent;
    }
  }
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

interface WalkOptions {
  maxFiles: number;
  maxDepth: number;
  matcher?: (relativePath: string, name: string) => boolean;
  skipDirs: Set<string>;
}

async function collectFiles(root: string, options: WalkOptions): Promise<string[]> {
  const files: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];

  while (queue.length > 0 && files.length < options.maxFiles) {
    const current = queue.shift();
    if (current === undefined) break;
    let entries;
    try {
      entries = await readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= options.maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      const absolute = resolve(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (options.skipDirs.has(entry.name)) continue;
        if (current.depth >= options.maxDepth) continue;
        queue.push({ dir: absolute, depth: current.depth + 1 });
      } else if (entry.isFile()) {
        if (options.matcher !== undefined) {
          const rel = relative(root, absolute).split(sep).join('/');
          if (!options.matcher(rel, entry.name)) continue;
        }
        files.push(absolute);
      }
    }
  }

  return files;
}

/**
 * Build a filename filter. A glob without `/` matches the basename anywhere
 * (`*.ts` finds `src/a.ts`); a glob with `/` matches the workspace-relative path.
 */
function createFileMatcher(glob: string): (relativePath: string, name: string) => boolean {
  const regex = globToRegExp(glob);
  const hasSlash = glob.includes('/');
  return hasSlash
    ? (relativePath: string) => regex.test(relativePath)
    : (_relativePath: string, name: string) => regex.test(name);
}

/** Minimal glob support: `*`, `**`, `?` and `{a,b}` over a `/`-separated path. */
export function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === '*') {
      if (glob[index + 1] === '*') {
        index += 1;
        if (glob[index + 1] === '/') index += 1;
        source += '(?:.*/)?';
      } else {
        source += '[^/]*';
      }
    } else if (character === '?') {
      source += '[^/]';
    } else if (character === '{') {
      const end = glob.indexOf('}', index);
      if (end === -1) source += '\\{';
      else {
        const parts = glob.slice(index + 1, end).split(',');
        source += `(?:${parts.map(escapeRegExp).join('|')})`;
        index = end;
      }
    } else {
      source += escapeRegExp(character ?? '');
    }
  }
  return new RegExp(`^${source}$`, 'i');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === '') return 0;
  let count = 0;
  let position = haystack.indexOf(needle);
  while (position !== -1) {
    count += 1;
    position = haystack.indexOf(needle, position + needle.length);
  }
  return count;
}

function parseHttpUrl(input: string): string {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new ToolInputError('HTTP URL 无效。', 'feedback.invalidUrl');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ToolInputError('只支持 http/https URL。', 'feedback.invalidProtocol');
  }
  if (parsed.username || parsed.password) {
    throw new ToolInputError('HTTP URLs must not contain credentials.', 'feedback.httpUrlCredentials');
  }
  return parsed.toString();
}

async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (response.body === null) return { text: '', truncated: false };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;

    const remaining = maxBytes - bytes;
    if (remaining <= 0) {
      await reader.cancel().catch(() => {});
      return { text, truncated: true };
    }
    if (value.byteLength > remaining) {
      text += decoder.decode(value.subarray(0, remaining));
      await reader.cancel().catch(() => {});
      return { text, truncated: true };
    }
    bytes += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }

  return { text, truncated: false };
}

/** Spawn a non-interactive shell command, capturing bounded output. */
export function runShell(
  command: string,
  options: { cwd: string; timeoutMs?: number; maxOutputBytes: number; signal?: AbortSignal; translate?: (key: string, options?: Record<string, unknown>) => string },
): Promise<ShellResult> {
  options.signal?.throwIfAborted();
  if (options.timeoutMs !== undefined && (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 2_147_483_647)) {
    throw new ToolInputError('timeoutMs must be an integer between 1 and 2147483647.', 'feedback.invalidTimeout');
  }
  const bash = resolveBash();
  return new Promise<ShellResult>((resolvePromise, reject) => {
    const directory = mkdtempSync(resolve(tmpdir(), 'long-shell-'));
    const outputFile = resolve(directory, 'output.log');
    const confirmationFile = resolve(directory, 'cleanup.confirmed');
    let fd: number;
    try { fd = openSync(outputFile, 'wx', 0o600); }
    catch (error) { rmSync(directory, { recursive: true, force: true }); reject(error); return; }
    let savedBytes = 0;
    let outputFileTruncated = false;
    let outputError = '';
    let outputErrorKey = 'save';
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const previewBytes = Math.max(0, Math.floor(options.maxOutputBytes / 2));
    const launch = launchShellCommand(bash, command, {
      cwd: options.cwd,
      confirmationFile,
    });
    const child = launch.child;

    let stdout = '';
    let stderr = '';
    let stdoutTruncated = false;
    let stderrTruncated = false;
    const startedAt = Date.now();
    let timedOut = false;
    let settled = false;
    let aborted = false;
    let terminationRequested = false;
    let cleanupTimedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let startupTimer: NodeJS.Timeout | undefined;
    let deadlineStarted = false;
    const cleanupWarning = 'Process cleanup could not be confirmed; output is incomplete and background work may remain. Inspect processes and side effects before continuing.';
    const closing = watchProcessClose(child, () => {
      requestTermination();
      cleanupTimedOut = true;
      finish(child.exitCode, { warning: cleanupWarning });
    });
    const requestTermination = () => {
      if (terminationRequested) return;
      terminationRequested = true;
      if (startupTimer !== undefined) { clearTimeout(startupTimer); startupTimer = undefined; }
      launch.terminate();
      closing.arm();
    };
    const onAbort = () => { aborted = true; requestTermination(); };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) onAbort();

    // Bound guard startup independently of the command deadline, even for untimed commands.
    if (!terminationRequested) startupTimer = setTimeout(() => {
      if (settled || deadlineStarted) return;
      timedOut = true;
      requestTermination();
    }, 30_000);
    void launch.ready.then((started) => { if (started) startDeadline(); });

    function startDeadline(): void {
      if (settled || deadlineStarted) return;
      deadlineStarted = true;
      if (startupTimer !== undefined) { clearTimeout(startupTimer); startupTimer = undefined; }
      if (terminationRequested || options.timeoutMs === undefined) return;
      timer = setTimeout(() => {
        timedOut = true;
        requestTermination();
      }, options.timeoutMs);
    }

    function finish(exitCode: number | null, extra?: Record<string, unknown>, closeObserved = false): void {
      if (settled) return;
      settled = true;
      closing.dispose();
      if (timer !== undefined) clearTimeout(timer);
      if (startupTimer !== undefined) clearTimeout(startupTimer);
      options.signal?.removeEventListener('abort', onAbort);
      launch.dispose();
      stdout = truncateBytes(stdout + decoders.stdout.end(), previewBytes);
      stderr = truncateBytes(stderr + decoders.stderr.end(), previewBytes);
      const markGap = (text: string): string => {
        const middle = Math.floor(text.length / 2);
        return text.slice(0, middle) + '\n' + (tryTranslate(options.translate, 'feedback.shellGap') ?? '[... output omitted ...]') + '\n' + text.slice(middle);
      };
      if (stdoutTruncated) stdout = markGap(stdout);
      if (stderrTruncated) stderr = markGap(stderr);
      try { closeSync(fd); } catch (error) { outputError = String(error); }
      const truncated = stdoutTruncated || stderrTruncated;
      if (!truncated && !outputError) {
        try { rmSync(directory, { recursive: true, force: true }); }
        catch (error) { outputError = String(error); outputErrorKey = 'outputCleanup'; }
      }
      const note = (key: string, fallback: string, params?: Record<string, string | number>) => tryTranslate(options.translate, `feedback.shell_${key}`, params) ?? fallback;
      const cleanupConfirmed = terminationRequested && closeObserved;
      const outcomeUnknown = cleanupTimedOut || (terminationRequested && !cleanupConfirmed);
      const warning = [
        typeof extra?.warning === 'string' ? note('cleanup', extra.warning) : '',
        timedOut
          ? cleanupConfirmed
            ? note('timeoutCleaned', 'Command timed out and the guarded process tree was stopped with no active processes left; output is incomplete and previous changes are not undone. Do not rerun the same command unchanged; narrow the scope or increase timeoutMs before retrying.')
            : note('timeout', 'Command timed out; termination was requested, but detached or remote work may remain and prior side effects are not undone. Inspect output and external operations before retrying.')
          : '',
        exitCode !== 0 && exitCode !== null && !timedOut && !aborted ? note('exit', `Command exited with code ${exitCode}; inspect stderr.`, { code: exitCode }) : '',
        truncated ? note('preview', 'Output is a head/tail preview; read outputFile for details.') : '',
        outputFileTruncated ? note('limit', 'Saved output reached the 16 MiB limit and is also incomplete.') : '',
        outputError ? note(outputErrorKey, `Could not save complete output: ${outputError}`, { reason: outputError }) : '',
      ].filter(Boolean).join(' ');
      resolvePromise({
        ...(truncated || outputError ? { outputFile, outputFileTruncated } : {}),
        command,
        cwd: options.cwd,
        exitCode,
        stdout,
        stderr,
        stdoutTruncated,
        stderrTruncated,
        timedOut,
        aborted,
        durationMs: Date.now() - startedAt,
        ...(terminationRequested ? { terminationRequested } : {}),
        ...(cleanupConfirmed ? { cleanupConfirmed: true } : {}),
        ...(cleanupTimedOut ? { cleanupTimedOut } : {}),
        ...(outcomeUnknown ? { outcomeUnknown: true } : {}),
        ...extra,
        ...(warning ? { warning } : {}),
      });
    }

    function settleTermination(code: number | null): void {
      if (launch.cleanupState() === 'confirmed') finish(code, undefined, true);
      else finish(code, { warning: cleanupWarning }, false);
    }

    function capture(stream: 'stdout' | 'stderr', chunk: Buffer): void {
      if (settled) return;
      // shortcut: cap persisted output at 16 MiB; use explicit redirection for larger exports.
      const remaining = Math.max(0, 16 * 1024 * 1024 - savedBytes);
      const saved = chunk.subarray(0, remaining);
      if (saved.length < chunk.length) outputFileTruncated = true;
      if (!outputError) {
        try {
          let offset = 0;
          while (offset < saved.length) {
            const written = writeSync(fd, saved, offset, saved.length - offset);
            if (written === 0) { outputErrorKey = 'outputStalled'; throw new Error('Output write made no progress'); }
            offset += written;
            savedBytes += written;
          }
        }
        catch (error) { outputError = String(error); }
      }
      const text = decoders[stream].write(chunk);
      if (stream === 'stdout') {
        stdoutTruncated ||= Buffer.byteLength(stdout + text) > previewBytes;
        stdout = truncateBytes(stdout + text, previewBytes);
      } else {
        stderrTruncated ||= Buffer.byteLength(stderr + text) > previewBytes;
        stderr = truncateBytes(stderr + text, previewBytes);
      }
    }
    child.stdout!.on('data', (chunk: Buffer) => capture('stdout', chunk));
    child.stderr!.on('data', (chunk: Buffer) => capture('stderr', chunk));

    child.on('error', (error: Error) => finish(null, { error: error.message }));
    child.on('close', (code: number | null) => {
      if (terminationRequested) settleTermination(code);
      else finish(code, undefined, true);
    });
  });
}

function truncateBytes(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return text;
  const half = Math.floor(maxBytes / 2);
  return buffer.subarray(0, half).toString('utf8').replace(/\uFFFD$/, '')
    + buffer.subarray(buffer.length - half).toString('utf8').replace(/^\uFFFD+/, '');
}

// Re-exported for callers that want to detect empty directories themselves.
export { existsSync };
