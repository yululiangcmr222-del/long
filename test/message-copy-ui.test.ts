import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { t } from '../examples/web/i18n.js';
import { runInNewContext as evaluate } from 'node:vm';
const runInNewContext = (code: string, context: object) => evaluate(code, { ...context, t, bindTranslatedText(element: { textContent: string }, key: string) { element.textContent = t(key); } });

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('function messageCopyButton('), source.indexOf('function appendUserMessage('));
test('message copy reads current raw text and reports clipboard failure', async () => {
  let click!: () => Promise<void>;
  let copied = '';
  let text = '**original**';
  const elements: any[] = [];
  let fail = false;
  const context = {
    document: { createElement() { const el = { textContent: '', disabled: false, setAttribute() {}, append() {}, addEventListener(_name: string, handler: () => Promise<void>) { click = handler; } }; elements.push(el); return el; } },
    navigator: { clipboard: { async writeText(value: string) { if (fail) throw new Error('denied'); copied = value; } } },
    clearTimeout() {}, setTimeout() {}, getText: () => text,
  };
  runInNewContext(code + '\nmessageCopyButton(getText);', context);
  text = '**latest**\n```js\n1\n```';
  await click();
  assert.equal(copied, text);
  assert.equal(elements[1].textContent, '已复制');
  fail = true;
  await click();
  assert.equal(elements[1].textContent, '复制失败');
  assert.equal(elements[0].disabled, false);
});
