import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t } from '../examples/web/i18n.js';
import { outlineLabel } from '../examples/web/conversation-outline.js';
import { readFileSync, readdirSync } from 'node:fs';

test('redaction and continuation copy follow locale without exposing secrets', () => {
 setLocale('en');
 try {
  const label = outlineLabel('https://example.com Bearer private password=secret', 300);
  assert.ok(!/\p{Script=Han}/u.test(label));
  assert.ok(!label.includes('private') && !label.includes('secret'));
  assert.match(t('feedback.continuePrompt'), /Continue/);
 } finally { setLocale('zh-CN'); }
});
test('application JavaScript has no unclassified Chinese outside resources', () => {
 const root = new URL('../examples/web/', import.meta.url);
 const violations: string[] = [];
 for (const name of readdirSync(root).filter(name => name.endsWith('.js'))) {
  readFileSync(new URL(name, root), 'utf8').split('\n').forEach((line, index) => {
   if (!/\p{Script=Han}/u.test(line)) return;
   // Explicit exceptions: comments and input/error recognition regexes, not displayed copy.
   if (line.trim().startsWith('*') || line.trim().startsWith('//')) return;
   if (name === 'app.js' && line.includes('/contains modified or untracked files|')) return;
   if (name === 'conversation-outline.js' && line.includes('password|passwd|token|')) return;
   violations.push(`${name}:${index + 1}`);
  });
 }
 const server = readFileSync(new URL('../examples/chat-server.ts', import.meta.url), 'utf8');
 assert.ok(!/error:\s*['"`]/u.test(server), 'API error literals must use semantic translation keys');
 assert.ok(!/new Error\(serverText\(/u.test(server), 'Server errors must keep retranslation metadata');
 for (const name of ['model-settings', 'file-upload', 'worktrees', 'context-compaction', 'skills', 'skill-manager', 'project-instructions', 'data-directory-lock', 'mcp', 'workspace-data', 'workspace-path-store', 'path-workspace-registry']) {
  const module = readFileSync(new URL(`../examples/${name}.ts`, import.meta.url), 'utf8');
  assert.ok(!/(?:throw new Error|super)\(['"`](?!server\.)/u.test(module), `${name}: application errors must use semantic translation keys`);
  assert.ok(!/new Error\(serverText\(/u.test(module), `${name}: application errors must keep retranslation metadata`);
 }
 const desktop = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
 assert.ok(!/\p{Script=Han}/u.test(desktop), 'Desktop messages must come from locale resources');
 assert.deepEqual(violations, []);
});
