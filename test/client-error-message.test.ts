import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocale } from '../examples/web/i18n.js';
import { apiError, errorMessage, resolveErrorOptions } from '../examples/web/error-locale.js';

test('structured API errors retranslate while external details stay verbatim', () => {
  const locale = createLocale();
  const translate = locale.t;
  const structured = Object.assign(new Error('无法列出文件：ENOENT'), { localeKey: 'server.listFiles', localeOptions: { error: 'ENOENT: /tmp/a' } });
  const nested = Object.assign(new Error('x'), { localeKey: 'server.upstream', localeOptions: { status: 502, hint: { errorKey: 'server.checkService', errorOptions: {} }, credential: '' } });
  const issues = Object.assign(new Error('x'), { localeKey: 'server.skillsEmpty', localeOptions: { issues: [{ errorKey: 'server.skillYaml', errorOptions: { path: '/a/SKILL.md' } }, { errorKey: 'server.skillMetadata', errorOptions: { path: '/b/SKILL.md' } }] } });
  assert.equal(errorMessage(structured, translate), '无法列出文件：ENOENT: /tmp/a');
  locale.setLocale('en');
  assert.equal(errorMessage(structured, translate), 'Cannot list files: ENOENT: /tmp/a');
  assert.match(errorMessage(nested, translate), /^Failed to fetch models: upstream HTTP 502\. Check the service status\.$/);
  assert.equal(errorMessage(issues, translate), 'No valid skills found under skills/<name>/SKILL.md. Missing YAML frontmatter: /a/SKILL.md; Invalid skill name or description: /b/SKILL.md');
  assert.equal(errorMessage(new Error('raw tool failure'), translate), 'raw tool failure');
  assert.equal(errorMessage('plain text', translate), 'plain text');
  assert.equal(errorMessage({ path: '/a', message: 'zh', messageKey: 'server.skillYaml', messageOptions: { path: '/a/SKILL.md' } }, translate), 'Missing YAML frontmatter: /a/SKILL.md');
  assert.equal(errorMessage(Object.assign(new Error('x'), { localeKey: 'missing.key' }), translate), 'missing.key');
});

test('API error payloads keep rendered text and attach semantic metadata', () => {
  const error = apiError({ error: '会话正在运行。', errorKey: 'server.running', errorOptions: {} }, 'HTTP 500');
  assert.equal(error.message, '会话正在运行。');
  assert.equal(error.localeKey, 'server.running');
  const external = apiError(undefined, 'HTTP 500');
  assert.equal(external.message, 'HTTP 500');
  assert.equal('localeKey' in external, false);
  assert.deepEqual(resolveErrorOptions({ hint: { errorKey: 'server.checkService', errorOptions: {} }, count: 2 }, (key: string) => key), { hint: 'server.checkService', count: 2 });
});
