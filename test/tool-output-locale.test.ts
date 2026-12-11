import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocale } from '../examples/web/i18n.js';
import { shellCardContent, codeCardContent } from '../examples/web/shell-card.js';

test('only runner-owned warning and gap change language, even when output looks like a diagnostic', () => {
  const locale = createLocale();
  const raw = 'Command aborted; results are incomplete.';
  const marker = '\n[... output omitted ...]\n';
  const content = JSON.stringify({ stdout: raw + marker + raw, stderr: raw, outputGaps: { stdout: raw.length }, warning: 'old warning', warningParts: [{ key: 'aborted' }] });
  for (const language of ['en', 'zh-CN']) {
    locale.setLocale(language);
    const result = JSON.parse(shellCardContent(content, locale.t));
    assert.equal(result.stderr, raw);
    assert.equal(result.stdout, raw + '\n' + locale.t('feedback.shellGap') + '\n' + raw);
    assert.equal(result.warning, locale.t('feedback.shell_aborted'));
    const legacy = JSON.stringify({ stdout: raw, warning: raw });
    assert.equal(shellCardContent(legacy, locale.t), legacy);
  }
});

test('long tool output is bounded without duplicated display payloads', async () => {
  const { ToolRegistry } = await import('@long/agent-core');
  const { createAtomicTools } = await import('@long/coding-agent');
  const shell = createAtomicTools().find(tool => tool.name === 'bash')!;
  const registry = new ToolRegistry([{ ...shell, execute: () => ({ stdout: 'x'.repeat(200000), stderr: 'raw', warning: 'Command timed out', warningParts: [{ key: 'timeout' }] }) }], { maxResultChars: 1000 });
  const result = await registry.execute({ id: '1', name: 'bash', arguments: { command: 'unused' }, rawArguments: '{}' }, { toolCallId: '1', messages: [], signal: new AbortController().signal });
  assert.equal(result.displayContent, undefined);
  assert.equal(result.outputPreview, undefined);
  assert.ok(result.content.length < 1200);
  assert.match(result.content, /Command timed out/);
});

test('run_js cleanup translates only explicit metadata, retaining logs and external errors', () => {
  const locale = createLocale();
  const external = { error: { name: 'CleanupTimeout', message: 'external text' }, logs: ['原始日志'], stderr: 'raw stderr' };
  assert.equal(codeCardContent(JSON.stringify(external), locale.t), JSON.stringify(external));
  for (const language of ['en', 'zh-CN']) {
    locale.setLocale(language);
    const result = JSON.parse(codeCardContent(JSON.stringify({ ...external, errorKey: 'feedback.codeCleanup' }), locale.t));
    assert.equal(result.error.message, locale.t('feedback.codeCleanup'));
    assert.deepEqual(result.logs, external.logs);
    assert.equal(result.stderr, external.stderr);
  }
});
