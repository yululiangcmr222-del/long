import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createLocale } from '../examples/web/i18n.js';

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
test('transient status refreshes translated action and preserves external details', () => {
 const locale = createLocale();
 const dom = { status: { textContent: '', classList: { toggle() {} } } };
 const start = source.indexOf('function showStatus(');
 const end = source.indexOf('\n}', start) + 2;
 const context = { dom, t: locale.t, currentStatus: null as unknown };
 runInNewContext(`${source.slice(start, end)}\nshowStatus(() => t('feedback.failed', { action: t('feedback.remove'), error: '外部原文 /tmp/a' }), true);`, context);
 assert.match(dom.status.textContent, /外部原文 \/tmp\/a/);
 const chinese = dom.status.textContent;
 locale.setLocale('en');
 assert.equal(typeof context.currentStatus, 'function');
 dom.status.textContent = (context.currentStatus as () => string)();
 assert.notEqual(dom.status.textContent, chinese);
 assert.match(dom.status.textContent, /外部原文 \/tmp\/a/);
 runInNewContext("showStatus('external unchanged', true)", context);
 assert.equal(context.currentStatus, null);
});
