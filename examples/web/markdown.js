/**
 * Markdown renderer for the chat page.
 *
 * Deliberately small and dependency-free. Security rule: the source is escaped
 * FIRST, then markup is applied, so model output can never inject raw HTML.
 * Supported: headings, fenced code, tables, lists (nested, ordered, task),
 * blockquotes, horizontal rules, inline code, bold, italic, strikethrough, links.
 */

const ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
}

export function renderMarkdown(source, { streaming = false } = {}) {
  const lines = escapeHtml(String(source ?? '').replace(/\r\n?/g, '\n')).split('\n');
  const inline = (text, lineIndex) => inlineMarkup(text, streaming && lineIndex === lines.length - 1);
  const out = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    // ```lang ... ```
    const fence = /^\s*```(.*)$/.exec(line);
    if (fence) {
      const lang = (fence[1] ?? '').trim().split(/\s+/)[0] ?? '';
      const body = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        body.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      out.push(renderCodeBlock(lang, body.join('\n')));
      continue;
    }

    // | a | b |  with a separator row below
    if (index + 1 < lines.length && isTableRow(line) && isTableSeparator(lines[index + 1])) {
      const table = parseTable(lines, index, inline);
      out.push(table.html);
      index = table.next;
      continue;
    }

    if (line.trim() === '') {
      index += 1;
      continue;
    }

    if (/^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      out.push('<hr>');
      index += 1;
      continue;
    }

    const heading = /^\s{0,3}(#{1,6})\s+([^\n]*?)\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2], index)}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^\s{0,3}&gt;/.test(line)) {
      const inner = [];
      while (index < lines.length && /^\s{0,3}&gt;/.test(lines[index])) {
        inner.push(inline(lines[index].replace(/^\s{0,3}&gt;\s?/, ''), index));
        index += 1;
      }
      out.push(`<blockquote>${inner.join('<br>')}</blockquote>`);
      continue;
    }

    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const list = parseList(lines, index, inline);
      out.push(list.html);
      index = list.next;
      continue;
    }

    const paragraph = [];
    while (index < lines.length) {
      const current = lines[index];
      if (current.trim() === '' || /^\s*```/.test(current)) break;
      if (/^\s{0,3}(#{1,6})\s+/.test(current) || /^\s{0,3}&gt;/.test(current)) break;
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(current)) break;
      if (index + 1 < lines.length && isTableRow(current) && isTableSeparator(lines[index + 1])) break;
      paragraph.push(inline(current.trim(), index));
      index += 1;
    }
    out.push(`<p>${paragraph.join('<br>')}</p>`);
  }

  return out.join('\n');
}

function renderCodeBlock(lang, code) {
  const label = lang === '' ? '' : ` data-lang="${lang}"`;
  return `<pre${label}><code>${code}</code></pre>`;
}

/* ---------------------------------------------------------------- tables */

function isTableRow(line) {
  return line.trim() !== '' && line.includes('|');
}

function isTableSeparator(line) {
  const cells = splitCells(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell.trim()));
}

function parseTable(lines, start, inline) {
  const header = splitCells(lines[start]).map((cell) => cell.trim());
  const separators = splitCells(lines[start + 1]).map((cell) => cell.trim());
  const alignments = separators.map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return '';
  });

  const rows = [];
  let index = start + 2;
  while (index < lines.length && isTableRow(lines[index])) {
    rows.push(splitCells(lines[index]).map((cell) => cell.trim()));
    index += 1;
  }

  const cell = (tag, text, column, lineIndex = -1) => {
    const alignment = alignments[column];
    return `<${tag}${alignment ? ` style="text-align:${alignment}"` : ''}>${inline(text, lineIndex)}</${tag}>`;
  };

  let html = '<div class="table-wrap"><table><thead><tr>';
  html += header.map((text, column) => cell('th', text, column)).join('');
  html += '</tr></thead><tbody>';
  for (const [rowIndex, row] of rows.entries()) {
    const lineIndex = start + 2 + rowIndex;
    const openCell = lines[lineIndex].trimEnd().endsWith('|') ? -1 : row.length - 1;
    html += `<tr>${header.map((_, column) => cell('td', row[column] ?? '', column, column === openCell ? lineIndex : -1)).join('')}</tr>`;
  }
  html += '</tbody></table></div>';

  return { html, next: index };
}

function splitCells(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let current = '';
  for (let index = 0; index < trimmed.length; index += 1) {
    const character = trimmed[index];
    if (character === '\\' && trimmed[index + 1] === '|') {
      current += '|';
      index += 1;
      continue;
    }
    if (character === '|') {
      cells.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  cells.push(current);
  return cells;
}

/* ----------------------------------------------------------------- lists */

function parseList(lines, start, inline) {
  const items = [];
  let index = start;

  while (index < lines.length) {
    const match = /^(\s*)([-*+]|\d+[.)])\s+([^\n]*)$/.exec(lines[index]);
    if (!match) break;

    const indent = indentation(match[1]);
    const item = { indent, ordered: /^\d/.test(match[2]), content: match[3], lineIndex: index };
    items.push(item);
    index += 1;

    // Indented continuation lines belong to the item they follow.
    while (index < lines.length) {
      const next = lines[index];
      if (next.trim() === '') break;
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(next)) break;
      if (indentation(next) <= indent) break;
      item.content += ` ${next.trim()}`;
      item.lineIndex = index;
      index += 1;
    }
  }

  return { html: renderList(items, inline), next: index };
}

function renderList(items, inline) {
  if (items.length === 0) return '';

  const stack = [];
  let html = '';

  for (const item of items) {
    const tag = item.ordered ? 'ol' : 'ul';

    while (stack.length > 0 && item.indent < stack[stack.length - 1].indent) {
      html += `</li></${stack.pop().tag}>`;
    }

    const top = stack[stack.length - 1];
    if (top === undefined) {
      html += `<${tag}>`;
      stack.push({ indent: item.indent, tag });
    } else if (item.indent > top.indent) {
      html += `<${tag}>`;
      stack.push({ indent: item.indent, tag });
    } else if (top.tag !== tag) {
      html += `</li></${stack.pop().tag}><${tag}>`;
      stack.push({ indent: item.indent, tag });
    } else {
      html += '</li>';
    }

    const isTask = /^\[( |x|X)\]\s+/.test(item.content);
    html += `<li${isTask ? ' class="task-item"' : ''}>${renderListItem(item, inline)}`;
  }

  while (stack.length > 0) html += `</li></${stack.pop().tag}>`;
  return html;
}

function renderListItem({ content, lineIndex }, inline) {
  const task = /^\[( |x|X)\]\s+(.*)$/.exec(content);
  if (task !== null) {
    const checked = task[1].toLowerCase() === 'x';
    return `<span class="task${checked ? ' done' : ''}"><span class="task-box">${checked ? '✓' : ''}</span>${inline(task[2], lineIndex)}</span>`;
  }
  return inline(content, lineIndex);
}

function indentation(line) {
  let width = 0;
  for (const character of line) {
    if (character === ' ') width += 1;
    else if (character === '\t') width += 4;
    else break;
  }
  return width;
}

/* ---------------------------------------------------------------- inline */

function inlineMarkup(text, streamingTail) {
  const slots = [];
  const hold = (html) => {
    slots.push(html);
    return `\u0002${slots.length - 1}\u0002`;
  };

  const restore = (value) => value.replace(/\u0002(\d+)\u0002/g, (_, index) => slots[Number(index)] ?? '');

  // Code spans and links are protected first so later rules cannot touch them.
  const codePattern = streamingTail ? /`([^`\n]+)`|`([^`\n]*)$/g : /`([^`\n]+)`/g;
  let out = text.replace(codePattern, (_, closed, open) => {
    const code = closed ?? open;
    return hold(code === '' ? '' : `<code>${code}</code>`);
  });
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    // Resolve code slots in the label before storing the link itself as a slot.
    (_, label, url) => hold(`<a href="${url}" target="_blank" rel="noopener noreferrer">${restore(label)}</a>`),
  );

  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Preview the unfinished bold span without editing the accumulated source.
  if (streamingTail) {
    out = out.replace(/(^|[^*\\])\*\*([^*]*)(?:\*)?$/, (_, lead, body) =>
      lead + (body.trim() === '' ? body : '<strong>' + body + '</strong>'),
    );
  }
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/(^|[^_\w])_([^_\n]+)_/g, '$1<em>$2</em>');

  // A chunk can end at the first star of the next delimiter.
  if (streamingTail) out = out.replace(/(^|[^*\\])\*$/, '$1');
  return restore(out);
}
