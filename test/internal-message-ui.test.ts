import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('internal budget notices are not rendered as user messages', () => {
  const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const render = source.slice(source.indexOf('function renderHistory('), source.indexOf('function paintProgress('));
  const shown: string[] = [];
  runInNewContext(`${render}\nrenderHistory(messages);`, {
    dom: { messages: { replaceChildren() {}, children: shown } },
    chatScroll: undefined,
    hideEmpty() {},
    scrollToBottom() {},
    appendUserMessage: (text: string) => shown.push(text),
    messages: [
      { role: 'user', content: 'Investigate' },
      { role: 'user', internal: true, content: 'Budget exhausted' },
    ],
  });
  assert.deepEqual(shown, ['Investigate']);
});
