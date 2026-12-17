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
  let tailReads = 0;
  const listeners = new Map<string, (event: any) => void>();
  const container = {
    scrollTop: 0, clientHeight: 600, clientWidth: 780, clientLeft: 0, style: { spacer: '', setProperty(_name: string, value: string) { this.spacer = value; }, removeProperty() { this.spacer = ''; } }, children: [] as unknown[],
    getBoundingClientRect: () => ({ top: 0, left: 0 }),
    lastElementChild: { getBoundingClientRect() { tailReads++; return { top: 1000 - container.scrollTop, height: bottom - 1000 }; } },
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
  tailReads = 0;
  container.scrollTop = 1800; listeners.get('scroll')!({});
  assert.equal(tailReads, 1, 'measure the tail only once per downward scroll');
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
  const details = { open: false };
  let summaryTop = 2600;
  const summary = { parentElement: details, isConnected: true, getBoundingClientRect: () => ({ top: summaryTop - container.scrollTop }) };
  const toggle = () => {
    listeners.get('click')!({ target: { closest: () => summary } });
    details.open = !details.open;
  };
  toggle();
  bottom = 3600; controller.update();
  assert.equal(container.scrollTop, 2500, 'expanding details must not follow their new bottom');
  container.scrollTop = 2800; listeners.get('scroll')!({});
  bottom = 3700; controller.update();
  summaryTop = 2700; // Streaming content above the card grew by 100px.
  toggle();
  bottom = 3200; controller.update();
  assert.equal(container.scrollTop, 2800, 'collapse preserves the current reading position, not the old expansion position');
  assert.equal(summary.getBoundingClientRect().top, -100);
  bottom = 3300; controller.update();
  assert.equal(container.scrollTop, 2800, 'streaming stays paused after restoring');
  assert.equal(controller.following, false);
  // Live traces start open without a user expansion click.
  controller.reset(false);
  let actualTop = 2500;
  Object.defineProperty(container, 'scrollTop', {
    configurable: true,
    get: () => Math.min(actualTop, Math.max(0, bottom + (parseFloat(container.style.spacer) || 0) - 600)),
    set: (value: number) => { actualTop = Math.min(value, Math.max(0, bottom + (parseFloat(container.style.spacer) || 0) - 600)); },
  });
  bottom = 3600;
  summaryTop = 2600;
  details.open = true;
  toggle();
  bottom = 2900;
  controller.update();
  assert.equal(summary.getBoundingClientRect().top, 100, 'first collapse of auto-open trace preserves its screen position even at scroll bounds');
  controller.update();
  assert.equal(container.scrollTop, 2500, 'restoration space survives subsequent paints');
  assert.equal(jump.hidden, false, 'restoration space keeps the latest button available');
  container.scrollTop = 2300;
  listeners.get('scroll')!({});
  assert.equal(jump.hidden, false, 'scroll events must also retain the release button');
  controller.update();
  assert.equal(jump.hidden, false);
  container.scrollTop = 2500;
  let childTop = 2400;
  const historyDetail = { open: false, dataset: {}, classList: ['reasoning'] };
  const changesDetail = { open: true, dataset: {}, classList: ['file-changes'] };
  const toolA = { open: true, dataset: { callId: 'A' }, classList: ['tool'] };
  let historyDetails = [historyDetail, toolA, changesDetail];
  container.children = [{
    matches: () => true,
    getBoundingClientRect: () => ({ top: childTop - container.scrollTop, bottom: childTop + 500 - container.scrollTop }),
    querySelectorAll: () => historyDetails,
  }];
  const message = container.children[0];
  container.children.unshift({ matches: () => false, getBoundingClientRect: () => ({ top: 0, bottom: 0 }), querySelectorAll: () => [] });
  const reading = controller.captureReading();
  container.children = [message];
  controller.reset(false);
  assert.equal(container.scrollTop, 2300, 'removing the spacer clamps the browser scroll range');
  controller.restoreReading(reading);
  assert.equal(container.scrollTop, 2500, 'history restoration restores the spacer before the reading position');
  controller.reset(false);
  childTop += 100;
  historyDetail.open = true;
  controller.restoreReading(reading);
  assert.equal(container.scrollTop, 2600, 'history keeps the visible message anchored when earlier content grows');
  assert.equal(historyDetail.open, false, 'history restores the reader’s collapsed details');
  const toolB = { open: false, dataset: { callId: 'B' }, classList: ['tool'] };
  toolA.open = false;
  changesDetail.open = false;
  historyDetails = [historyDetail, toolB, toolA, changesDetail];
  controller.restoreReading(reading);
  assert.equal(toolB.open, false, 'a new tool must not inherit another tool’s expansion');
  assert.equal(toolA.open, true, 'an existing tool keeps its state after reordering');
  assert.equal(changesDetail.open, true, 'new tools must not shift the file-changes state');
  historyDetails = [historyDetail, changesDetail];
  changesDetail.open = false;
  controller.restoreReading(reading);
  assert.equal(changesDetail.open, true, 'removed tools must not shift the file-changes state');
  changesDetail.open = false;
  controller.reset(true);
  controller.restoreReading(reading, true);
  assert.equal(changesDetail.open, true, 'following history refresh also restores expansion');
  assert.equal(controller.following, true, 'restoring expansion must retain automatic following');
  assert.equal(container.scrollTop, 2300, 'following history refresh uses the bottom, not the saved reading position');
  assert.equal(parseFloat(container.style.spacer) || 0, 0, 'following refresh releases old restoration space');
  controller.latest();
  assert.equal(parseFloat(container.style.spacer) || 0, 0, 'latest removes restoration space');
  assert.equal(container.scrollTop, 2300);
  assert.equal(controller.following, true, 'releasing restoration space must not look like manual upward scrolling');
  assert.equal(jump.hidden, true, 'latest hides the button once restoration space is released');
  Object.defineProperty(container, 'scrollTop', { configurable: true, writable: true, value: 2300 });
  bottom = 3100;
  controller.latest();
  listeners.get('pointerdown')!({ target: container, clientX: 790 });
  bottom = 3200; controller.update(); assert.equal(container.scrollTop, 2500, 'scrollbar interaction pauses immediately');
  container.scrollTop = 2800;
  listeners.get('scroll')!({});
  assert.equal(controller.following, false, 'scrolling beyond real content into padding must not resume following');
  controller.update();
  assert.equal(container.scrollTop, 2800, 'padding scroll must not snap back to real content');
});
