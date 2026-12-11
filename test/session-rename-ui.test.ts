import { bindTranslatedAttribute } from '../examples/web/tool-locale.js';
import { t } from '../examples/web/i18n.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');

test('rename replaces the session button and preserves IME, save and cancel behavior', async () => {
  const handlers: Record<string, (event?: any) => void> = {};
  let replaced = false;
  let rendered = 0;
  const requests: any[] = [];
  const input = {
    dataset: {}, value: '', className: '',
    setAttribute(name: string, value: string) { assert.equal(name, 'aria-label'); assert.equal(value, '会话名称'); },
    focus() {}, select() {},
    addEventListener(name: string, handler: (event?: any) => void) { handlers[name] = handler; },
  };
  const title = { isConnected: true, closest(selector: string) {
    assert.equal(selector, '.session-main');
    return { replaceWith(element: unknown) { assert.equal(element, input); replaced = true; } };
  } };
  const session = { id: 's', title: 'old' };
  const context = vm.createContext({ t, bindTranslatedAttribute, languageSelect: {},
    state: { busy: false, sessionId: 's' }, session, title,
    document: { createElement: () => input },
    dom: { sessionTitle: { textContent: '' } },
    api: async (_: string, options: any) => { requests.push(JSON.parse(options.body)); return { session: { title: 'new' } }; },
    renderSessionList() { rendered++; }, showStatus() { assert.fail('unexpected error'); },
  });
  vm.runInContext(source.slice(source.indexOf('function beginRename('), source.indexOf('function formatTime(')), context);
  vm.runInContext('beginRename(session, title)', context);
  assert.equal(replaced, true);
  input.value = 'new';
  handlers.keydown!({ key: 'Enter', isComposing: true, preventDefault() { assert.fail('IME must not submit'); } });
  assert.equal(requests.length, 0);
  handlers.keydown!({ key: 'Enter', preventDefault() {} });
  handlers.blur!({ relatedTarget: null });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, [{ title: 'new' }]);
  assert.equal(rendered, 1);
  vm.runInContext('beginRename(session, title)', context);
  input.value = 'discard';
  handlers.keydown!({ key: 'Escape', preventDefault() {} });
  handlers.blur!({ relatedTarget: null });
  assert.equal(requests.length, 1);
  assert.equal(rendered, 2);
});
