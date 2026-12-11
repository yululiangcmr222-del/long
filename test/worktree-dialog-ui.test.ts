import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { t } from '../examples/web/i18n.js';
import { bindTranslatedText, bindRenderedText, bindRenderedAttribute } from '../examples/web/tool-locale.js';
import { runInNewContext as evaluate } from 'node:vm';
const runInNewContext = (code: string, context: object) => evaluate(code, Object.assign(context, { t, bindTranslatedText, bindRenderedText, bindRenderedAttribute, errorMessage: (error: unknown) => (error && typeof (error as Error).message === 'string' ? (error as Error).message : String(error)), setStatusKey() {} }));
import { test } from 'node:test';

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
const start = source.indexOf('async function manageWorktrees(');
const body = source.slice(start, source.indexOf('\nfunction renderSessionList()', start));
function setup() {
  const elements = new Map<string, any>();
  const node = (): any => ({
    value: '', textContent: '', elements: [], children: [], open: false, dataset: {}, attributes: new Map<string, string>(), getAttribute(key: string) { return this.attributes.get(key); }, setAttribute(key: string, value: string) { this.attributes.set(key, value); },
    reset() {}, replaceChildren(...children: any[]) { this.children = children; },
    append(...children: any[]) { this.children.push(...children); }, focus() {},
    showModal() { this.open = true; }, close() { this.open = false; }, querySelectorAll() { return []; },
  });
  const requests: { url: string; body?: string; resolve: (value: any) => void; reject: (error: Error) => void }[] = [];
  const context = {
    state: { sessionId: null, creatingSession: false, workspaces: [], workspaceId: null }, readingImages: false,
    document: { getElementById(id: string) { if (!elements.has(id)) elements.set(id, node()); return elements.get(id); }, createElement: node },
    renderSessionList() {}, renderImagePreviews() {}, confirm: () => true, showStatus() {}, FormData: class { get() { return 'new-branch'; } },
    api(url: string, options?: {body:string}) { return new Promise((resolve, reject) => requests.push({ url, body:options?.body, resolve, reject })); },
  };
  runInNewContext(body, context);
  return { elements, requests, open: (id: string) => runInNewContext(`manageWorktrees({id: '${id}'})`, context) as Promise<void> };
}
const trees = (name: string) => ({ trees: [{ path: `/${name}`, branch: name, main: true }], token: name });

test('late worktree response cannot replace the reopened project or its create action', async () => {
  const { elements, requests, open } = setup();
  const a = open('A'); elements.get('worktree-dialog').close();
  const b = open('B'); assert.ok(requests[1]); requests[1].resolve(trees('B')); await b;
  assert.ok(requests[0]); requests[0].resolve(trees('A')); await a;
  assert.equal(elements.get('worktree-options').children[0].children[0].children[0].textContent, 'B');
  elements.get('worktree-form').onsubmit({ preventDefault() {} });
  assert.ok(requests[2]);
  assert.equal(requests[2].url, '/api/worktrees?workspaceId=B');
  requests[2].reject(new Error('stopped test request'));
});

for (const removesOwner of [true, false]) test(`remove refreshes only the original worktree (self=${removesOwner})`, async () => {
  const { elements, requests, open } = setup();
  const owner = removesOwner ? 'B' : 'A';
  const opening = open(owner);
  requests[0]!.resolve({ trees: [...trees('A').trees, { path: '/B', branch: 'B', checkoutId:'identity-B' }], token: owner }); await opening;
  elements.get('worktree-options').children[1].children[1].onclick();
  assert.deepEqual(JSON.parse(requests[1]!.body!),{action:'remove',path:'/B',checkoutId:'identity-B'});
  requests[1]!.resolve({ ok: true }); await new Promise(resolve => setImmediate(resolve));
  requests[2]!.resolve({ workspaces: [{ id: 'A', path: '/A' }, { id: 'B', path: '/B', unavailable: true }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.get('worktree-dialog').open, !removesOwner);
  if (removesOwner) assert.equal(requests.length, 3);
  else { assert.equal(requests[3]!.url, '/api/worktrees?workspaceId=A'); requests[3]!.resolve(trees('A')); }
});

test('closed worktree dialog ignores late failures and discards its submit handler', async () => {
  const { elements, requests, open } = setup();
  const a = open('A'); assert.ok(requests[0]); requests[0].resolve(trees('A')); await a;
  const staleSubmit = elements.get('worktree-form').onsubmit;
  elements.get('worktree-dialog').close();
  staleSubmit({ preventDefault() {} });
  assert.equal(requests.length, 1, 'closed dialog must not issue a mutation');
  const b = open('B');
  assert.equal(elements.get('worktree-form').onsubmit, null, 'clear old handlers while loading');
  elements.get('worktree-dialog').close();
  const before = elements.get('worktree-feedback').textContent;
  assert.ok(requests[1]);
  requests[1].reject(new Error('late error')); await b;
  assert.equal(elements.get('worktree-feedback').textContent, before);
});
