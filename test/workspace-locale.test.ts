import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocale } from '../examples/web/i18n.js';

test('workspace empty state and sandbox warning switch languages', () => {
  const api = createLocale();
  api.setLocale('en');
  assert.equal(api.t('nav.noDirectories'), 'No matching folders');
  assert.equal(api.t('runtime.unrestricted'), '⚠ Not sandboxed');
  assert.match(api.t('runtime.unrestrictedHint'), /modify local files/);
  api.setLocale('zh-CN');
  assert.equal(api.t('runtime.unrestricted'), '⚠ 未隔离');
});
