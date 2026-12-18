import { t } from '@long/shared/i18n';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function setup() {
  const timers = new Map<number, () => void>();
  const mutations: (() => void)[] = [];
  let id = 0;
  const document: { activeElement: Element | null; createElement: () => Element } = { activeElement: null, createElement: () => new Element() };
  class Element {
    children: Element[] = [];
    parentElement: Element | null = null;
    style = {};
    attrs: Record<string, string> = {};
    events: Record<string, ((event: any) => void)[]> = {};
    id = '';
    textContent = '';
    className = '';
    hidden = false;
    scrollTop = 0;
    scrollHeight = 2000;
    clientHeight = 400;
    clientWidth = 800;
    offsetWidth = 816;
    offsetTop = 52;
    y = 0;
    targets: Element[] = [];
    append(...nodes: Element[]) { for (const node of nodes) { node.remove(); node.parentElement = this; this.children.push(node); } }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(n => n !== this); this.parentElement = null; }
    insertBefore(node: Element, next: Element | null) { node.remove(); node.parentElement = this; this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, node); }
    replaceChildren(...nodes: Element[]) { for (const node of [...this.children]) node.remove(); this.append(...nodes); }
    setAttribute(key: string, value: string) { this.attrs[key] = value; }
    removeAttribute(key: string) { delete this.attrs[key]; }
    addEventListener(name: string, callback: (event: any) => void) { (this.events[name] ||= []).push(callback); }
    fire(name: string, props = {}) { for (const callback of this.events[name] || []) callback({ preventDefault() {}, ...props }); }
    getBoundingClientRect() { return { top: this.y, bottom: this.y + 400, height: 400 }; }
    querySelectorAll() { return this.targets; }
    querySelector(selector: string) { return this.children.find(n => n.matches(selector)); }
    matches(selector: string) { return selector.startsWith('.') && this.className.split(' ').includes(selector.slice(1)); }
    contains(node: Element | null): boolean { return node === this || this.children.some(n => n.contains(node)); }
    scrollTo({ top }: { top: number }) { this.scrollTop = top; }
    setPointerCapture() {}
    releasePointerCapture() {}
    focus() { document.activeElement = this; this.fire('focus'); }
  }
  const main = new Element();
  const container = new Element();
  main.append(container);
  const question = new Element(); question.className = 'bubble'; question.textContent = 'Question';
  container.targets = [question];
  const context = vm.createContext({
    t, onLocaleChange: () => {}, document, matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} },
    MutationObserver: class { constructor(callback: () => void) { mutations.push(callback); } observe() {} },
    setTimeout: (callback: () => void) => { timers.set(++id, callback); return id; },
    clearTimeout: (key: number) => timers.delete(key), requestAnimationFrame: (callback: () => void) => { callback(); return 1; },
  });
  const source = readFileSync(new URL('../apps/web/src/shared/conversation-outline.js', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '').replaceAll('export function', 'function');
  vm.runInContext(source, context);
  let paused = 0;
  context.createConversationOutline(container, { pause() { paused++; } });
  const rail = main.children.find(n => n.className.includes('outline-toggle'));
  const panel = main.children.find(n => n.id === 'conversation-outline');
  assert.ok(rail && panel);
  const list = panel.children[1]!;
  const flush = () => { const pending = [...timers.values()]; timers.clear(); for (const callback of pending) callback(); };
  const pointer = (type: string, y = 100) => ({ pointerType: type, pointerId: 1, isPrimary: true, button: 0, clientY: y });
  return { rail, panel, list, container, question, document, flush, pointer, mutations, paused: () => paused };
}

test('closed outline skips target geometry until it opens at the current location', () => {
  const s = setup();
  let reads = 0;
  s.question.getBoundingClientRect = () => { reads++; return { top: 0, bottom: 400, height: 400 }; };
  s.container.fire('scroll');
  assert.equal(reads, 0);
  s.rail.fire('pointerenter', s.pointer('mouse'));
  assert.ok(reads > 0);
  assert.equal(s.list.children[0]!.attrs['aria-current'], 'location');
});

test('touch tap opens without seeking; touch drag seeks and pauses following', () => {
  const s = setup();
  s.rail.fire('pointerdown', s.pointer('touch'));
  s.rail.fire('pointerup', s.pointer('touch'));
  s.flush();
  assert.equal(s.panel.hidden, false);
  assert.equal(s.paused(), 0);
  s.rail.fire('pointerdown', s.pointer('touch'));
  s.rail.fire('pointermove', s.pointer('touch', 300));
  s.rail.fire('pointerup', s.pointer('touch', 300));
  assert.ok(s.container.scrollTop > 0);
  assert.ok(s.paused() > 0);
});

test('mouse departure closes even if a clicked entry retains focus', () => {
  const s = setup();
  s.rail.fire('pointerenter', s.pointer('mouse'));
  s.panel.fire('pointerdown', s.pointer('mouse'));
  s.document.activeElement = s.list.children[0]!;
  s.rail.fire('pointerleave', s.pointer('mouse'));
  s.panel.fire('pointerleave', s.pointer('mouse'));
  s.flush();
  assert.equal(s.panel.hidden, true);
});

test('closed rail defers repeated scans of the same streaming markdown until opened',()=>{
  const s=setup();
  s.question.textContent='New answer';
  const notify=s.mutations[0] as (records:unknown[])=>void;
  notify([{target:{closest:(selector:string)=>selector.includes('markdown')?{}:null}}]);s.flush();
  assert.notEqual(s.list.children[0]?.querySelector('.outline-label')?.textContent,'New answer');
  s.rail.fire('pointerenter',s.pointer('mouse'));
  assert.equal(s.list.children[0]?.querySelector('.outline-label')?.textContent,'New answer');
});

test('streaming label updates retain the button and keyboard focus', () => {
  const s = setup();
  const button = s.list.children[0]!;
  s.document.activeElement = button;
  s.question.textContent = 'Question updated';
  s.mutations[0]!(); s.flush();
  assert.equal(s.list.children[0], button);
  assert.equal(s.document.activeElement, button);
  assert.equal(button.querySelector('.outline-label')?.textContent, 'Question updated');
});
