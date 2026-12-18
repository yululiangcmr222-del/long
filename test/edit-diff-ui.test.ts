import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { bindTranslatedText, bindRenderedText, refreshTranslatedText } from '../apps/web/src/shared/tool-locale.js';
import { runInNewContext } from 'node:vm';
import { renderEditDiff } from '../apps/web/src/shared/edit-diff.js';

class Element {
  dataset: Record<string, string> = {};
  children: Element[] = [];
  className = ''; textContent = ''; hidden = false;
  tagName: string;
  constructor(tagName = 'div') { this.tagName = tagName; }
  attributes: Record<string, string> = {};
  append(...children: Element[]) { this.children.push(...children); }
  setAttribute(key: string, value: string) { this.attributes[key] = value; }
  removeAttribute(key: string) { delete this.attributes[key]; }
}
const payload = JSON.stringify({ diff: { truncated: true, rows: [
  { kind: 'change', oldLine: 4, newLine: 4, oldText: '<script>old</script>', newText: '<img onerror=bad>' },
  { kind: 'change', oldLine: null, newLine: 5, oldText: null, newText: 'added' },
  { kind: 'gap', oldLine: null, newLine: null, oldText: '20 行未改动', newText: null },
] } });
const texts = (node: Element): string[] => [node.textContent, ...node.children.flatMap(texts)];
test('diff renders text-only aligned cells, line numbers, gaps and truncation', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => new Element() } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'document', previous) : Reflect.deleteProperty(globalThis, 'document'));
  const result = renderEditDiff(payload)!;
  const content = texts(result);
  for (const text of ['修改前', '修改后', '<script>old</script>', '<img onerror=bad>', '20 行未改动', '4', '5', '+', '−']) assert.ok(content.includes(text), text);
  assert.ok(content.some(text => text.includes('展示上限')));
  assert.equal(result.attributes['tabindex'], '0');
});
test('EOF newline changes are visible even without changed text lines', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => new Element() } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'document', previous) : Reflect.deleteProperty(globalThis, 'document'));
  for (const before of [true, false]) {
    const result = renderEditDiff(JSON.stringify({ diff: { rows: [], truncated: false, eof: { before, after: !before } } }))!;
    assert.ok(texts(result).includes(before ? '已移除文件末尾换行' : '已添加文件末尾换行'));
    assert.ok(!texts(result).includes('无文本变化'));
  }
});

test('old, malformed and untrusted diff structures fall back to original output', () => {
  for (const content of ['old output', '{}', '{"diff":{}}', JSON.stringify({ diff: { rows: [{ kind: 'change', oldLine: -1 }], truncated: false } })]) {
    assert.equal(renderEditDiff(content), null);
  }
});
