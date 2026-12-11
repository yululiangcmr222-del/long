import { t, getLocale } from './i18n.js';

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
      el.textContent = t(installed ? 'settings.installed' : 'settings.install');
    });
  }
  function report(message, error = false) {
    $('skills-message').textContent = message;
    $('skills-message').dataset.state = error ? 'error' : '';
  }
  const route = () => '/api/skills?' + new URLSearchParams({ scope: $('skills-scope').value, workspaceId: workspaceId() || '' });
  const button = (text, action) => {
    const element = document.createElement('button'); element.type = 'button'; element.className = 'button ghost'; element.textContent = text; element.onclick = action; return element;
  };
  async function run(action, message = '') {
    if (busy) return;
    busy = true; report(message || t('settings.loading'));
    dialog.setAttribute('aria-busy', 'true');
    syncControls();
    try { await action(); $('skills-message').textContent = t(data?.restrictedMode ? 'settings.restricted' : 'settings.trusted'); }
    catch (error) { report(error.message || t('settings.failed'), true); }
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
      toggle.title = t(pkg.disabled ? 'settings.enablePkg' : 'settings.disablePkg');
      toggle.dataset.mutation = 'true';
      toggle.setAttribute('aria-label', `${toggle.title} ${pkg.source}`);
      const status = document.createElement('p'); status.className = 'skills-group-status';
      status.textContent = pkg.disabled ? t('settings.disabledPkg') : t('settings.enabledCount', { enabled: pkg.names.filter(name => !data.disabled.includes(name)).length, total: pkg.names.length });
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
      item.title = skill.name + t(pkg?.disabled ? 'settings.pkgOff' : disabled ? 'settings.off' : 'settings.on');
      if (!pkg && !local) {
        local = document.createElement('section'); local.className = 'skills-group';
        const label = document.createElement('p'); label.className = 'skills-group-status'; label.textContent = t('settings.local');
        local.append(label); list.append(local);
      }
      (groups.get(pkg?.source) ?? local).append(item);
    }
    if (!data?.skills.length) { const empty = document.createElement('p'); empty.className = 'skills-empty'; empty.textContent = t('settings.noSkills'); $('skills-list').append(empty); }
    for (const issue of data?.issues ?? []) {
      const error = document.createElement('p'); error.className = 'skills-empty'; error.textContent = `${issue.path}: ${issue.message}`;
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
    $('skills-toggle').textContent = t(data.disabled.includes(name) ? 'settings.enableSkill' : 'settings.disableSkill');
    const pkg = data.packages.find(pkg => pkg.names.includes(name));
    $('skills-packages').replaceChildren();
    if (pkg) {
      const text = document.createElement('span'); text.textContent = `${pkg.source} · ${pkg.revision.slice(0, 8)}${pkg.disabled ? t('settings.inactive') : ''}`;
      const update = button(t('settings.update'), () => run(() => mutate('update', pkg.source), t('settings.updating')));
      update.dataset.mutation = 'true';
      const remove = button(t('settings.removePkg'), () => {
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
      $('skills-list').textContent = t('settings.loadFailed');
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
    else { renderList(); syncControls(); report(t(data.restrictedMode ? 'settings.restricted' : 'settings.trusted')); }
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
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(source)) { report(t('settings.repoFormat'), true); $('skills-source').focus(); return; }
    void run(() => mutate('install', source), t('settings.installingPkg'));
  };
  $('skills-search-form').onsubmit = event => {
    event.preventDefault();
    const query = $('skills-query').value.trim();
    if (!query || query.length > 100) { report(t('settings.querySize'), true); $('skills-query').focus(); return; }
    $('skills-results').replaceChildren();
    void run(async () => {
      const result = await api('/api/skills?q=' + encodeURIComponent(query));
      if (!Array.isArray(result.skills)) throw new Error(t('settings.searchError'));
      $('skills-results').replaceChildren(...result.skills.map(skill => {
        const row = document.createElement('div'); row.className = 'skills-result';
        const info = document.createElement('div'); const title = document.createElement('strong'); title.textContent = skill.name;
        const meta = document.createElement('p'); meta.textContent = `${skill.source} · ${skill.installs.toLocaleString(getLocale())} installs`;
        info.append(title, meta);
        const install = button(t('settings.install'), () => run(async () => { await mutate('install', skill.source, skill.name); install.textContent = t('settings.installed'); }, t('settings.installing')));
        install.dataset.installSource = skill.source; install.dataset.installName = skill.name;
        row.append(info, install); return row;
      }));
      if (!result.skills.length) { const empty = document.createElement('p'); empty.className = 'skills-empty'; empty.textContent = t('settings.noResults'); $('skills-results').append(empty); }
    }, t('settings.searching'));
  };
}
