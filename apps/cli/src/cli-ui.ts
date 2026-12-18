import React, { createElement as h, useState } from 'react';
import { Box, Text, Static, render, useInput } from 'ink';
import { cliText as t } from './cli-locale.ts';
import TextInput from 'ink-text-input';
import { marked, type Token } from 'marked';

const clean = (s: string) => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
const cancelled = Symbol('cancel');
type Choice = { value: string; label?: string; hint?: string };
type Entry = { id: number; text: string; kind: 'user' | 'answer' | 'info' };
let entries: Entry[] = [];
let current = '';
let status = '';
let draft = '';
let choices: Choice[] = [];
let selection = 0;
let pending: ((value: string | typeof cancelled) => void) | undefined;
let refresh = () => {};
let instance: ReturnType<typeof render> | undefined;
let history: string[] = [];
let historyIndex = 0;
let expanded = false;
let tools: { summary: string; detail: string }[] = [];
let stop: (() => void) | undefined;

function inline(text: string): React.ReactNode[] {
  return marked.Lexer.lexInline(text).map((t, i) => {
    if (t.type === 'strong' || t.type === 'em' || t.type === 'del') return h(Text, { key: i, bold: t.type === 'strong', italic: t.type === 'em', strikethrough: t.type === 'del' }, ...inline(t.text));
    if (t.type === 'codespan') return h(Text, { key: i, color: 'yellow' }, t.text);
    if (t.type === 'link') return h(Text, { key: i, color: 'cyan', underline: true }, t.text, ` (${t.href})`);
    return 'text' in t ? t.text : t.raw;
  });
}
export function markdownLines(text: string): React.ReactNode[] {
  return marked.lexer(clean(text)).flatMap((t: Token, i) => {
    if (t.type === 'space') return [];
    if (t.type === 'heading') return [h(Text, { key: i, bold: true, color: 'cyan' }, ...inline(t.text))];
    if (t.type === 'code') return [h(Text, { key: i, color: 'yellow' }, `${t.lang || 'code'}\n${t.text}`)];
    if (t.type === 'list') return t.items.map((item: { text: string }, n: number) => h(Text, { key: `${i}-${n}` }, `${t.ordered ? n + Number(t.start) + '.' : '•'} `, ...inline(item.text)));
    return [h(Text, { key: i }, ...inline('text' in t ? t.text : t.raw))];
  });
}
function add(text: string, kind: Entry['kind'] = 'info') {
  entries = [...entries, { id: entries.length, text: clean(text), kind }];
  refresh();
}
function submit(value: string | typeof cancelled) {
  const resolve = pending;
  pending = undefined;
  choices = [];
  draft = '';
  resolve?.(value);
  refresh();
}
export function App() {
  const [, update] = useState(0);
  refresh = () => update(n => n + 1);
  useInput((input, key) => {
    if (key.ctrl && input === 'c' || key.escape) { if (pending) submit(cancelled); else stop?.(); return; }
    if (key.ctrl && input === 'o') { expanded = !expanded; refresh(); return; }
    if (choices.length) {
      if (key.upArrow) selection = (selection + choices.length - 1) % choices.length;
      if (key.downArrow) selection = (selection + 1) % choices.length;
      if (key.return) submit(choices[selection]!.value);
      refresh(); return;
    }
    if (pending && (key.upArrow || key.downArrow)) {
      historyIndex = Math.max(0, Math.min(history.length, historyIndex + (key.upArrow ? -1 : 1)));
      draft = history[historyIndex] ?? ''; refresh();
    }
  });
  return h(Box, { flexDirection: 'column' },
    h(Static<Entry>, { items: entries, children: (e: Entry) => h(Box, { key: e.id, flexDirection: 'column', marginBottom: 1 },
      e.kind === 'answer' ? h(Box, { flexDirection: 'column' }, ...markdownLines(e.text)) : h(Text, { color: e.kind === 'user' ? 'cyan' : undefined, dimColor: e.kind === 'info' }, `${e.kind === 'user' ? '❯ ' : ''}${e.text}`)) }),
    current ? h(Box, { flexDirection: 'column', marginBottom: 1 }, ...markdownLines(current.split('\n').slice(-10).join('\n'))) : null,
    tools.length ? h(Text, { dimColor: true, wrap: 'truncate-end' }, (expanded ? tools.slice(-8).map(t => t.detail) : tools.slice(-2).map(t => t.summary)).join('\n')) : null,
    status ? h(Text, { color: 'magenta' }, status) : null,
    h(Box, { borderStyle: 'single', borderColor: 'gray', borderLeft: false, borderRight: false, flexDirection: 'column', paddingX: 1 },
      choices.length ? choices.map((c, i) => h(Text, { key: c.value, color: i === selection ? 'cyan' : undefined }, `${i === selection ? '❯' : ' '} ${clean(c.label ?? c.value)}`)) :
        h(Box, null, h(Text, { color: 'magenta' }, '❯ '), h(TextInput, { value: draft, focus: Boolean(pending), placeholder: t(pending ? 'input' : 'running'), onChange: (v: string) => { draft = v; refresh(); }, onSubmit: (v: string) => { if (!pending || !v.trim()) return; history.push(v); historyIndex = history.length; submit(v); } }))),
    h(Text, { dimColor: true }, t('keys')));
}
function start() { instance ??= render(h(App), { exitOnCtrlC: false, patchConsole: true }); }
export function text(_options: unknown): Promise<string | typeof cancelled> {
  start(); status = ''; historyIndex = history.length;
  return new Promise(resolve => { pending = resolve; refresh(); });
}
export function select<T extends string>(options: { options: Choice[]; message: string; [key: string]: unknown }): Promise<T | typeof cancelled> {
  start(); choices = options.options; selection = 0; status = options.message;
  return new Promise(resolve => { pending = resolve as typeof pending; refresh(); });
}
export const isCancel = (value: unknown): value is typeof cancelled => value === cancelled;
export const note = (message: string, title: string, _options?: unknown) => { start(); add(`${title}\n${message}`); };
export const log = { step: (message: string, _options?: unknown) => { status = message; refresh(); }, info: (message: string, _options?: unknown) => add(message) };
export function begin(message: string, cancel: () => void) { start(); add(message, 'user'); current = ''; tools = []; stop = cancel; }
export function delta(text: string) { current += clean(text); refresh(); }
export function tool(text: string) {
  const detail = clean(text);
  // shortcut: bounded tool previews, add a scrollable inspector for full output.
  const summary = detail.startsWith('└ ') ? detail.split(' · ')[0]! : detail.split('\n')[0]!;
  tools.push({ summary: summary.slice(0, 160), detail: detail.slice(0, 1500) });
  refresh();
}
export function finish() { if (current) add(current, 'answer'); current = ''; stop = undefined; status = ''; refresh(); }
export function outro(_message?: string, _options?: unknown) { instance?.unmount(); instance = undefined; }
