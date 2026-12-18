import { bindTranslatedText } from '../apps/web/src/shared/tool-locale.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { appendDiagnostic, startScrollDiagnostics } from '../apps/web/src/shared/scroll-diagnostics.js';

test('enabled diagnostics capture visible block geometry and export without message text', async () => {
  const source = readFileSync(new URL('../apps/web/src/shared/scroll-diagnostics.js', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '').replaceAll('export ', '');
  const elements: any[] = [];
  let blob!: Blob;
  let clicked = false;
  const rect = { top: 10, bottom: 50, left: 0, width: 300, height: 40 };
  const block = { textContent: 'PRIVATE MESSAGE', classList: { contains: (name: string) => name === 'markdown' },
    getBoundingClientRect: () => rect, clientHeight: 40, scrollHeight: 80 };
  const container = { scrollTop: 0, clientHeight: 500, scrollHeight: 700, clientWidth: 300, childElementCount: 1,
    lastElementChild: block, style: { getPropertyValue: () => '0px' }, addEventListener() {},
    getBoundingClientRect: () => ({ top: 0, bottom: 500 }), querySelectorAll: () => [block] };
  runInNewContext(source + '\nstartScrollDiagnostics(container, () => ({ follow: false }));', {
    bindTranslatedText, container, location: { search: '?scrollDebug=1' }, URLSearchParams, performance: { now: () => 10 },
    ResizeObserver: class { observe() {} disconnect() {} }, MutationObserver: class { observe() {} },
    window: { addEventListener() {} },
    document: { addEventListener() {}, body: { append() {} }, createElement(tag: string) {
      const element = { tag, dataset: {}, style: {}, append() {}, click() { clicked = true; } };
      elements.push(element); return element;
    } },
    getComputedStyle: () => ({ overflowX: 'hidden', overflowY: 'hidden' }),
    navigator: { userAgent: 'test-browser' }, devicePixelRatio: 1, innerWidth: 1000, innerHeight: 700,
    Blob, URL: { createObjectURL(value: Blob) { blob = value; return 'blob:test'; }, revokeObjectURL() {} }, setTimeout() {},
  });
  elements.find((item) => item.textContent === '标记异常').onclick();
  elements.find((item) => item.textContent === '导出滚动诊断').onclick();
  const text = await blob.text();
  const data = JSON.parse(text);
  assert.equal(clicked, true);
  assert.equal(data.events[0].type, 'start');
  const marker = data.events.find((event: any) => event.type === 'user-mark');
  assert.equal(marker.blocks[0].scrollHeight, 80);
  assert.equal(marker.blocks[0].overflowY, 'hidden');
  assert.equal(marker.blocks[0].kind, 'markdown');
  assert.equal(text.includes('PRIVATE MESSAGE'), false);
  assert.equal(data.events.at(-1).type, 'export');
});

test('scroll diagnostics retain only the latest 3000 events', () => {
  const events: { type: string; t: number }[] = [];
  for (let t = 0; t < 3500; t++) appendDiagnostic(events, { type: 'scroll', t });
  assert.equal(events.length, 3000);
  assert.equal(events[0]?.t, 500);
  assert.equal(events.at(-1)?.t, 3499);
});

test('scroll diagnostics are inert without explicit opt-in', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } });
  try {
    assert.equal(startScrollDiagnostics(null, () => { throw new Error('must not sample'); }), null);
  } finally {
    if (original) Object.defineProperty(globalThis, 'location', original);
    else Reflect.deleteProperty(globalThis, 'location');
  }
});
