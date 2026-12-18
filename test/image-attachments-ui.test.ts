import { bindTranslatedText } from '../examples/web/tool-locale.js';
import { t } from '../examples/web/i18n.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../examples/web/app.js', import.meta.url), 'utf8');
function setup() {
  const elements = new Map<string, any>();
  function element() {
    return { dataset: {}, children: [] as any[], disabled: false, append(...items: any[]) { this.children.push(...items); },
      replaceChildren() { this.children = []; }, setAttribute() {} };
  }
  const readers: any[] = [];
  const context = vm.createContext({ t, bindTranslatedText,
    document: { createElement: element, getElementById(id: string) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    } },
    state: { busy: false, workspaces: [] }, dom: { input: { value: '' }, send: { disabled: true } },
    showStatus() {},
    FileReader: class { result = 'data:image/png;base64,AAAA'; onload?: () => void;
      readAsDataURL() { readers.push(this); }
    },
  });
  vm.runInContext('let pendingImages = []; let pendingFiles = []; let readingImages = false; let attachmentGeneration = 0;\n' +
    source.slice(source.indexOf('function clearAttachments()'), source.indexOf('async function send(text)')), context);
  return { context, readers, elements, run: (code: string) => vm.runInContext(code, context) };
}

test('attachments render separate remove controls and permit image-only send', () => {
  const { run, elements } = setup();
  run("pendingImages = ['data:image/png;base64,AAAA']; renderImagePreviews()");
  assert.equal(run('dom.send.disabled'), false);
  const tile = elements.get('image-previews').children[0];
  assert.equal(tile.className, 'attachment-tile');
  assert.equal(tile.children[1].className, 'attachment-remove');
  tile.children[1].onclick();
  assert.equal(run('pendingImages.length'), 0);
  assert.equal(run('dom.send.disabled'), true);
});

test('missing working directory shows history notice and blocks uploads only for its session', async () => {
  const { run, elements, readers } = setup();
  run("state.sessionId = 'old'; state.unavailableSessionId = 'old'; state.workspaceId = 'w'; dom.input.value = 'draft'; renderImagePreviews()");
  assert.equal(run('dom.input.readOnly'), true);
  assert.equal(elements.get('workspace-history-notice').hidden, false);
  assert.equal(run('dom.send.disabled'), true);
  await run("addImages([{size:10,type:'image/png'}])");
  assert.equal(readers.length, 0);
  run("state.sessionId = 'next'; renderImagePreviews()");
  assert.equal(run('dom.input.readOnly'), false);
  assert.equal(elements.get('workspace-history-notice').hidden, true);
});

test('switching context discards in-flight image reads', async () => {
  const { run, readers } = setup();
  const pending = run("addImages([{type:'image/png', size: 10}])");
  assert.equal(run('readingImages'), true);
  run('clearAttachments()');
  readers[0].onload();
  await pending;
  assert.equal(run('pendingImages.length'), 0);
  assert.equal(run('readingImages'), false);
});

test('invalid files are rejected and busy state locks attachment controls', async () => {
  const { run, readers, elements } = setup();
  await run("addImages([{type:'image/svg+xml', size: 10}])");
  await run("addImages([{type:'image/png', size: 6 * 1024 * 1024}])");
  assert.equal(readers.length, 0);
  run("pendingImages = ['data:image/png;base64,AAAA']; state.busy = true; renderImagePreviews()");
  assert.equal(elements.get('attach-image').disabled, true);
  const remove = elements.get('image-previews').children[0].children[1];
  assert.equal(remove.disabled, true);
  remove.onclick();
  assert.equal(run('pendingImages.length'), 1);
});
