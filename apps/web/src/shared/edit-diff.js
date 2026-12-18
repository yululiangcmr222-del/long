import { t } from '@long/shared/i18n';
import { bindTranslatedText, bindTranslatedAttribute } from './tool-locale.js';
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
  const translated = (className, key, options = {}) => {
    const node = element('div', className);
    bindTranslatedText(node, key, options);
    return node;
  };
  const view = element('div', 'edit-diff');
  view.setAttribute('tabindex', '0');
  view.setAttribute('role', 'region');
  bindTranslatedAttribute(view, 'aria-label', 'activity.diff');
  const grid = element('div', 'edit-diff-grid');
  grid.append(translated('edit-diff-heading', 'activity.before'), translated('edit-diff-heading', 'activity.after'));
  for (const row of diff.rows) {
    if (row.kind === 'gap') { grid.append(Number.isSafeInteger(row.unchangedLines) ? translated('edit-diff-gap', 'feedback.unchangedLines', { lines: row.unchangedLines }) : element('div', 'edit-diff-gap', row.oldText)); continue; }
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
  if (diff.eof && diff.eof.before !== diff.eof.after) grid.append(translated('edit-diff-gap', diff.eof.after ? 'activity.newlineAdded' : 'activity.newlineRemoved'));
  if (!diff.rows.length && !diff.truncated && !diff.eof) grid.append(translated('edit-diff-gap', 'activity.unchanged'));
  if (diff.truncated) grid.append(translated('edit-diff-gap', 'activity.truncated'));
  view.append(grid);
  return view;
}
