import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../apps/web/src/shared/model-settings.js', import.meta.url), 'utf8');
test('editing a name does not replace the navigation button being clicked', () => {
  const start = source.indexOf("  for (const id of ['settings-provider-id'");
  const end = source.indexOf("  $('settings-default-open').addEventListener", start);
  const handlers: (() => void)[] = [];
  let captured = 0;
  runInNewContext(source.slice(start, end), {
    $: () => ({ addEventListener: (_event: string, handler: () => void) => handlers.push(handler) }),
    capture: () => captured++, renderDefaults() {},
    renderNavigation: () => assert.fail('blur must not replace navigation before click'),
  });
  handlers.forEach((handler) => handler());
  assert.equal(captured, 4);
});

test('provider and model navigation captures edits before switching and blocks switches while saving', () => {
  const start = source.indexOf('  function renderNavigation()');
  const end = source.indexOf('  function render()', start);
  const buttons: any[] = [];
  const list = { replaceChildren() { buttons.length = 0; }, append(button: any) { buttons.push(button); } };
  let captures = 0;
  let renders = 0;
  const context = {
    draft: { providers: [{ name: 'Alpha', models: [{ name: 'A' }] }, { name: 'Beta', models: [{ name: 'B' }] }] },
    pi: 0, mi: 0, view: 'provider', saving: false,
    $: (id: string) => id === 'settings-provider-list' ? list : { setAttribute() {}, removeAttribute() {} },
    document: { createElement: () => ({ setAttribute() {}, addEventListener(_name: string, handler: () => void) { this.click = handler; }, click() {} }) },
    leaveEditor: () => captures++, render: () => renders++,
  };
  runInNewContext(`${source.slice(start, end)}\nrenderNavigation();`, context);
  assert.equal(buttons.length, 4);
  buttons[3].click();
  assert.equal(captures, 1);
  assert.equal(context.pi, 1);
  assert.equal(context.view, 'model');
  context.saving = true;
  buttons[0].click();
  assert.equal(context.pi, 1);
  assert.equal(renders, 1);
});
