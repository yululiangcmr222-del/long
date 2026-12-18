import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { outlineLabel, railScrollTop, currentOutlineIndex } from '../apps/web/src/shared/conversation-outline.js';

test('outline floats without changing the conversation layout', () => {
  const css = readFileSync(new URL('../apps/web/src/shared/conversation-outline.css', import.meta.url), 'utf8');
  assert.match(css, /#conversation-outline\s*\{[^}]*position:\s*absolute/);
  assert.doesNotMatch(css, /\.main|\.topbar|\.messages|\.composer/);
  assert.match(css, /\.outline-toggle\[hidden\]\s*\{\s*display:\s*none/);
});

test('hover rail leaves native scrollbar space and bounds its decorative ticks', () => {
  const source = readFileSync(new URL('../apps/web/src/shared/conversation-outline.js', import.meta.url), 'utf8');
  assert.ok(source.includes('Math.max(16, container.offsetWidth - container.clientWidth)'));
  assert.ok(source.includes('toggle.style.right = `${gutter}px`'));
  assert.ok(source.includes('new ResizeObserver(() => { positionRail(); updateProgress(); })'));
  assert.ok(source.includes('resize.observe(container)'));
  assert.ok(source.includes('resize.disconnect()'));
  assert.ok(source.includes('mutations.disconnect()'));
  assert.ok(source.includes("container.addEventListener('scroll'"));
  assert.ok(source.includes('toggle.replaceChildren(progress,'));
  assert.ok(source.includes('.slice(0, 40)'));
});

test('outline hides its own scrollbar and follows the active item without scrolling the page', () => {
  const css = readFileSync(new URL('../apps/web/src/shared/conversation-outline.css', import.meta.url), 'utf8');
  const source = readFileSync(new URL('../apps/web/src/shared/conversation-outline.js', import.meta.url), 'utf8');
  assert.match(css, /\.outline-list\s*\{[^}]*scrollbar-width:\s*none/);
  assert.match(css, /\.outline-list::-webkit-scrollbar\s*\{\s*display:\s*none/);
  assert.ok(source.includes('if (changed) revealActive()'));
  assert.ok(source.includes('list.scrollTop += rect.bottom - viewport.bottom'));
  assert.ok(!source.includes('.scrollIntoView('));
});

test('chapter selection uses the preceding heading even in a long section', () => {
  const entries = [-1200, -600, 900].map(top => ({ target: { getBoundingClientRect: () => ({ top }) } }));
  assert.equal(currentOutlineIndex(entries, 24), 1);
  assert.equal(currentOutlineIndex(entries, -2000), 0);
  assert.equal(currentOutlineIndex(entries, 1000), 2);
});

test('rail seeking maps its marker travel to the full scroll range and clamps endpoints', () => {
  assert.equal(railScrollTop(122, 100, 244, 1200, 200), 0);
  assert.equal(railScrollTop(222, 100, 244, 1200, 200), 500);
  assert.equal(railScrollTop(322, 100, 244, 1200, 200), 1000);
  assert.equal(railScrollTop(-100, 100, 244, 1200, 200), 0);
  assert.equal(railScrollTop(900, 100, 244, 1200, 200), 1000);
  assert.equal(railScrollTop(200, 100, 244, 100, 200), 0);
  assert.equal(railScrollTop(200, 100, 20, 1200, 200), 0);
});

test('navigation summaries redact links and common credentials before truncation', () => {
  assert.equal(outlineLabel('检查 https://private.example/path?token=secret'), '检查 [链接]');
  assert.equal(outlineLabel('Bearer example-access-token'), '[访问令牌]');
  assert.equal(outlineLabel('password="two words" token=abc 密码：秘密'), 'password=[已隐藏] token=[已隐藏] 密码：[已隐藏]');
  assert.equal(outlineLabel('eyJhbGciOiJIUzI1NiJ9abcdefgh.eyJzdWIiOiIxMjM0NTYifQ.signature'), '[长标识已隐藏]');
  assert.equal(outlineLabel('普通提问：怎么排查接口超时？'), '普通提问：怎么排查接口超时？');
  assert.equal(outlineLabel('https://private.example/path', 4), '[链接]');
});

test('outline labels collapse whitespace and bound long questions', () => {
  assert.equal(outlineLabel('  hello\n world  '), 'hello world');
  assert.equal(outlineLabel('abcdef', 4), 'abcd…');
  assert.equal(outlineLabel('abcd', 4), 'abcd');
  assert.equal(outlineLabel('\n '), '');
});
