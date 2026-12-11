import { bindTranslatedText } from '../examples/web/tool-locale.js';
import { t } from '../examples/web/i18n.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
test('file change summary records explicit operations without guessing shell effects', () => {
  const start = source.indexOf('function recordFileChange(');
  const end = source.indexOf('\n}', start) + 2;
  const view = { changedFiles: new Map(), changesList: { replaceChildren() {} }, changesSummary: { textContent: '', dataset: {} }, changes: { hidden: true } };
  const record = (call: unknown) => runInNewContext(`${source.slice(start, end)}\nrecordFileChange(view, call);`, {
    t, bindTranslatedText, view, call, document: { createElement: () => ({ textContent: '' }) },
  });
  record({ name: 'read', arguments: { path: 'a.ts' } });
  record({ name: 'shell', arguments: { command: 'touch b.ts' } });
  assert.equal(view.changes.hidden, true);
  record({ name: 'write', arguments: { path: 'a.ts' } });
  record({ name: 'edit', arguments: { path: 'a.ts' } });
  assert.equal(view.changedFiles.size, 1);
  assert.equal(view.changedFiles.get('a.ts'), '编辑  a.ts');
  record({ name: 'move', arguments: { from: 'b.ts', to: 'c.ts' } });
  assert.equal(view.changedFiles.get('b.ts'), '移动  b.ts → c.ts');
  assert.equal(view.changes.hidden, false);
  assert.equal(view.changesSummary.textContent, '文件修改 · 2 项');
});
