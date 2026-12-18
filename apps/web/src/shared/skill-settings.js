import { t } from '@long/shared/i18n';
import { bindTranslatedText, bindTranslatedAttribute, bindRenderedText } from './tool-locale.js';
import { errorMessage } from '@long/shared/error-locale';

export function bindSkillSettings({ api, workspaceId }) {
  const $ = id => document.getElementById(id);
  const dialog = $('skills-dialog');
  const settings = $('model-settings-dialog');
  let data, busy = false, selected = null, loadedRoute = '';
  const collapsedGroups = new Set();
  function syncControls() {
    dialog.querySelectorAll('button,input,select').forEach(el => { el.disabled = busy; });
    settings.querySelectorAll('.settings-header button').forEach(el => { el.disabled = busy; });
    const unavailable = busy || !data || loadedRoute !== route() || data.restrictedMode || data.registryError;
    $('skills-install').disabled = unavailable || !$('skills-source').value.trim();
    $('skills-toggle').disabled = unavailable || !selected;
    $('skills-search').disabled = busy || !$('skills-query').value.trim();
    dialog.querySelectorAll('[data-mutation]').forEach(el => { el.disabled = unavailable; });
    dialog.querySelectorAll('[data-install-source]').forEach(el => {
      const installed = data?.packages.some(pkg => pkg.source === el.dataset.installSource && pkg.names.includes(el.dataset.installName));
      el.disabled = unavailable || installed;
      bindTranslatedText(el, installed ? 'settings.installed' : 'settings.install');
    });
  }
  function report(message, error = false) {
    const element = $('skills-message');
    if (typeof message === 'function') bindRenderedText(element, message); else element.textContent = message;
    element.dataset.state = error ? 'error' : '';
  }
  function reportKey(key, error = false) {
    bindTranslatedText($('skills-message'), key);
    $('skills-message').dataset.state = error ? 'error' : '';
  }
  const route = () => '/api/skills?' + new URLSearchParams({ scope: $('skills-scope').value, workspaceId: workspaceId() || '' });
  const button = (text, action) => {
    const element = document.createElement('button'); element.type = 'button'; element.className = 'button ghost'; element.textContent = text; element.onclick = action; return element;
  };
  const translatedButton = (key, action, options = {}) => {
    const element = button('', action);
    bindTranslatedText(element, key, options);
    return element;
  };
  async function run(action, message = '') {
    if (busy) return;
    busy = true; reportKey(message || 'settings.loading');
    dialog.setAttribute('aria-busy', 'true');
    syncControls();
    try { await action(); reportKey(data?.restrictedMode ? 'settings.restricted' : 'settings.trusted'); }
    catch (error) { report(() => errorMessage(error) || t('settings.failed'), true); }
    finally {
      busy = false; dialog.removeAttribute('aria-busy');
      syncControls();
    }
  }
  function showAdd() {
    selected = null;
    $('skills-add-panel').hidden = false; $('skills-detail-panel').hidden = true;
    renderList();
  }
  function renderList() {
    $('skills-count').textContent = String(data?.skills.length || 0);
    const list = $('skills-list');
    list.replaceChildren();
    const groups = new Map();
    for (const pkg of data?.packages ?? []) {
      const group = document.createElement('section'); group.className = 'skills-group';
      const header = document.createElement('div'); header.className = 'skills-group-header';
      const children = document.createElement('div'); children.className = 'skills-group-items';
      const key = `${route()}:${pkg.source}`;
      children.hidden = collapsedGroups.has(key);
      children.id = `skills-group-${groups.size}`;
      const heading = button('', () => {
        children.hidden = !children.hidden;
        if (children.hidden) collapsedGroups.add(key); else collapsedGroups.delete(key);
        heading.setAttribute('aria-expanded', String(!children.hidden));
      });
      heading.className = 'skills-group-heading';
      heading.setAttribute('aria-expanded', String(!children.hidden));
      heading.setAttribute('aria-controls', children.id);
      heading.title = pkg.source;
      const title = document.createElement('strong'); title.textContent = pkg.source.split('/').at(-1);
      const source = document.createElement('span'); source.className = 'skills-group-source'; source.textContent = pkg.source;
      heading.append(title, source);
      const toggle = button(t(pkg.disabled ? 'settings.enablePkg' : 'settings.disablePkg'), () => run(() => mutate(pkg.disabled ? 'enable-package' : 'disable-package', pkg.source)));
      toggle.textContent = '';
      toggle.className = 'skills-group-switch';
      toggle.setAttribute('role', 'switch');
      toggle.setAttribute('aria-checked', String(!pkg.disabled));
      bindTranslatedAttribute(toggle, 'title', pkg.disabled ? 'settings.enablePkg' : 'settings.disablePkg');
      toggle.dataset.mutation = 'true';
      bindTranslatedAttribute(toggle, 'aria-label', pkg.disabled ? 'settings.enableNamedPkg' : 'settings.disableNamedPkg', { name: pkg.source });
      const status = document.createElement('p'); status.className = 'skills-group-status';
      bindTranslatedText(status, pkg.disabled ? 'settings.disabledPkg' : 'settings.enabledCount', { enabled: pkg.names.filter(name => !data.disabled.includes(name)).length, total: pkg.names.length });
      header.append(heading, toggle);
      group.append(header, status, children); list.append(group);
      groups.set(pkg.source, children);
    }
    let local;
    for (const skill of data?.skills ?? []) {
      const item = button(skill.name, () => run(() => showDetail(skill.name)));
      item.className = 'skills-list-item';
      item.setAttribute('aria-current', String(selected === skill.name));
      const pkg = data.packages.find(pkg => pkg.names.includes(skill.name));
      const disabled = pkg?.disabled || data.disabled.includes(skill.name);
      item.dataset.enabled = String(!disabled);
      bindTranslatedAttribute(item, 'title', pkg?.disabled ? 'settings.namedPkgOff' : disabled ? 'settings.namedOff' : 'settings.namedOn', { name: skill.name });
      if (!pkg && !local) {
        local = document.createElement('section'); local.className = 'skills-group';
        const label = document.createElement('p'); label.className = 'skills-group-status'; bindTranslatedText(label, 'settings.local');
        local.append(label); list.append(local);
      }
      (groups.get(pkg?.source) ?? local).append(item);
    }
    if (!data?.skills.length) { const empty = document.createElement('p'); empty.className = 'skills-empty'; bindTranslatedText(empty, 'settings.noSkills'); $('skills-list').append(empty); }
    for (const issue of data?.issues ?? []) {
      const error = document.createElement('p'); error.className = 'skills-empty'; bindRenderedText(error, () => `${issue.path}: ${errorMessage(issue)}`);
      $('skills-list').append(error);
    }
    if (data?.issues?.length) for (const pkg of data.packages) {
      const remove = button(t('settings.removeNamed', { name: pkg.source }), () => {
        if (confirm(t('settings.confirmRemove', { name: pkg.source }))) void run(() => mutate('remove', pkg.source));
      });
      remove.disabled = busy || data.restrictedMode;
      remove.dataset.mutation = 'true'; $('skills-list').append(remove);
    }
    $('skills-add').setAttribute('aria-current', String(selected === null));
  }
  async function showDetail(name) {
    const detail = await api(route() + '&name=' + encodeURIComponent(name));
    selected = name; renderList();
    $('skills-add-panel').hidden = true; $('skills-detail-panel').hidden = false;
    $('skills-detail-title').textContent = name;
    $('skills-detail-source').textContent = detail.path;
    $('skills-detail-description').textContent = detail.description;
    $('skills-content').textContent = detail.content;
    bindTranslatedText($('skills-toggle'), data.disabled.includes(name) ? 'settings.enableSkill' : 'settings.disableSkill');
    const pkg = data.packages.find(pkg => pkg.names.includes(name));
    $('skills-packages').replaceChildren();
    if (pkg) {
      const text = document.createElement('span'); bindTranslatedText(text, pkg.disabled ? 'settings.packageInactive' : 'settings.packageRevision', { name: pkg.source, revision: pkg.revision.slice(0, 8) });
      const update = translatedButton('settings.update', () => run(() => mutate('update', pkg.source), 'settings.updating'));
      update.dataset.mutation = 'true';
      const remove = translatedButton('settings.removePkg', () => {
        if (confirm(t('settings.confirmRemove', { name: pkg.source }))) void run(() => mutate('remove', pkg.source));
      });
      remove.dataset.mutation = 'true';
      $('skills-packages').append(text, update, remove);
    }
  }
  async function refresh() {
    const url = route();
    try {
      const next = await api(url);
      if (!Array.isArray(next.skills) || !Array.isArray(next.packages) || !Array.isArray(next.disabled) || typeof next.token !== 'string') throw new Error(t('settings.invalidResponse'));
      data = next; loadedRoute = url; $('skills-root').textContent = data.root;
    } catch (error) {
      data = undefined; loadedRoute = ''; selected = null; showAdd();
      $('skills-root').textContent = '';
      bindTranslatedText($('skills-list'), 'settings.loadFailed');
      throw error;
    }
    if (selected && data.skills.some(skill => skill.name === selected)) await showDetail(selected);
    else showAdd();
  }
  async function mutate(action, source, name) {
    if (!data || loadedRoute !== route()) throw new Error(t('settings.refreshFirst'));
    if (data.restrictedMode) throw new Error(t('settings.noManage'));
    if (action === 'install' && !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(source)) throw new Error(t('settings.invalidRepo'));
    await api(route(), { method: 'POST', headers: { 'x-long-settings-token': data.token }, body: JSON.stringify({ action, source, name }) });
    await refresh();
  }
  function selectTab(skills) {
    dialog.hidden = !skills;
    $('model-settings-form').hidden = skills;
    $('skills-settings-open').setAttribute('aria-current', skills ? 'page' : 'false');
    $('skills-model-tab').setAttribute('aria-current', skills ? 'false' : 'page');
  }
  $('skills-settings-open').onclick = () => {
    selectTab(true);
    if (!data || loadedRoute !== route()) void run(refresh);
    else { renderList(); syncControls(); reportKey(data.restrictedMode ? 'settings.restricted' : 'settings.trusted'); }
  };
  $('skills-model-tab').onclick = () => selectTab(false);
  $('model-settings-open').addEventListener('click', () => selectTab(false));
  settings.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('skills-scope').onchange = () => { selected = null; $('skills-results').replaceChildren(); void run(refresh); };
  $('skills-refresh').onclick = () => run(refresh);
  $('skills-add').onclick = showAdd;
  $('skills-toggle').onclick = () => run(() => mutate(data?.disabled.includes(selected) ? 'enable' : 'disable', '', selected));
  $('skills-query').oninput = syncControls;
  $('skills-source').oninput = syncControls;
  for (const mode of ['search', 'repo']) $( `skills-${mode}-tab`).onclick = () => {
    for (const name of ['search', 'repo']) { $(`skills-${name}-panel`).hidden = name !== mode; $(`skills-${name}-tab`).setAttribute('aria-pressed', String(name === mode)); }
    $(mode === 'search' ? 'skills-query' : 'skills-source').focus();
  };
  $('skills-install-form').onsubmit = event => {
    event.preventDefault();
    const source = $('skills-source').value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(source)) { reportKey('settings.repoFormat', true); $('skills-source').focus(); return; }
    void run(() => mutate('install', source), 'settings.installingPkg');
  };
  $('skills-search-form').onsubmit = event => {
    event.preventDefault();
    const query = $('skills-query').value.trim();
    if (!query || query.length > 100) { reportKey('settings.querySize', true); $('skills-query').focus(); return; }
    $('skills-results').replaceChildren();
    void run(async () => {
      const result = await api('/api/skills?q=' + encodeURIComponent(query));
      if (!Array.isArray(result.skills)) throw new Error(t('settings.searchError'));
      $('skills-results').replaceChildren(...result.skills.map(skill => {
        const row = document.createElement('div'); row.className = 'skills-result';
        const info = document.createElement('div'); const title = document.createElement('strong'); title.textContent = skill.name;
        const meta = document.createElement('p'); bindTranslatedText(meta, 'settings.installCount', { name: skill.source, count: skill.installs });
        info.append(title, meta);
        const install = translatedButton('settings.install', () => run(async () => { await mutate('install', skill.source, skill.name); bindTranslatedText(install, 'settings.installed'); }, 'settings.installing'));
        install.dataset.installSource = skill.source; install.dataset.installName = skill.name;
        row.append(info, install); return row;
      }));
      if (!result.skills.length) { const empty = document.createElement('p'); empty.className = 'skills-empty'; bindTranslatedText(empty, 'settings.noResults'); $('skills-results').append(empty); }
    }, 'settings.searching');
  };
}
