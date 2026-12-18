import { t } from '@long/shared/i18n';
import { bindTranslatedText } from './tool-locale.js';
import { fileIcon } from './file-icons.js';

export function mentionAt(text, caret) {
  const match = /(?:^|\s)@(?:"([^"\n]*)|([^\s"@]*))$/.exec(text.slice(0, caret));
  if (!match) return null;
  const quoted = match[1] !== undefined;
  const value = match[1] ?? match[2];
  const slash = value.lastIndexOf('/');
  return { start: caret - value.length - (quoted ? 2 : 1), path: value.slice(0, slash + 1), query: value.slice(slash + 1), quoted };
}

export function mentionText(path, directory, quoted = false) {
  const value = path + (directory ? '/' : '');
  const quote = quoted || /\s/.test(value);
  const text = `@${quote ? '"' : ''}${value}${quote ? '"' : ''}${directory ? '' : ' '}`;
  return { text, caret: text.length - (directory && quote ? 1 : 0) };
}

export function bindFileMentions(input, panel, workspaceId, api) {
  let version = 0;
  let active = 0;
  const listeners = new AbortController();
  const options = {signal:listeners.signal};
  let lookup;
  const close = () => { version++; lookup?.abort(); lookup=undefined; panel.hidden = true; panel.replaceChildren(); };
  const update = async () => {
    const token = mentionAt(input.value, input.selectionStart);
    const workspace = workspaceId();
    const ticket = ++version;
    if (!token || !workspace) { close(); return; }
    lookup?.abort();
    lookup=new AbortController();
    panel.hidden = false;
    bindTranslatedText(panel, 'activity.filesLoading');
    try {
      const data = await api(`/api/workspace-files?${new URLSearchParams({ workspaceId: workspace, path: token.path, query: token.query })}`,{signal:lookup.signal});
      if (ticket !== version || workspace !== workspaceId()) return;
      panel.replaceChildren();
      active = 0;
      for (const entry of data.entries) {
        const button = document.createElement('button');
        button.type = 'button';
        const icon = document.createElement('img');
        icon.src = fileIcon(entry.name, entry.directory);
        icon.alt = '';
        icon.width = icon.height = 14;
        const label = document.createElement('span');
        label.textContent = entry.name + (entry.directory ? '/' : '');
        button.append(icon, label);
        button.addEventListener('mouseenter', () => {
          active = [...panel.querySelectorAll('button')].indexOf(button);
          mark();
        });
        button.addEventListener('click', () => {
          if (workspace !== workspaceId() || JSON.stringify(mentionAt(input.value, input.selectionStart)) !== JSON.stringify(token)) { close(); return; }
          const path = token.path + entry.name;
          const replacement = mentionText(path, entry.directory, token.quoted);
          const end = input.selectionStart + (token.quoted && input.value[input.selectionStart] === '"' ? 1 : 0);
          input.setRangeText(replacement.text, token.start, end, 'end');
          input.setSelectionRange(token.start + replacement.caret, token.start + replacement.caret);
          input.focus();
          input.dispatchEvent(new Event('input', { bubbles: true }));
          if (!entry.directory) close();
        });
        panel.append(button);
      }
      if (!data.entries.length) bindTranslatedText(panel, 'activity.filesEmpty');
      if (data.truncated) {
        const limit = document.createElement('span');
        bindTranslatedText(limit, 'activity.filesLimit');
        panel.append(limit);
      }
      mark();
    } catch (error) {
      if (ticket === version) panel.textContent = error.message;
    } finally {
      if (ticket === version) lookup=undefined;
    }
  };
  const mark = () => {
    const buttons = panel.querySelectorAll('button');
    buttons.forEach((button, index) => button.classList.toggle('active', index === active));
    const item = buttons[active];
    if (item) {
      const top = item.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop;
      if (top < panel.scrollTop) panel.scrollTop = top;
      else if (top + item.offsetHeight > panel.scrollTop + panel.clientHeight) panel.scrollTop = top + item.offsetHeight - panel.clientHeight;
    }
  };
  input.addEventListener('input', update, options);
  input.addEventListener('click', update, options);
  input.addEventListener('blur', () => { if (!panel.contains(document.activeElement)) close(); }, options);
  panel.addEventListener('mousedown', event => event.preventDefault(), options);
  input.addEventListener('keydown', event => {
    if (panel.hidden || event.isComposing) return;
    const buttons = panel.querySelectorAll('button');
    if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) return;
    if (event.key === 'Tab' && !buttons.length) { close(); return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape') close();
    else if (event.key === 'Enter' || event.key === 'Tab') buttons[active]?.click();
    else if (buttons.length) { active = (active + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length; mark(); }
  }, options);
  return () => { listeners.abort(); close(); };
}
