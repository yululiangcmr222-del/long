import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
const menuItem = source.match(/\{ label: 'settings\.remove', title:[^\n]+/)![0];

function removal(overrides = {}) {
  return runInNewContext(`(${menuItem.trim().replace(/,$/, '')})`, {
    workspace: { id: 'missing', unavailable: true, unavailableReason: 'missing-directory' },
    running: false,
    state: { creatingSession: false },
    isLastAvailableWorkspace: () => false,
    removeWorkspace: () => {},
    ...overrides,
  });
}

test('missing workspace uses the normal sidebar removal action', () => {
  const item = removal();
  assert.equal(item.disabled, false);
  assert.equal(item.title, 'settings.sidebarOnly');
  let removed: string | undefined;
  removal({ removeWorkspace: (id: string) => { removed = id; } }).action();
  assert.equal(removed, 'missing');
});

test('workspace removal retains running, creation and last-workspace guards', () => {
  assert.equal(removal({ running: true }).disabled, true);
  assert.equal(removal({ state: { creatingSession: true } }).disabled, true);
  assert.equal(removal({ isLastAvailableWorkspace: () => true }).disabled, true);
});
