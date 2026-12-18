import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { escapeHtml, renderMarkdown } from '../apps/web/src/shared/markdown.js';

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

  test('renders headings and lists containing Unicode line separators without stalling', () => {
    assert.equal(renderMarkdown('# 第一段\u2028第二段'), '<h1>第一段\u2028第二段</h1>');
    assert.equal(renderMarkdown('- 第一段\u2029第二段'), '<ul><li>第一段\u2029第二段</li></ul>');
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

  test('renders inline code inside table links without leaking placeholders', () => {
    const html = renderMarkdown([
      '| 项目 |',
      '|---|',
      '| [Anthropic · `call-summary`](https://example.com/anthropic) |',
      '| [飞书 · `lark-workflow-meeting-summary`](https://example.com/lark) |',
      '| [示例 · `<tag>` 和 `**code**`](https://example.com/demo) |',
    ].join('\n'));

    assert.ok(html.includes('<a href="https://example.com/anthropic" target="_blank" rel="noopener noreferrer">Anthropic · <code>call-summary</code></a>'));
    assert.ok(html.includes('>飞书 · <code>lark-workflow-meeting-summary</code></a>'));
    assert.ok(html.includes('>示例 · <code>&lt;tag&gt;</code> 和 <code>**code**</code></a>'));
    assert.doesNotMatch(html, /\u0002/);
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

describe('markdown: streaming', () => {
  const preview = (text: string) => renderMarkdown(text, { streaming: true });

  test('previews bold text across split opening and closing markers', () => {
    for (const suffix of ['*', '**']) {
      assert.equal(preview(`结论：${suffix}`), '<p>结论：</p>');
    }
    for (const suffix of ['', '*', '**']) {
      assert.equal(preview(`结论：**推荐${suffix}`), '<p>结论：<strong>推荐</strong></p>');
    }
    assert.equal(preview('**完成**，再看 **下一项'), '<p><strong>完成</strong>，再看 <strong>下一项</strong></p>');
  });

  test('previews the active line inside lists, headings, quotes and table cells', () => {
    assert.equal(preview('- **要点'), '<ul><li><strong>要点</strong></li></ul>');
    assert.equal(preview('## **标题'), '<h2><strong>标题</strong></h2>');
    assert.equal(preview('> **引用'), '<blockquote><strong>引用</strong></blockquote>');
    assert.match(preview('| 项目 | 结果 |\n|---|---|\n| `x` | **推荐'), /<td><strong>推荐<\/strong><\/td>/);
  });

  test('keeps raw source for final rendering and does not touch code or earlier lines', () => {
    assert.equal(renderMarkdown('结论：**未完'), '<p>结论：**未完</p>');
    assert.equal(preview('上一行 **原文\n接着 **生成'), '<p>上一行 **原文<br>接着 <strong>生成</strong></p>');
    assert.equal(preview('`**literal**`'), '<p><code>**literal**</code></p>');
    assert.equal(preview('代码：`**未完'), '<p>代码：<code>**未完</code></p>');
    assert.equal(renderMarkdown('代码：`**未完'), '<p>代码：`**未完</p>');
    assert.equal(preview('```\n**literal*'), '<pre><code>**literal*</code></pre>');
    assert.equal(preview('**<tag>'), '<p><strong>&lt;tag&gt;</strong></p>');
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
