import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('steering queue renders plain text, counts entries and hides when empty', async () => {
  const source = await readFile(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('let steeringQueue = [];'), source.indexOf('let steeringRequest = false;'));
  const element = () => ({
    hidden: false, textContent: '', className: '', children: [] as any[],
    append(...items: any[]) { this.children.push(...items); },
    replaceChildren() { this.children = []; },
  });
  const panel = element();
  const { createLocale } = await import('../examples/web/i18n.js');
  const locale = createLocale();
  locale.setLocale('en');
  const context = { bindTranslatedText(node: { textContent: string }, key: string, options: Record<string, unknown>) { node.textContent = String(locale.t(key, options)); }, document: { getElementById: () => panel, createElement: element } };
  runInNewContext(block + '\nrenderSteeringQueue();', context);
  assert.equal(panel.hidden, true);
  runInNewContext('steeringQueue.push({ content: "<b>hello</b>" }, { content: "hello" }); renderSteeringQueue();', context);
  assert.equal(panel.hidden, false);
  assert.equal(panel.children[0].textContent, 'Queued · 2');
  assert.equal(panel.children[1].children[1].textContent, '<b>hello</b>');
  locale.setLocale('zh-CN');
  runInNewContext('renderSteeringQueue();', context);
  assert.equal(panel.children[0].textContent, '待处理 · 2');
  runInNewContext('steeringQueue = []; renderSteeringQueue();', context);
  assert.equal(panel.hidden, true);
  assert.equal(panel.children.length, 0);
});
