import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { Box } from 'ink';
import { render } from 'ink-testing-library';
import { markdownLines, App } from '../apps/cli/src/cli-ui.ts';

test('terminal renders Markdown without raw emphasis or heading markers', () => {
  const view = render(h(Box, { flexDirection: 'column' }, ...markdownLines('# Weather\n\n**Warm** and `clear`\n\n- Dry')));
  assert.match(view.lastFrame()!, /Weather/);
  assert.match(view.lastFrame()!, /Warm and clear/);
  assert.doesNotMatch(view.lastFrame()!, /\*\*|# Weather|`clear`/);
  view.unmount();
});
test('terminal has a persistent input area and keyboard hints', () => {
  const view = render(h(App));
  assert.match(view.lastFrame()!, /❯/);
  assert.match(view.lastFrame()!, /Ctrl\+O/);
  view.unmount();
});
