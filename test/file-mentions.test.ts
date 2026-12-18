import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mentionAt, mentionText } from '../apps/web/src/shared/file-mentions.js';
import { fileIcon } from '../apps/web/src/shared/file-icons.js';

test('file mentions resolve the token at the caret and preserve directory spaces', () => {
  assert.deepEqual(mentionAt('@"src/my dir/a', 14), { start: 0, path: 'src/my dir/', query: 'a', quoted: true });
  assert.equal(mentionAt('@package-lock.json ', 19), null);
  assert.deepEqual(mentionText('package-lock.json', false), { text: '@package-lock.json ', caret: 19 });
  const directory = mentionText('my dir', true);
  assert.equal(directory.text, '@"my dir/"');
  assert.deepEqual(mentionAt(directory.text, directory.caret), { start: 0, path: 'my dir/', query: '', quoted: true });
  assert.equal(mentionText('my dir/a.ts', false).text, '@"my dir/a.ts" ');
  assert.equal(mentionAt('mail@host', 9), null);
  assert.equal(mentionAt('@foo\nbar', 8), null);
  assert.deepEqual(mentionAt('看 @src/a 其他', 8), { start: 2, path: 'src/', query: 'a', quoted: false });
});
test('file icons exist and popup does not participate in chat layout', () => {
  for (const name of ['main.ts', 'foo.py', 'a.json', '.env', 'unknown', 'Dockerfile']) {
    assert.ok(existsSync(new URL('../apps/web/dist' + fileIcon(name), import.meta.url)));
  }
  assert.ok(existsSync(new URL('../apps/web/dist' + fileIcon('src', true), import.meta.url)));
  const css = readFileSync(new URL('../apps/web/src/shared/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.file-mentions \{ position: absolute/);
  const desktop = JSON.parse(readFileSync(new URL('../apps/desktop/package.json', import.meta.url), 'utf8'));
  assert.ok(desktop.build.extraResources[0].filter.includes('icons/**/*'));
  const portable = readFileSync(new URL('../scripts/package.py', import.meta.url), 'utf8');
  assert.ok(portable.includes('web-dist/**/*'));
  assert.ok(existsSync('apps/web/dist/icons/PI-WEB-LICENSE'));
});
