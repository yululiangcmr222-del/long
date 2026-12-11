import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('identical notices are shown once per reply, preserving different errors and types', () => {
  const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const body = source.match(/function showNotice\(view, text, isError\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(body);
  const show = new Function('view', 'text', 'isError', 'document', 'scrollToBottom', 'bindRenderedText', body);
  const notices: any[] = [];
  const view = { article: { querySelectorAll: () => notices, append: (notice: any) => notices.push(notice) } };
  const document = { createElement: () => ({}) };
  let scrolls = 0;
  const add = (text: string, error = true) => show(view, text, error, document, () => scrolls++, (element: any, render: () => string) => { element.textContent = render(); });
  add('overloaded'); add('overloaded'); add('overloaded');
  assert.equal(notices.length, 1);
  assert.equal(scrolls, 1);
  add('network failure'); add('overloaded', false);
  assert.equal(notices.length, 3);
});
