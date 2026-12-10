export function renderEditDiff(content) {
  let diff;
  try { diff = JSON.parse(content).diff; } catch { return null; }
  if (!diff || !Array.isArray(diff.rows) || diff.rows.length > 200 || typeof diff.truncated !== 'boolean') return null;
  if (diff.eof !== undefined && (!diff.eof || typeof diff.eof.before !== 'boolean' || typeof diff.eof.after !== 'boolean')) return null;
  const line = value => value === null || (Number.isSafeInteger(value) && value > 0);
  const text = value => value === null || typeof value === 'string';
  if (!diff.rows.every(row => row && ['context', 'change', 'gap'].includes(row.kind)
      && line(row.oldLine) && line(row.newLine) && text(row.oldText) && text(row.newText)
      && (row.kind === 'gap' || ((row.oldLine === null) === (row.oldText === null) && (row.newLine === null) === (row.newText === null))))) return null;
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const view = element('div', 'edit-diff');
  view.setAttribute('tabindex', '0');
  view.setAttribute('role', 'region');
  view.setAttribute('aria-label', '文件修改对比');
  const grid = element('div', 'edit-diff-grid');
  grid.append(element('div', 'edit-diff-heading', '修改前'), element('div', 'edit-diff-heading', '修改后'));
  for (const row of diff.rows) {
    if (row.kind === 'gap') { grid.append(element('div', 'edit-diff-gap', row.oldText)); continue; }
    for (const side of ['old', 'new']) {
      const number = row[`${side}Line`], code = row[`${side}Text`];
      const changed = row.kind === 'change' && number !== null;
      const cell = element('div', `edit-diff-cell${changed ? ` edit-diff-${side}` : ''}`);
      cell.append(element('span', 'edit-diff-line', number === null ? '' : String(number)),
        element('span', 'edit-diff-sign', changed ? (side === 'old' ? '−' : '+') : ''),
        element('code', 'edit-diff-code', code ?? ''));
      grid.append(cell);
    }
  }
  if (diff.eof && diff.eof.before !== diff.eof.after) grid.append(element('div', 'edit-diff-gap', diff.eof.after ? '已添加文件末尾换行' : '已移除文件末尾换行'));
  if (!diff.rows.length && !diff.truncated && !diff.eof) grid.append(element('div', 'edit-diff-gap', '无文本变化'));
  if (diff.truncated) grid.append(element('div', 'edit-diff-gap', '差异已达展示上限，部分内容未展示；文件编辑结果不受影响。'));
  view.append(grid);
  return view;
}
