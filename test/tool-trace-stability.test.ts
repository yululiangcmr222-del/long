import { bindTranslatedText } from '../examples/web/tool-locale.js';
import { t } from '../examples/web/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');

test('tool parameter updates preserve folded traces and unchanged text nodes', () => {
  const block = source.slice(source.indexOf("    case 'tool-call-delta': {", source.indexOf('function handleEvent(')), source.indexOf("    case 'tool-call': {", source.indexOf('function handleEvent(')));
  const apply = new Function('t', 'bindTranslatedText', 'view', 'event', 'document', `switch(event.type) { ${block} }`).bind(null, t, bindTranslatedText);
  let writes = 0;
  const document = { createElement: () => ({ className: '', text: '', get textContent() { return this.text; }, set textContent(value: string) { writes++; this.text = value; } }) };
  const view = { preparingTools: new Map(), tools: { append() {} }, trace: { hidden: true, open: false }, toolCards: new Map(), traceSummary: { textContent: '', dataset: {} } };
  apply(view, { type: 'tool-call-delta', index: 0, name: 'edit' }, document);
  assert.equal(view.trace.open, true);
  view.trace.open = false;
  apply(view, { type: 'tool-call-delta', index: 0, argumentsDelta: '{}' }, document);
  assert.equal(writes, 1);
  apply(view, { type: 'tool-call-delta', index: 1, name: 'read' }, document);
  assert.equal(view.trace.open, false);
  const css = readFileSync(new URL('../examples/web/styles.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /animation:\s*rise\b/);
});

test('complete tool calls without deltas open once and preserve folded or historical traces', () => {
  const start = source.indexOf('function addToolCard(');
  const end = source.indexOf('\nfunction updateToolCard(', start);
  const document = { createElement: () => ({ dataset: {}, append() {} }) };
  const add = new Function('t', 'document', 'describeToolWait', 'describeToolTarget', 'paintToolTrace', `${source.slice(start, end)}; return addToolCard;`)(t, document, () => '等待', () => '', () => {});
  let appended = 0;
  const view = { toolCards: new Map(), tools: { append() { appended++; } }, trace: { hidden: true, open: false }, finalized: false };
  const first = { id: 'first', name: 'read', arguments: { path: 'README.md' } };
  const entry = add(view, first);
  assert.equal(view.trace.open, true);
  assert.equal(view.trace.hidden, false);
  view.trace.open = false;
  add(view, { ...first, id: 'second' });
  assert.equal(view.trace.open, false);
  assert.equal(add(view, first), entry);
  assert.equal(appended, 2, 'replayed calls must not add duplicate cards');
  view.finalized = true;
  view.trace.hidden = true;
  add(view, { ...first, id: 'historical' });
  assert.equal(view.trace.hidden, false);
  assert.equal(view.trace.open, false, 'history must not auto-expand');
});

test('preparing another tool preserves the existing trace summary', () => {
  const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const update = source.match(/if \(view\.toolCards\.size === 0\) bindTranslatedText\(view\.traceSummary, 'tools.preparing'\);/)?.[0];
  assert.ok(update);
  const apply = new Function('bindTranslatedText', 'view', update).bind(null, bindTranslatedText);
  const view = { toolCards: new Map(), traceSummary: { textContent: '', dataset: {} } };
  apply(view);
  assert.equal(view.traceSummary.textContent, '准备工具调用');
  view.toolCards.set('first', {});
  view.traceSummary.textContent = '1 次工具调用';
  apply(view);
  assert.equal(view.traceSummary.textContent, '1 次工具调用');
});
