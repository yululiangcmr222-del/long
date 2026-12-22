import test from 'node:test';
import assert from 'node:assert/strict';
import type { ThreadMessage } from '@assistant-ui/react';
import { setLocale } from '@long/shared/i18n';
import { pageToMessages } from '../apps/web/src/aui/adapter.ts';
import { projectConversation } from '../apps/web/src/aui/conversationMap.ts';

type FakePart = { type: 'text'; text: string } | { type: 'reasoning'; text?: string } | { type: 'tool-call'; toolName: string };
type FakeMessage = {
  id: string;
  role: string;
  content: FakePart[];
  attachments?: Array<{ type: string }>;
  metadata?: { custom?: { kind?: string } };
};

const message = (
  id: string,
  role: FakeMessage['role'],
  parts: string | FakePart[],
  options: Omit<FakeMessage, 'id' | 'role' | 'content'> = {},
) => ({
  id,
  role,
  content: typeof parts === 'string' ? [{ type: 'text', text: parts }] : parts,
  ...options,
}) as unknown as ThreadMessage & FakeMessage;

test('conversation map groups turns, answers previews, and skips steering notes', () => {
  setLocale('en');
  try {
    const messages = [
      message('u1', 'user', '## First question\nMore detail'),
      message('a1', 'assistant', 'First answer\nSecond line'),
      message('s1', 'user', 'steer this', { metadata: { custom: { kind: 'steering' } } }),
      message('a2', 'assistant', 'A steering answer'),
      message('u2', 'user', 'Second question'),
    ];
    const projection = projectConversation(messages, undefined, 'en');

    assert.deepEqual(projection.entries, [
      { id: 'u1', title: 'First question', preview: 'First answer Second line' },
      { id: 'u2', title: 'Second question' },
    ]);
    assert.equal(projection.turnKey, 'u1 u2');
    assert.equal(projection.turnOf.get('a1'), 'u1');
    assert.equal(projection.turnOf.get('s1'), undefined, 'steering notes must not create a turn');
    assert.equal(projection.turnOf.get('a2'), 'u1');
  } finally {
    setLocale('zh-CN');
  }
});

test('conversation map fallback labels follow locale switches', () => {
  setLocale('en');
  try {
    const messages = [
      message('reasoning', 'assistant', [{ type: 'reasoning' }]),
      message('image', 'user', [], { attachments: [{ type: 'image' }] }),
      message('tools', 'user', [
        { type: 'tool-call', toolName: 'read' },
        { type: 'tool-call', toolName: 'edit' },
      ]),
    ];
    const english = projectConversation(messages, undefined, 'en');
    assert.deepEqual(english.entries.map((entry) => entry.title), [
      'Reasoning',
      'Image',
      '2 tool calls',
    ]);

    setLocale('zh-CN');
    const chinese = projectConversation(messages, english, 'zh-CN');
    assert.deepEqual(chinese.entries.map((entry) => entry.title), [
      '思考过程',
      '图片',
      '2 次工具调用',
    ]);
  } finally {
    setLocale('zh-CN');
  }
});

test('conversation map labels image-only and file-only turns from real history conversion', () => {
  setLocale('en');
  try {
    const messages = pageToMessages({
      session: { id: 's1', title: 'T', workspaceId: 'w' },
      messages: [
        { role: 'user', content: '', displayContent: '', images: ['data:image/png;base64,AA=='] },
        { role: 'user', content: 'Attachment for read_attachment: report.pdf', displayContent: '', attachmentNames: ['report.pdf'] },
      ],
      runs: [],
      historyRevision: 'rev1',
      page: 0,
      pages: 1,
      offset: 0,
    } as never);
    const projection = projectConversation(messages as unknown as ThreadMessage[], undefined, 'en');
    assert.deepEqual(projection.entries.map(entry => entry.title), ['Image', 'File']);
  } finally {
    setLocale('zh-CN');
  }
});

test('conversation map redacts links, tokens, secrets and long identifiers', () => {
  setLocale('en');
  try {
    const messages = [
      message('u1', 'user', 'https://example.com Bearer private password=secret abcdefghijklmnopqrstuvwxyz012345'),
      message('a1', 'assistant', 'Answer with https://example.com/private'),
    ];
    const [entry] = projectConversation(messages, undefined, 'en').entries;
    assert.ok(entry);
    assert.equal(entry.title, '[link] [access token] password=[redacted] [long identifier redacted]');
    assert.equal(entry.preview, 'Answer with [link]');
    assert.ok(!/example\.com|private|secret|abcdefghijklmnopqrstuvwxyz012345/.test(`${entry.title} ${entry.preview}`));
  } finally {
    setLocale('zh-CN');
  }
});

test('conversation map keeps reusable entries while a live answer grows', () => {
  setLocale('en');
  try {
    const u1 = message('u1', 'user', 'First question');
    const a1 = message('a1', 'assistant', 'First answer');
    const u2 = message('u2', 'user', 'Second question');
    const a2 = message('a2', 'assistant', 'Second answer');
    const first = projectConversation([u1, a1, u2, a2], undefined, 'en');

    const updated = projectConversation([
      u1,
      a1,
      u2,
      message('a2', 'assistant', 'Second answer, still streaming'),
    ], first, 'en');

    assert.equal(updated.entries[0], first.entries[0]);
    assert.equal(updated.entries[1]!.preview, 'Second answer, still streaming');

    const appended = projectConversation([
      u1,
      a1,
      u2,
      updated.messages[3]!,
      message('u3', 'user', 'Third question'),
    ], updated, 'en');
    assert.equal(appended.entries[1], updated.entries[1]);
    assert.equal(appended.entries[2]!.title, 'Third question');
  } finally {
    setLocale('zh-CN');
  }
});

test('conversation map shows plain prose in outline previews', () => {
  const messages = [
    message('u1', 'user', 'See **bold** and `code`'),
    message('a1', 'assistant', 'An **important** [link](https://example.com) with `cryptography` and *emphasis*.'),
  ];
  const [entry] = projectConversation(messages, undefined, 'en').entries;
  assert.equal(entry?.title, 'See bold and code');
  assert.equal(entry?.preview, 'An important link with cryptography and emphasis.');
});
