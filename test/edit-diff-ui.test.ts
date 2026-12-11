import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { bindTranslatedText, bindRenderedText, refreshTranslatedText } from '../examples/web/tool-locale.js';
import { runInNewContext } from 'node:vm';
import { renderEditDiff } from '../examples/web/edit-diff.js';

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
test('actual tool card retranslates structured long output and history failures', async () => {
  const { setLocale, t } = await import('../examples/web/i18n.js');
  const { shellCardContent, codeCardContent } = await import('../examples/web/shell-card.js');
  const { resolveErrorOptions } = await import('../examples/web/error-locale.js');
  const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function updateToolCard('), source.indexOf('function recordFileChange('));
  const output = new Element();
  const status = new Element();
  const entry = { status, output, args: { hidden: false }, call: { name: 'bash' }, view: {} };
  const context = { entry, t, resolveErrorOptions, shellCardContent, codeCardContent, bindRenderedText, bindTranslatedText, formatDuration: () => '', recordFileChange() {} };
  const root = { querySelectorAll(selector: string) { return selector === '[data-locale-render]' ? [output] : []; } };
  try {
    for (const result of [
      { content: 'broken JSON', outputPreview: { head: 'broken', tail: '', omitted: 1 }, displayContent: JSON.stringify({ stdout: 'raw', warningParts: [{ key: 'timeout' }] }) },
      { content: 'old language', isError: true, failure: { key: 'feedback.emptyCommand', options: {} } },
    ]) {
      setLocale('en');
      runInNewContext(`${block}; updateToolCard(entry, result);`, { ...context, result });
      assert.match(output.textContent, /Command timed out|command cannot be empty/);
      setLocale('zh-CN');
      refreshTranslatedText(root);
      assert.match(output.textContent, result.displayContent ? /Command timed out/ : /command 不能为空/);
      if (result.displayContent) assert.equal(JSON.parse(output.textContent).stdout, 'raw');
    }
  } finally { setLocale('zh-CN'); }
});

test('shared tool-result renderer replaces successful edit JSON and retains failed/old results', async () => {
  const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function updateToolCard('), source.indexOf('function recordFileChange('));
  const makeEntry = (name = 'edit') => ({ status: { dataset: {}, removeAttribute() {}, textContent: '' }, output: { hidden: true, textContent: '', replaceChildren(...nodes: unknown[]) { this.nodes = nodes; }, nodes: [] as unknown[] }, args: { hidden: false }, call: { name }, view: {} });
  const diff = {};
  const { shellCardContent } = await import('../examples/web/shell-card.js');
  const context = { shellCardContent, bindRenderedText: (node: Element, render: () => string) => { node.textContent = render(); }, bindTranslatedText, formatDuration: () => '', renderEditDiff: (content: string) => content === payload ? diff : null, document: { createElement: (tag: string) => new Element(tag) }, recordFileChange() {} };
  for (const [name, isError, content, expected] of [['edit', false, payload, true], ['edit', true, payload, false], ['bash', false, payload, false], ['edit', false, '{}', false]] as const) {
    const entry = makeEntry(name);
    runInNewContext(`${block}; updateToolCard(entry, result);`, { ...context, entry, result: { isError, content } });
    assert.equal(entry.args.hidden, expected);
    if (expected) assert.deepEqual(entry.output.nodes, [diff]);
    else if (name === 'edit') {
      assert.equal((entry.output.nodes[0] as Element).tagName, 'pre');
      assert.equal((entry.output.nodes[0] as Element).textContent, content);
    } else assert.equal(entry.output.textContent, content);
  }
});
