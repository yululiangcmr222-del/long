import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createChatScroll, turnSpacer } from '../examples/web/chat-scroll.js';

test('turn spacer fills only the space needed to align the prompt', () => {
  assert.equal(turnSpacer(1000, 1150, 600), 434);
  assert.equal(turnSpacer(1000, 1800, 600), 0);
  assert.equal(turnSpacer(0, 100, 600), 500);
  const css = readFileSync(new URL('../examples/web/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.messages::after \{[^}]*height: var\(--turn-spacer, 0px\)/);
});

test('prompt anchors until output fills the viewport; manual scrolling pauses following', (t) => {
  let bottom = 1150;
  const listeners = new Map<string, (event: any) => void>();
  const container = {
    scrollTop: 0, clientHeight: 600, clientWidth: 780, clientLeft: 0, style: { spacer: '', setProperty(_name: string, value: string) { this.spacer = value; }, removeProperty() { this.spacer = ''; } }, children: [] as unknown[],
    getBoundingClientRect: () => ({ top: 0, left: 0 }),
    lastElementChild: { getBoundingClientRect: () => ({ top: 1000 - container.scrollTop, height: bottom - 1000 }) },
    addEventListener: (name: string, fn: (event: any) => void) => listeners.set(name, fn),
  };
  const anchor = { isConnected: true, getBoundingClientRect: () => ({ top: 1000 - container.scrollTop }) };
  const jump = { hidden: true };
  const globals = {
    location: { search: '' }, getComputedStyle: () => ({ paddingBottom: '0', marginBottom: '0' }),
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    ResizeObserver: class { observe() {} disconnect() {} }, MutationObserver: class { observe() {} },
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name));
  }
  const controller = createChatScroll(container, jump);
  controller.beginTurn(anchor); controller.update();
  assert.equal(container.scrollTop, 984);
  assert.equal(container.style.spacer, '434px');
  assert.equal(jump.hidden, true, 'short visible output needs no jump button');
  bottom = 1400; controller.update();
  assert.equal(container.scrollTop, 984);
  assert.equal(container.style.spacer, '184px');
  controller.reset(false);
  assert.equal(container.style.spacer, '', 'reset removes the temporary spacer');
  controller.beginTurn(anchor); controller.update();
  assert.equal(jump.hidden, true, 'visible output remains free of a redundant jump button');
  controller.request(); controller.update();
  assert.equal(container.scrollTop, 984, 'scheduled updates must not override the prompt anchor');
  bottom = 2000; controller.update();
  assert.equal(container.scrollTop, 1400, 'long output follows naturally once the viewport is full');
  assert.equal(jump.hidden, true);
  controller.latest(); assert.equal(container.scrollTop, 1400);
  assert.equal(jump.hidden, true, 'reaching latest hides the button');
  bottom = 2200; controller.update(); assert.equal(container.scrollTop, 1600);
  container.scrollTop = 1200; listeners.get('scroll')!({});
  bottom = 2400; controller.update(); assert.equal(container.scrollTop, 1200);
  container.scrollTop = 1800; listeners.get('scroll')!({});
  assert.equal(jump.hidden, true, 'manual scrolling to latest also hides the button while follow remains paused');
  bottom = 2500; controller.update(); assert.equal(container.scrollTop, 1900, 'scrolling down to the tail resumes following');
  listeners.get('wheel')!({ deltaY: -100 });
  container.scrollTop = 1500; listeners.get('scroll')!({});
  listeners.get('wheel')!({ deltaY: 100 });
  container.scrollTop = 1900; listeners.get('scroll')!({});
  bottom = 2600; controller.update(); assert.equal(container.scrollTop, 2000, 'returning to the tail resumes following');
  assert.equal(jump.hidden, true);
  controller.latest(); assert.equal(container.scrollTop, 2000);
  listeners.get('touchmove')!({});
  bottom = 2700; controller.update(); assert.equal(container.scrollTop, 2000, 'touch scrolling pauses following');
  controller.beginTurn(anchor); controller.update();
  listeners.get('scroll')!({});
  bottom = 2800; controller.update(); assert.equal(container.scrollTop, 2200, 'new turns resume following after their initial anchor');
  controller.reset(); controller.update(); assert.equal(container.scrollTop, 2200);
  container.scrollTop = 1700;
  bottom = 3000; controller.update();
  assert.equal(container.scrollTop, 1700, 'streaming paint must respect scrolling before the scroll event arrives');
  container.scrollTop = 0; listeners.get('scroll')!({});
  controller.request(); bottom = 3050; controller.update();
  assert.equal(container.scrollTop, 0, 'forced render requests must not resume following in restored sessions without an anchor');
  assert.equal(controller.following, false);
  controller.reset(false); controller.request(); controller.update();
  assert.equal(container.scrollTop, 0, 'history replacement can preserve paused reading');
  assert.equal(controller.following, false);
  bottom = 3000;
  controller.latest(); assert.equal(container.scrollTop, 2400);
  listeners.get('pointerdown')!({ target: container, clientX: 100 });
  bottom = 3100; controller.update(); assert.equal(container.scrollTop, 2500, 'ordinary content clicks do not pause following');
  listeners.get('click')!({ target: { closest: () => ({}) } });
  bottom = 3600; controller.update();
  assert.equal(container.scrollTop, 2500, 'expanding details must not follow their new bottom');
  bottom = 3100; controller.update();
  assert.equal(container.scrollTop, 2500, 'collapsing details keeps the reading position');
  assert.equal(controller.following, false);
  controller.latest();
  listeners.get('pointerdown')!({ target: container, clientX: 790 });
  bottom = 3200; controller.update(); assert.equal(container.scrollTop, 2500, 'scrollbar interaction pauses immediately');
  container.scrollTop = 2800;
  listeners.get('scroll')!({});
  assert.equal(controller.following, false, 'scrolling beyond real content into padding must not resume following');
  controller.update();
  assert.equal(container.scrollTop, 2800, 'padding scroll must not snap back to real content');
});
