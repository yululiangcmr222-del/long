// Usage: LONG_LOCALE_URL=http://127.0.0.1:52505 node scripts/check-dialog-locale.mjs
// Requires Chrome and playwright-core (local install or the temporary browser harness).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch { ({ chromium } = createRequire(join(tmpdir(), 'long-locale-browser', 'package.json'))('playwright-core')); }
const browser = await chromium.launch({ channel: 'chrome' });
const setLocale = (page, locale) => page.evaluate(async value => (await import('/i18n.js')).setLocale(value), locale);
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const workspace = { id: 'w', name: 'Review', path: 'C:/review', projectRoot: 'C:/review', checkoutRoot: 'C:/review', branch: null };
  const session = { id: 'review', workspaceId: 'w', title: 'Review', model: 'model' };
  await page.route('**/api/workspaces', route => route.fulfill({ json: { workspaces: [workspace] } }));
  await page.route('**/api/sessions**', route => route.fulfill({ json: new URL(route.request().url()).pathname === '/api/sessions' ? { sessions: [session] } : {
    session, workspace, messages: [{ role: 'user', content: 'Original message' }], runs: [], contextBudget: null,
  } }));
  await page.route('**/api/directories**', route => {
    const path = new URL(route.request().url()).searchParams.get('path');
    if (path === 'C:/missing') return route.fulfill({ status: 404, json: { error: '未找到。', errorKey: 'server.notFound', errorOptions: {} } });
    return route.fulfill({ json: { path: 'C:/review', parent: 'C:/', home: 'C:/home', roots: ['C:/'], directories: [] } });
  });
  await page.route('**/api/worktrees**', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { trees: [
      { path: 'C:/review', branch: 'main', main: true, locked: false, checkoutId: 'a' },
      { path: 'C:/wt/feature', branch: 'feature', main: false, locked: false, checkoutId: 'b' },
    ], token: 'test' } });
    return route.fulfill({ status: 409, json: { error: '有运行或待恢复任务，不能移除。', errorKey: 'server.pendingRuns', errorOptions: {} } });
  });
  await page.goto(process.env.LONG_LOCALE_URL || 'http://127.0.0.1:52505');
  await page.selectOption('#ui-locale', 'zh-CN');

  // Changing locale must not detach the editor or turn selector focus into a rename submission.
  await page.locator('.session .row-menu summary').first().click();
  await page.locator('.session .row-menu button').filter({ hasText: '重命名' }).first().click();
  const editor = page.locator('.session-rename');
  await editor.fill('unfinished title');
  await editor.evaluate(input => input.setSelectionRange(2, 7));
  await setLocale(page, 'en');
  assert.equal(await editor.count(), 1, 'rename editor survives a locale change');
  assert.deepEqual(await editor.evaluate(input => [input === document.activeElement, input.value, input.selectionStart, input.selectionEnd]), [true, 'unfinished title', 2, 7]);
  await page.locator('#ui-locale').focus();
  await page.selectOption('#ui-locale', 'zh-CN');
  assert.deepEqual(await editor.evaluate(input => [input === document.activeElement, input.value, input.selectionStart, input.selectionEnd]), [true, 'unfinished title', 2, 7]);
  await editor.press('Escape');
  assert.equal(await page.locator('#checkout-selector').textContent(), '分离 HEAD ▾');
  await setLocale(page, 'en');
  assert.equal(await page.locator('#checkout-selector').textContent(), 'Detached HEAD ▾');
  await setLocale(page, 'zh-CN');

  // Folder picker: bound loading/empty/error copy switches in place and keeps the typed path.
  await page.click('#workspace-toggle');
  await page.locator('#folder-dialog[open]').waitFor();
  await page.waitForFunction(() => document.getElementById('folder-list').textContent.includes('没有子文件夹'));
  const emptyChinese = await page.locator('#folder-list').innerText();
  assert.match(emptyChinese, /没有子文件夹/);
  await setLocale(page, 'en');
  assert.equal(await page.locator('#folder-list').innerText(), 'No subfolders. You can use the current folder.');
  await setLocale(page, 'zh-CN');
  assert.equal(await page.locator('#folder-list').innerText(), emptyChinese);
  await page.fill('#workspace-path', 'C:/missing');
  await page.locator('#workspace-form .button').first().click();
  await page.waitForFunction(() => document.getElementById('folder-error').textContent !== '');
  assert.match(await page.locator('#folder-error').innerText(), /目录浏览接口尚未启用/);
  await setLocale(page, 'en');
  assert.match(await page.locator('#folder-error').innerText(), /Folder browsing is unavailable/);
  assert.equal(await page.locator('#workspace-path').inputValue(), 'C:/missing');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('folder-dialog').open);

  // Worktree dialog: labels, attributes and structured errors switch without losing drafts.
  await setLocale(page, 'zh-CN');
  await page.locator('.project-menu summary').first().click();
  await page.locator('.project-menu .row-menu-panel button').nth(1).click();
  await page.locator('#worktree-dialog[open]').waitFor();
  await page.locator('#worktree-options .worktree-row').first().waitFor();
  assert.equal(await page.locator('#worktree-title').innerText(), '管理 Git 工作区');
  assert.match(await page.locator('#worktree-options .worktree-status').first().innerText(), /当前/);
  const removeLabel = await page.locator('#worktree-options .worktree-remove').first().getAttribute('aria-label');
  assert.match(removeLabel, /移除/);
  await page.fill('#worktree-search', 'feature');
  await page.fill('#worktree-branch', 'draft-branch');
  await page.locator('#worktree-form button').click();
  await page.waitForFunction(() => /不能移除/.test(document.getElementById('worktree-feedback').textContent));
  await setLocale(page, 'en');
  assert.equal(await page.locator('#worktree-title').innerText(), 'Manage Git worktrees');
  assert.equal(await page.locator('#worktree-options .worktree-row').count(), 1);
  assert.match(await page.locator('#worktree-options .worktree-row').innerText(), /feature/);
  assert.match(await page.locator('#worktree-options .worktree-remove').first().getAttribute('aria-label'), /^Remove /);
  assert.match(await page.locator('#worktree-feedback').innerText(), /Cannot remove while tasks are running or awaiting recovery\./);
  assert.equal(await page.locator('#worktree-search').inputValue(), 'feature');
  assert.equal(await page.locator('#worktree-branch').inputValue(), 'draft-branch');
  assert.deepEqual(errors, []);
  console.log('PASS: folder and worktree dialogs switch copy, attributes and structured errors in place; drafts preserved.');
} finally { await browser.close(); }
