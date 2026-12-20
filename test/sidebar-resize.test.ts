import assert from 'node:assert/strict';
import test from 'node:test';
import { sidebarWidth, stepSidebarWidth } from '../apps/web/src/shell/useSidebarResize.ts';

test('sidebar width validates stored values and leaves room for chat', () => {
  assert.equal(sidebarWidth('320', 1400), 320);
  assert.equal(sidebarWidth('bad', 1400), 256);
  assert.equal(sidebarWidth('', 1400), 256);
  assert.equal(sidebarWidth(-10, 1400), 256);
  assert.equal(sidebarWidth(100, 1400), 220);
  assert.equal(sidebarWidth(9999, 1400), 420);
  assert.equal(sidebarWidth(420, 950), 380);
});

test('keyboard steps resize the sidebar within bounds', () => {
  assert.equal(stepSidebarWidth('ArrowLeft', 320, 1400), 310);
  assert.equal(stepSidebarWidth('ArrowRight', 410, 1400), 420);
  assert.equal(stepSidebarWidth('Home', 320, 1400), 220);
  assert.equal(stepSidebarWidth('End', 320, 1400), 420);
  assert.equal(stepSidebarWidth('ArrowRight', 260, 800), 270);
  assert.equal(stepSidebarWidth('Escape', 320, 1400), undefined);
});
