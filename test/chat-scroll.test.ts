import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { turnSpacer } from '../examples/web/chat-scroll.js';

test('turn spacer fills only the space needed to align the prompt', () => {
  assert.equal(turnSpacer(1000, 1150, 600), 434);
  assert.equal(turnSpacer(1000, 1800, 600), 0);
  assert.equal(turnSpacer(0, 100, 600), 500);
});

test('prompt anchoring holds during output and completion; latest opts into following', () => {
  const source = readFileSync(new URL('../examples/web/chat-scroll.js', import.meta.url), 'utf8').replaceAll('export ', '');
  let bottom = 1150;
  const listeners = new Map<string, (event: any) => void>();
  const container = {
    scrollTop: 0, clientHeight: 600, clientWidth: 780, clientLeft: 0, style: { paddingBottom: '' }, children: [] as unknown[],
    getBoundingClientRect: () => ({ top: 0, left: 0 }),
    lastElementChild: { getBoundingClientRect: () => ({ top: 1000 - container.scrollTop, height: bottom - 1000 }) },
    addEventListener: (name: string, fn: (event: any) => void) => listeners.set(name, fn),
  };
  const anchor = { isConnected: true, getBoundingClientRect: () => ({ top: 1000 - container.scrollTop }) };
  const jump = { hidden: true };
  const controller = runInNewContext(`${source}\ncreateChatScroll(container, jump);`, {
    container, jump, getComputedStyle: () => ({ paddingBottom: '0', marginBottom: '0' }),
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    ResizeObserver: class { observe() {} disconnect() {} }, MutationObserver: class { observe() {} },
  });
  controller.beginTurn(anchor); controller.update();
  assert.equal(container.scrollTop, 984);
  assert.equal(container.style.paddingBottom, '434px');
  bottom = 1400; controller.update();
  assert.equal(container.scrollTop, 984);
  assert.equal(container.style.paddingBottom, '184px');
  controller.request(true); controller.update();
  assert.equal(container.scrollTop, 984, 'ordinary forced updates must not override the prompt anchor');
  bottom = 2000; controller.update();
  assert.equal(container.scrollTop, 984);
  assert.equal(jump.hidden, false);
  controller.latest(); assert.equal(container.scrollTop, 1400);
  bottom = 2200; controller.update(); assert.equal(container.scrollTop, 1600);
  container.scrollTop = 1200; listeners.get('scroll')!({});
  bottom = 2400; controller.update(); assert.equal(container.scrollTop, 1200);
  container.scrollTop = 1800; listeners.get('scroll')!({});
  bottom = 2500; controller.update(); assert.equal(container.scrollTop, 1800, 'layout scroll near bottom must not resume follow');
  listeners.get('wheel')!({ deltaY: 100 });
  container.scrollTop = 1900; listeners.get('scroll')!({});
  bottom = 2600; controller.update(); assert.equal(container.scrollTop, 1900, 'manual scrolling does not silently resume following');
  assert.equal(jump.hidden, false, 'latest remains available while following is paused');
  controller.latest(); assert.equal(container.scrollTop, 2000);
  listeners.get('touchmove')!({});
  bottom = 2700; controller.update(); assert.equal(container.scrollTop, 2000, 'touch scrolling pauses following');
  controller.beginTurn(anchor); controller.update();
  listeners.get('scroll')!({});
  bottom = 2800; controller.update(); assert.equal(container.scrollTop, 984, 'programmatic anchor scroll must not resume follow');
  controller.reset(); controller.update(); assert.equal(container.scrollTop, 2200);
  container.scrollTop = 1700;
  bottom = 3000; controller.update();
  assert.equal(container.scrollTop, 1700, 'streaming paint must respect scrolling before the scroll event arrives');
  controller.latest(); assert.equal(container.scrollTop, 2400);
  listeners.get('pointerdown')!({ target: container, clientX: 100 });
  bottom = 3100; controller.update(); assert.equal(container.scrollTop, 2500, 'ordinary content clicks do not pause following');
  listeners.get('pointerdown')!({ target: container, clientX: 790 });
  bottom = 3200; controller.update(); assert.equal(container.scrollTop, 2500, 'scrollbar interaction pauses immediately');
});
