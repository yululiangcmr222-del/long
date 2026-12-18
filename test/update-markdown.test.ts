import assert from 'node:assert/strict';
import test from 'node:test';
import { syncChildren } from '../apps/web/src/shared/update-markdown.js';

class Node {
  parent: Node | undefined;
  childNodes: Node[] = [];
  attributes: { name: string; value: string }[] = [];
  nodeType: number;
  nodeName: string;
  nodeValue: string;
  constructor(nodeName: string, nodeValue = '') {
    this.nodeName = nodeName;
    this.nodeValue = nodeValue;
    this.nodeType = nodeName === '#text' ? 3 : 1;
  }
  get lastChild() { return this.childNodes.at(-1)!; }
  append(node: Node) { node.parent = this; this.childNodes.push(node); }
  remove() {
    if (this.parent) this.parent.childNodes.splice(this.parent.childNodes.indexOf(this), 1);
  }
  replaceWith(node: Node) {
    const parent = this.parent!;
    parent.childNodes[parent.childNodes.indexOf(this)] = node;
    node.parent = parent;
  }
  hasAttribute(name: string) { return this.attributes.some(attribute => attribute.name === name); }
  getAttribute(name: string) { return this.attributes.find(attribute => attribute.name === name)?.value ?? null; }
  removeAttribute(name: string) { this.attributes = this.attributes.filter(attribute => attribute.name !== name); }
  setAttribute(name: string, value: string) { this.removeAttribute(name); this.attributes.push({ name, value }); }
  cloneNode(): Node {
    const node = new Node(this.nodeName, this.nodeValue);
    node.attributes = this.attributes.map(attribute => ({ ...attribute }));
    for (const child of this.childNodes) node.append(child.cloneNode());
    return node;
  }
}
const text = (value: string) => new Node('#text', value);
function element(name: string, children: Node[] = []) {
  const node = new Node(name);
  for (const child of children) node.append(child);
  return node;
}

test('streaming preserves existing paragraphs and text nodes while appending content', () => {
  const first = element('P', [text('已完成')]);
  const tail = text('正在');
  const second = element('P', [tail]);
  const target = element('DIV', [first, second]);
  syncChildren(target, element('DIV', [
    element('P', [text('已完成')]), element('P', [text('正在输出')]), element('PRE', [text('code')]),
  ]));
  assert.equal(target.childNodes[0], first);
  assert.equal(target.childNodes[1], second);
  assert.equal(second.childNodes[0], tail);
  assert.equal(tail.nodeValue, '正在输出');
  assert.equal(target.childNodes[2]!.nodeName, 'PRE');
});

test('streaming replaces changed block types, removes old nodes and synchronizes attributes', () => {
  const link = element('A', [text('link')]);
  link.setAttribute('href', 'https://old.example');
  link.setAttribute('title', 'old');
  const target = element('DIV', [link, element('P'), element('P')]);
  const updatedLink = element('A', [text('new link')]);
  updatedLink.setAttribute('href', 'https://new.example');
  updatedLink.setAttribute('rel', 'noreferrer');
  syncChildren(target, element('DIV', [updatedLink, element('TABLE')]));
  assert.equal(target.childNodes.length, 2);
  assert.equal(target.childNodes[0], link);
  assert.equal(link.getAttribute('href'), 'https://new.example');
  assert.equal(link.getAttribute('title'), null);
  assert.equal(link.getAttribute('rel'), 'noreferrer');
  assert.equal(target.childNodes[1]!.nodeName, 'TABLE');
  syncChildren(target, element('DIV'));
  assert.equal(target.childNodes.length, 0);
});
