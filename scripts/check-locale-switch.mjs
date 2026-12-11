// Usage: LONG_LOCALE_URL=http://127.0.0.1:52505 node scripts/check-locale-switch.mjs
// Requires Chrome and playwright-core (local install or the temporary browser harness).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch { ({ chromium } = createRequire(join(tmpdir(), 'long-locale-browser', 'package.json'))('playwright-core')); }
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const discoveryRequests = [];
  await page.route('**/api/model-settings', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: {
      editable: true, token: 'test', defaultModel: 'test/model', providers: [{ id: 'test', name: 'Test', baseUrl: 'https://example.invalid/v1', hasApiKey: true, models: [{ id: 'model' }] }],
    } });
    discoveryRequests.push(route.request().headers()['x-long-locale']);
    const english = route.request().headers()['x-long-locale'] === 'en';
    return route.fulfill({ status: 502, json: { error: english ? 'Failed to fetch models: upstream HTTP 502. Check the service status.' : '获取模型失败：上游 HTTP 502。请检查服务状态。', errorKey: 'server.upstream', errorOptions: { status: 502, hint: { errorKey: 'server.checkService', errorOptions: {} }, credential: '' } } });
  });
  await page.route('**/api/skills?*', route => route.fulfill({ json: {
    skills: [{ name: 'original-skill' }], packages: [{ source: 'original/repo', names: ['original-skill'], revision: '12345678', disabled: false }],
    disabled: [], token: 'test', root: 'C:/skills', issues: [],
  } }));
  await page.goto(process.env.LONG_LOCALE_URL || 'http://127.0.0.1:52505');
  await page.selectOption('#ui-locale', 'zh-CN');
  assert.deepEqual(await page.locator('#ui-locale option').allTextContents(), ['中文', '英文']);
  await page.selectOption('#ui-locale', 'en');
  assert.deepEqual(await page.locator('#ui-locale option').allTextContents(), ['Chinese', 'English']);
  assert.equal(await page.locator('#ui-locale').getAttribute('aria-label'), 'Interface language');
  await page.reload();
  assert.equal(await page.locator('#ui-locale').inputValue(), 'en');
  assert.deepEqual(await page.locator('#ui-locale option').allTextContents(), ['Chinese', 'English']);
  await page.selectOption('#ui-locale', 'zh-CN');
  await page.click('#model-settings-open');
  await page.locator('#settings-api-key:not([disabled])').waitFor();
  await page.fill('#settings-api-key', 'unsaved-draft');
  await page.focus('#settings-api-key');
  await page.evaluate(async () => (await import('/i18n.js')).setLocale('en'));
  assert.match(await page.locator('#settings-api-key').getAttribute('placeholder'), /Saved/);
  assert.equal(await page.locator('#settings-api-key').inputValue(), 'unsaved-draft');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-api-key');
  await page.click('#skills-settings-open');
  await page.locator('.skills-group-status').waitFor();
  await page.locator('.skills-group-heading').click();
  await page.fill('#skills-query', 'unsent search');
  await page.evaluate(async () => (await import('/i18n.js')).setLocale('zh-CN'));
  assert.match(await page.locator('.skills-group-status').innerText(), /已启用/);
  assert.equal(await page.locator('.skills-group-heading').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#skills-query').inputValue(), 'unsent search');
  await page.evaluate(async () => (await import('/i18n.js')).setLocale('en'));
  assert.match(await page.locator('.skills-group-status').innerText(), /enabled/);
  assert.match(await page.locator('.skills-group-switch').getAttribute('aria-label'), /Disable package original\/repo/);
  // Structured API errors must retranslate in place, without another request.
  await page.evaluate(async () => (await import('/i18n.js')).setLocale('zh-CN'));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('model-settings-dialog').open);
  await page.click('#model-settings-open');
  await page.locator('#settings-api-key:not([disabled])').waitFor();
  await page.click('#models-discover');
  await page.locator('#model-settings-error[data-state="error"]').waitFor();
  const chineseError = await page.locator('#model-settings-error').innerText();
  assert.match(chineseError, /获取模型失败：上游 HTTP 502/);
  await page.evaluate(async () => (await import('/i18n.js')).setLocale('en'));
  assert.match(await page.locator('#model-settings-error').innerText(), /Failed to fetch models: upstream HTTP 502\. Check the service status\./);
  assert.deepEqual(discoveryRequests, ['zh-CN']);
  assert.deepEqual(errors, []);
  console.log('PASS: settings labels and attributes switch in place; drafts, focus, and collapsed groups preserved.');
} finally { await browser.close(); }
