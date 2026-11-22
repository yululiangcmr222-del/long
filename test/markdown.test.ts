import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { escapeHtml, renderMarkdown } from '../examples/web/markdown.js';

describe('markdown: blocks', () => {
  test('renders headings, paragraphs and horizontal rules', () => {
    const html = renderMarkdown('# Title\n\n## Sub\n\nsome text\n\n---\n\nafter');
    assert.match(html, /<h1>Title<\/h1>/);
    assert.match(html, /<h2>Sub<\/h2>/);
    assert.match(html, /<p>some text<\/p>/);
    assert.match(html, /<hr>/);
    assert.match(html, /<p>after<\/p>/);
  });

  test('renders fenced code with a language label', () => {
    const html = renderMarkdown('```ts\nconst a = 1 < 2;\n```');
    assert.match(html, /<pre data-lang="ts"><code>const a = 1 &lt; 2;<\/code><\/pre>/);
  });

  test('renders blockquotes', () => {
    const html = renderMarkdown('> 引用一行\n> 第二行');
    assert.match(html, /<blockquote>引用一行<br>第二行<\/blockquote>/);
  });
});

describe('markdown: tables', () => {
  test('renders a table with alignment', () => {
    const html = renderMarkdown(
      ['| 名称 | 数量 | 备注 |', '|:---|---:|:---:|', '| `a` | 3 | ok |', '| b | 4 | |'].join('\n'),
    );
    assert.match(html, /<div class="table-wrap"><table>/);
    assert.match(html, /<th style="text-align:left">名称<\/th>/);
    assert.match(html, /<th style="text-align:right">数量<\/th>/);
    assert.match(html, /<th style="text-align:center">备注<\/th>/);
    assert.match(html, /<td style="text-align:left"><code>a<\/code><\/td>/);
    assert.match(html, /<td style="text-align:right">3<\/td>/);
  });

  test('keeps escaped pipes inside cells', () => {
    const html = renderMarkdown(['| expr |', '|---|', '| a \\| b |'].join('\n'));
    assert.match(html, /<td>a \| b<\/td>/);
  });
});

describe('markdown: lists', () => {
  test('renders nested unordered lists', () => {
    const html = renderMarkdown('- a\n  - b\n- c');
    assert.equal(html, '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
  });

  test('renders ordered lists', () => {
    const html = renderMarkdown('1. one\n2. two');
    assert.equal(html, '<ol><li>one</li><li>two</li></ol>');
  });

  test('renders task lists', () => {
    const html = renderMarkdown('- [ ] todo\n- [x] done');
    assert.match(html, /<span class="task"><span class="task-box"><\/span>todo<\/span>/);
    assert.match(html, /<span class="task done"><span class="task-box">✓<\/span>done<\/span>/);
  });
});

describe('markdown: inline', () => {
  test('renders bold, italic, strikethrough, inline code and links', () => {
    const html = renderMarkdown('**b** *i* ~~s~~ `c` [link](https://example.com)');
    assert.match(html, /<strong>b<\/strong>/);
    assert.match(html, /<em>i<\/em>/);
    assert.match(html, /<del>s<\/del>/);
    assert.match(html, /<code>c<\/code>/);
    assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">link<\/a>/);
  });

  test('does not interpret markdown inside inline code', () => {
    const html = renderMarkdown('`**not bold**`');
    assert.match(html, /<code>\*\*not bold\*\*<\/code>/);
    assert.doesNotMatch(html, /<strong>/);
  });

  test('escapes raw HTML', () => {
    const html = renderMarkdown('<script>alert(1)</script>');
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /<script>/);
  });

  test('does not turn javascript: urls into links', () => {
    const html = renderMarkdown('[x](javascript:alert(1))');
    assert.doesNotMatch(html, /<a /);
  });

  test('escapeHtml handles all five characters', () => {
    assert.equal(escapeHtml(`<&>"'`), '&lt;&amp;&gt;&quot;&#39;');
  });
});
