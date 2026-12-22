// Optional browser smoke: install Playwright separately and set PLAYWRIGHT_MODULE to its file URL.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import { createChatServer } from '../packages/host/src/chat-server.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = await mkdtemp(join(tmpdir(), 'long-ui-'));
// This standalone smoke must never discover the developer's skills, servers or workspaces.
process.env.HARNESS_SKILLS_DIR = join(root, 'skills');
process.env.HARNESS_MCP_CONFIG = join(root, 'mcp.json');
process.env.HARNESS_WORKSPACES = '';
const server = createChatServer({ dataDir: root, mode: 'demo', workspace: root });
let browser;
try {
 await server.ready;
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
 const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
 await page.route('**/api/model-settings', async route => {
   const response = await route.fetch(); const config = await response.json();
   await route.fulfill({ json: { ...config, editable: true } });
 });
 await page.goto(`http://127.0.0.1:${server.address().port}`);
 await page.click('#model-settings-open');
 await page.evaluate(() => { window.settingsCloseCount = 0; document.querySelector('#model-settings-dialog').addEventListener('close', () => window.settingsCloseCount++); });
 await page.click('#provider-add');
 await page.fill('#settings-provider-name', 'Unsaved provider');
 await page.fill('#settings-api-key', 'test-unsaved-secret');
 const modelBounds = await page.locator('#model-settings-dialog').boundingBox();
 await page.click('#skills-settings-open');
 const skillBounds = await page.locator('#model-settings-dialog').boundingBox();
 for (const key of ['x', 'y', 'width', 'height']) if (Math.abs(modelBounds[key] - skillBounds[key]) > 1) throw Error(`Tab bounds changed: ${key}`);
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 if (process.env.UI_SCREENSHOT) await page.screenshot({ path: process.env.UI_SCREENSHOT });
 if (!await page.locator('#skills-search').isDisabled()) throw Error('Empty search enabled');
 await page.route('**/api/skills?q=*', route => route.fulfill({ json: { skills: [{ source: 'obra/superpowers', name: 'brainstorming', installs: 42 }] } }));
 await page.fill('#skills-query', 'superpowers'); await page.click('#skills-search');
 await page.locator('.skills-result').waitFor();
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 if (!await page.locator('.skills-result').innerText().then(text => text.includes('brainstorming'))) throw Error('Missing search result');
 await page.route('**/api/skills?scope=*', async route => {
   const response = await route.fetch(); const list = await response.json();
   await route.fulfill({ json: { ...list, packages: [{ source: 'fixture/broken', revision: 'a'.repeat(40), names: ['broken'] }], issues: [{ path: '/fixture/SKILL.md', message: 'Missing YAML frontmatter' }] } });
 });
 await page.click('#skills-refresh');
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 if (!(await page.locator('#skills-list').innerText()).includes('Missing YAML frontmatter')) throw Error('Discovery issue hidden');
 if (!await page.getByRole('button', { name: '移除 fixture/broken', exact: true }).isEnabled()) throw Error('Missing package recovery');
 await page.unroute('**/api/skills?scope=*');
 let removed = false, removalRequests = 0, packageDisabled = false;
 const skill = { name: 'healthy', description: 'Healthy package', path: '/fixture/healthy/SKILL.md' };
 await page.route('**/api/skills?scope=*', async route => {
   if (route.request().method() === 'POST') {
     const body = route.request().postDataJSON();
     if (body.source !== 'fixture/healthy') throw Error('Wrong package source');
     if (body.action === 'enable-package' || body.action === 'disable-package') {
       packageDisabled = body.action === 'disable-package';
       await route.fulfill({ json: { ok: true } }); return;
     }
     if (body.action !== 'remove') throw Error('Wrong package removal request');
     removalRequests++; removed = true;
     await route.fulfill({ json: { ok: true } }); return;
   }
   if (new URL(route.request().url()).searchParams.has('name')) {
     await route.fulfill({ json: { ...skill, content: 'Healthy instructions' } }); return;
   }
   const response = await route.fetch(); const list = await response.json();
   await route.fulfill({ json: { ...list, skills: removed ? [] : [skill], packages: removed ? [] : [{ source: 'fixture/healthy', revision: 'a'.repeat(40), names: ['healthy'], disabled: packageDisabled }], issues: [] } });
 });
 await page.click('#skills-refresh');
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 const heading = page.locator('.skills-group-heading');
 if (await heading.getAttribute('aria-expanded') !== 'false') throw Error('Group did not start collapsed');
 if (await page.getByRole('button', { name: 'healthy', exact: true }).isVisible()) throw Error('Collapsed group showed its skills');
 await page.click('#skills-refresh');
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 if (await page.locator('.skills-group-heading').getAttribute('aria-expanded') !== 'false') throw Error('Refresh expanded a collapsed group');
 await page.locator('.skills-group-heading').click();
 if (!await page.getByRole('button', { name: 'healthy', exact: true }).isVisible()) throw Error('Group did not expand');
 if (process.env.UI_SCREENSHOT) await page.screenshot({ path: process.env.UI_SCREENSHOT + '.groups.png' });
 await page.getByRole('button', { name: 'healthy', exact: true }).click();
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 await page.getByRole('switch', { name: '停用技能包 fixture/healthy', exact: true }).click();
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 if (!packageDisabled || !(await page.locator('#skills-packages').innerText()).includes('技能包已停用')) throw Error('Package disable state missing');
 await page.getByRole('switch', { name: '启用技能包 fixture/healthy', exact: true }).click();
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 if (packageDisabled) throw Error('Package enable failed');
 const removePackage = page.getByRole('button', { name: '移除技能包', exact: true });
 if (!await removePackage.count()) throw Error('Healthy package has no removal control');
 page.once('dialog', dialog => dialog.dismiss()); await removePackage.click();
 if (removalRequests !== 0 || !await page.locator('#skills-detail-panel').isVisible()) throw Error('Cancelled removal changed state');
 page.once('dialog', dialog => dialog.accept()); await removePackage.click();
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 if (removalRequests !== 1 || !await page.locator('#skills-add-panel').isVisible() || await page.getByRole('button', { name: 'healthy', exact: true }).count()) throw Error('Removal did not refresh the list');
 await page.unroute('**/api/skills?scope=*');
 await page.click('#skills-refresh');
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 await page.click('#skills-repo-tab');
 if (!await page.locator('#skills-install').isDisabled()) throw Error('Empty install enabled');
 await page.fill('#skills-source', 'not-a-repository'); await page.click('#skills-install');
 if (!(await page.locator('#skills-message').innerText()).includes('owner/repository')) throw Error('Missing inline validation');
 await page.route('**/api/skills?scope=*', route => route.fulfill({ status: 500, json: { error: 'fixture list failure' } }));
 await page.click('#skills-refresh');
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 if (!await page.locator('#skills-install').isDisabled()) throw Error('Install enabled after load failure');
 if (!(await page.locator('#skills-message').innerText()).includes('fixture list failure')) throw Error('Load failure hidden');
 await page.unroute('**/api/skills?scope=*'); await page.click('#skills-refresh');
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 if (!await page.locator('#skills-repo-panel').isVisible() || await page.locator('#skills-search-panel').isVisible()) throw Error('Install panel switch failed');
 await page.click('#skills-model-tab');
 if (!await page.locator('#model-settings-form').isVisible() || await page.locator('#skills-dialog').isVisible()) throw Error('Model switch failed');
 if (await page.locator('#settings-provider-name').inputValue() !== 'Unsaved provider' || await page.locator('#settings-api-key').inputValue() !== 'test-unsaved-secret') throw Error('Tab switch lost draft');
 await page.click('#skills-settings-open');
 await page.waitForFunction(() => !document.querySelector('#skills-dialog').hasAttribute('aria-busy'));
 await page.setViewportSize({ width: 390, height: 844 });
 const overflow = await page.locator('#skills-dialog').evaluate(el => el.scrollWidth > el.clientWidth);
 if (overflow) throw Error('Mobile dialog overflows');
 const mobileSkills = await page.locator('#model-settings-dialog').boundingBox();
 await page.click('#skills-model-tab');
 const mobileModels = await page.locator('#model-settings-dialog').boundingBox();
 for (const key of ['x', 'y', 'width', 'height']) if (Math.abs(mobileSkills[key] - mobileModels[key]) > 1) throw Error(`Mobile tab bounds changed: ${key}`);
 await page.click('#skills-settings-open');
 if (process.env.UI_SCREENSHOT) await page.screenshot({ path: process.env.UI_SCREENSHOT + '.mobile.png' });
 if (await page.evaluate(() => window.settingsCloseCount !== 0)) throw Error('Tab switch closed dialog');
 await page.click('#model-settings-close');
 if (await page.locator('#model-settings-dialog').isVisible()) throw Error('Close unexpectedly reopens model settings');
 await page.waitForFunction(() => document.querySelector('#settings-api-key').value === '');
 console.log('UI smoke passed: single dialog, draft retention, secret cleanup, validation, failure/retry, search, mobile bounds');
} finally {
 try { await browser?.close(); }
 finally {
   try { await server.shutdown(); }
   finally { await rm(root, { recursive: true, force: true }); }
 }
}
