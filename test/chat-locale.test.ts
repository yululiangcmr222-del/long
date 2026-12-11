import test from 'node:test';
import assert from 'node:assert/strict';
import { applyChatLocale } from '../examples/web/chat-locale.js';
import { createLocale } from '../examples/web/i18n.js';

test('switch updates composer chrome without replacing draft or conversation', () => {
  const input = { value: '草稿', placeholder: '' };
  const send = { textContent: '', setAttribute() {} };
  const messages = { textContent: '原文' };
  const nodes = { '#input': input, '#send': send, '#messages': messages };
  const doc = { documentElement: { lang: '' }, querySelector: (s: string) => nodes[s as keyof typeof nodes] };
  const api = createLocale(); api.setLocale('en');
  applyChatLocale(doc, api, true);
  assert.equal(doc.documentElement.lang, 'en'); assert.equal(input.placeholder, 'Type a message…');
  assert.equal(send.textContent, 'Add ↑'); assert.equal(input.value, '草稿'); assert.equal(messages.textContent, '原文');
});
