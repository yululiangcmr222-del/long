import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bindImagePreview } from '../examples/web/image-preview.js';

test('pending images sit outside the input box in a single scrolling row', () => {
  const html = readFileSync(new URL('../examples/web/index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../examples/web/styles.css', import.meta.url), 'utf8');
  assert.match(html, /id="image-previews"[^>]*><\/div>\s*<div id="composer-inner"/);
  assert.match(css, /\.image-previews \{[^}]*overflow-x: auto/);
  assert.match(css, /\.attachment-tile \{[^}]*flex: 0 0 auto/);
});

test('image preview opens delegated images and closes without navigating', () => {
  const events = new Map<string, (event: any) => void>();
  const image = { src: '', alt: '', removeAttribute(name: string) { if (name === 'src') this.src = ''; } };
  let opened = false;
  let closeButton: () => void;
  let click: (event: any) => void;
  const dialog = {
    querySelector: (selector: string) => selector === 'img' ? image : { addEventListener: (_: string, fn: () => void) => { closeButton = fn; } },
    addEventListener: (name: string, fn: (event: any) => void) => events.set(name, fn),
    showModal() { opened = true; },
    close() { opened = false; events.get('close')!({}); },
  };
  bindImagePreview({ addEventListener: (_: string, fn: (event: any) => void) => { click = fn; } }, dialog);
  click!({ target: { closest: () => null } });
  assert.equal(opened, false, 'the separate attachment remove button does not open a preview');
  const target = { closest: () => ({ querySelector: () => ({ src: 'data:image/png;base64,AA==', alt: '截图' }) }) };
  click!({ target });
  assert.equal(opened, true);
  assert.equal(image.alt, '截图');
  events.get('click')!({ target: image });
  assert.equal(opened, true);
  closeButton!();
  assert.equal(opened, false);
  assert.equal(image.src, '');
  click!({ target });
  events.get('click')!({ target: dialog });
  assert.equal(opened, false);
});
