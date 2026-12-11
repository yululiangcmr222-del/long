import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch { ({ chromium } = createRequire(join(tmpdir(), 'long-locale-browser', 'package.json'))('playwright-core')); }
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const [width, height] of [[1500, 850], [390, 850], [390, 320]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('harness-session', 'review'));
    await page.route('**/api/workspaces', r => r.fulfill({ json: { workspaces: [{ id: 'w', name: 'Review', path: 'C:/review' }] } }));
    const session = { id: 'review', workspaceId: 'w', title: 'Review', model: 'model' };
    await page.route('**/api/sessions**', r => r.fulfill({ json: new URL(r.request().url()).pathname === '/api/sessions' ? { sessions: [session] } : {
      session, workspace: { id: 'w', path: 'C:/review' },
      messages: Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `Original message ${i}` })), runs: [],
      contextBudget: { estimatedInputTokens: 8272, contextWindow: 131072, contextWindowSource: 'default' },
    } }));
    await page.goto(process.env.LONG_LOCALE_URL || 'http://127.0.0.1:52505');
    await page.locator('#context-budget:not([disabled])').waitFor();
    await page.locator('#messages').evaluate(el => { el.scrollTop = 150; });
    await page.waitForTimeout(200);
    const geometry = () => page.evaluate(() => {
      const box = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
      return { messages: box('#messages'), composer: box('.composer'), scroll: document.querySelector('#messages').scrollTop };
    });
    const before = await geometry();
    await page.click('#context-budget');
    assert.deepEqual(await geometry(), before, 'opening must not move conversation or composer');
    const panel = page.locator('#session-overview');
    const bounds = await panel.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height);
    await panel.click({ position: { x: 10, y: 10 } });
    assert.equal(await panel.isVisible(), true);
    await page.keyboard.press('Escape');
    assert.equal(await panel.isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'context-budget');
    await page.click('#context-budget');
    await page.click('#input');
    assert.equal(await panel.isVisible(), false);
    await page.click('#context-budget');
    await page.click('#context-budget');
    assert.equal(await panel.isVisible(), false);
    assert.deepEqual(await geometry(), before);
    if (width === 1500) {
      await page.click('#context-budget');
      await page.focus('#model-settings-open');
      await page.keyboard.press('Enter');
      await page.locator('#model-settings-dialog[open]').waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#model-settings-dialog').evaluate(el => el.open), false, 'Escape must dismiss the top modal');
      assert.equal(await panel.isVisible(), true, 'Escape in a modal must not dismiss the underlying overview');
      await page.keyboard.press('Escape');
      assert.equal(await panel.isVisible(), false);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'context-budget');
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS overview overlay: ${width}×${height}px, stable layout/scroll, dismissal and bounds`);
  }
} finally { await browser.close(); }
