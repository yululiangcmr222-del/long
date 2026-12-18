import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolRegistry } from '@long/agent-core';
import { createAtomicTools } from '@long/coding-agent';
import { serverText, withRequestLocale, localizedError, errorPayload } from '../packages/host/src/server-locale.ts';

test('dynamic errors are rendered once, not emitted with translation metadata', () => {
  const error = withRequestLocale('en', () => localizedError('server.messageLength', { count: 123 }));
  const payload = withRequestLocale('zh-CN', () => errorPayload(error));
  assert.equal(payload.error, error.message);
  assert.equal(payload.errorKey, undefined);
});

test('concurrent tool executions use request language and retain only text', async () => {
  const registry = new ToolRegistry(createAtomicTools());
  const run = (language: string) => withRequestLocale(language, async () => {
    await new Promise(resolve => setTimeout(resolve, language === 'en' ? 5 : 1));
    return registry.execute({ id: language, name: 'bash', arguments: { command: '' }, rawArguments: '{}' }, {
      toolCallId: language, signal: new AbortController().signal, messages: [], translate: serverText,
    });
  });
  const [en, zh] = await Promise.all([run('en'), run('zh-CN')]);
  assert.match(en.content, /command cannot be empty/i);
  assert.match(zh.content, /command 不能为空/);
  assert.equal(en.failure, undefined);
  assert.equal(zh.failure, undefined);
});

test('escaped output and many validation issues use a bounded text payload', async () => {
  const registry = new ToolRegistry([{ name: 'data', description: '', parameters: { type: 'object', required: Array.from({ length: 20 }, (_, i) => 'field' + i + 'x'.repeat(700)) }, execute: () => ({ stdout: '\u0001'.repeat(5000) }) }], { maxResultChars: 500 });
  const context = { toolCallId: '1', signal: new AbortController().signal, messages: [], translate: serverText };
  const invalid = await registry.execute({ id: '1', name: 'data', arguments: {}, rawArguments: '{}' }, context);
  assert.equal(invalid.failure, undefined);
  assert.ok(invalid.content.length < 600);
  assert.doesNotMatch(invalid.content, /; ;/);
  const output = new ToolRegistry([{ name: 'data', description: '', parameters: {}, execute: () => ({ stdout: '\u0001'.repeat(5000) }) }], { maxResultChars: 500 });
  const result = await output.execute({ id: '1', name: 'data', arguments: {}, rawArguments: '{}' }, context);
  assert.ok(result.content.length < 600);
  assert.match(result.content, /已省略/);
  assert.equal(result.displayContent, undefined);
});

test('shell completion survives translator failure and preserves output', async () => {
  const registry = new ToolRegistry(createAtomicTools({ maxOutputBytes: 200 }));
  const result = await registry.execute({ id: '1', name: 'bash', arguments: { command: "printf '%0500d' 0; exit 2" }, rawArguments: '{}' }, {
    toolCallId: '1', signal: new AbortController().signal, messages: [], translate() { throw Error('translation failed'); },
  });
  const shell = JSON.parse(result.content);
  assert.equal(shell.exitCode, 2);
  assert.match(shell.warning, /exited with code 2/);
  assert.match(shell.stdout, /output omitted/);
});

test('shell creates translated warnings and gap without rewrite metadata', async () => {
  const registry = new ToolRegistry(createAtomicTools({ maxOutputBytes: 200 }));
  const result = await withRequestLocale('zh-CN', () => registry.execute({ id: '1', name: 'bash', arguments: { command: "printf '%0500d' 0; exit 2" }, rawArguments: '{}' }, {
    toolCallId: '1', signal: new AbortController().signal, messages: [], translate: serverText,
  }));
  const shell = JSON.parse(result.content);
  assert.match(shell.warning, /退出/);
  assert.match(shell.stdout, /已省略部分输出/);
  assert.equal(shell.warningParts, undefined);
  assert.equal(shell.outputGaps, undefined);
  assert.equal(result.displayContent, undefined);
});
