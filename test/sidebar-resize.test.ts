import assert from 'node:assert/strict';
import test from 'node:test';
import { sidebarWidth } from '../apps/web/src/shared/sidebar-resize.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('sidebar width validates stored values and leaves room for chat', () => {
  assert.equal(sidebarWidth('320', 1400), 320);
  assert.equal(sidebarWidth('bad', 1400), 232);
  assert.equal(sidebarWidth('', 1400), 232);
  assert.equal(sidebarWidth(-10, 1400), 232);
  assert.equal(sidebarWidth(100, 1400), 220);
  assert.equal(sidebarWidth(9999, 1400), 420);
  assert.equal(sidebarWidth(420, 950), 380);
});

test('dragging, keyboard, reset and viewport changes preserve the preferred width', () => {
  const source = readFileSync(new URL('../apps/web/src/shared/sidebar-resize.js', import.meta.url), 'utf8').replaceAll('export ', '');
  const handlers = new Map<string, (event?: any) => void>();
  const classes = new Set<string>();
  const saved = new Map([['sidebar-width', '420']]);
  let pixels = 0;
  let resize = () => {};
  const handle = {
    setAttribute() {}, focus() {}, setPointerCapture() {},
    addEventListener: (name: string, fn: (event?: any) => void) => handlers.set(name, fn),
  };
  const window = { innerWidth: 1400, addEventListener: (_name: string, fn: () => void) => { resize = fn; } };
  runInNewContext(`${source}\ninitSidebarResize(sidebar, storage);`, {
    window,
    document: { getElementById: () => handle, body: { classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) } } },
    sidebar: { style: { setProperty: (_name: string, value: string) => { pixels = parseInt(value); } }, getBoundingClientRect: () => ({ width: pixels }) },
    storage: { get: (key: string) => saved.get(key), set: (key: string, value: string) => saved.set(key, value) },
  });
  assert.equal(pixels, 420);
  window.innerWidth = 950; resize(); assert.equal(pixels, 380);
  window.innerWidth = 1400; resize(); assert.equal(pixels, 420);
  handlers.get('pointerdown')!({ button: 0, clientX: 420, pointerId: 1, preventDefault() {} });
  handlers.get('pointermove')!({ clientX: 320 });
  assert.equal(pixels, 320);
  assert.ok(classes.has('resizing-sidebar'));
  handlers.get('pointerup')!();
  assert.equal(classes.size, 0);
  assert.equal(saved.get('sidebar-width'), '320');
  handlers.get('keydown')!({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(pixels, 310);
  handlers.get('dblclick')!();
  assert.equal(pixels, 232);
  assert.equal(saved.get('sidebar-width'), '232');
  handlers.get('pointerdown')!({ button: 0, clientX: 250, pointerId: 2, preventDefault() {} });
  handlers.get('pointercancel')!();
  assert.equal(classes.size, 0);
});
