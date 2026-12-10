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
      el.textContent = installed ? '已安装' : '安装';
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
    busy = true; report(message || '加载中…');
    dialog.setAttribute('aria-busy', 'true');
    syncControls();
    try { await action(); $('skills-message').textContent = data?.restrictedMode ? '受限模式：技能未启用。' : '变更将在下一轮对话生效。仅安装可信技能。'; }
    catch (error) { report(error.message || '操作失败，请重试。', true); }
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
      const toggle = button(pkg.disabled ? '启用技能包' : '停用技能包', () => run(() => mutate(pkg.disabled ? 'enable-package' : 'disable-package', pkg.source)));
      toggle.textContent = '';
      toggle.className = 'skills-group-switch';
      toggle.setAttribute('role', 'switch');
      toggle.setAttribute('aria-checked', String(!pkg.disabled));
      toggle.title = pkg.disabled ? '启用技能包' : '停用技能包';
      toggle.dataset.mutation = 'true';
      toggle.setAttribute('aria-label', `${pkg.disabled ? '启用' : '停用'}技能包 ${pkg.source}`);
      const status = document.createElement('p'); status.className = 'skills-group-status';
      status.textContent = pkg.disabled ? '整包已停用 · 保留单项设置' : `${pkg.names.filter(name => !data.disabled.includes(name)).length}/${pkg.names.length} 项已启用`;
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
      item.title = skill.name + (pkg?.disabled ? '（技能包已停用）' : disabled ? '（已停用）' : '（已启用）');
      if (!pkg && !local) {
        local = document.createElement('section'); local.className = 'skills-group';
        const label = document.createElement('p'); label.className = 'skills-group-status'; label.textContent = '本地技能';
        local.append(label); list.append(local);
      }
      (groups.get(pkg?.source) ?? local).append(item);
    }
    if (!data?.skills.length) { const empty = document.createElement('p'); empty.className = 'skills-empty'; empty.textContent = '暂无已安装技能'; $('skills-list').append(empty); }
    for (const issue of data?.issues ?? []) {
      const error = document.createElement('p'); error.className = 'skills-empty'; error.textContent = `${issue.path}: ${issue.message}`;
      $('skills-list').append(error);
    }
    if (data?.issues?.length) for (const pkg of data.packages) {
      const remove = button(`移除 ${pkg.source}`, () => {
        if (confirm(`从此范围移除 ${pkg.source}？保留磁盘文件，不影响运行中的任务。`)) void run(() => mutate('remove', pkg.source));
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
    $('skills-toggle').textContent = data.disabled.includes(name) ? '启用技能' : '停用技能';
    const pkg = data.packages.find(pkg => pkg.names.includes(name));
    $('skills-packages').replaceChildren();
    if (pkg) {
      const text = document.createElement('span'); text.textContent = `${pkg.source} · ${pkg.revision.slice(0, 8)}${pkg.disabled ? ' · 技能包已停用，单项设置将在整包启用后生效' : ''}`;
      const update = button('更新技能包', () => run(() => mutate('update', pkg.source), '正在更新技能包…'));
      update.dataset.mutation = 'true';
      const remove = button('移除技能包', () => {
        if (confirm(`从此范围移除 ${pkg.source}？保留磁盘文件，不影响运行中的任务。`)) void run(() => mutate('remove', pkg.source));
      });
      remove.dataset.mutation = 'true';
      $('skills-packages').append(text, update, remove);
    }
  }
  async function refresh() {
    const url = route();
    try {
      const next = await api(url);
      if (!Array.isArray(next.skills) || !Array.isArray(next.packages) || !Array.isArray(next.disabled) || typeof next.token !== 'string') throw new Error('技能接口返回异常，请重启 Long 服务后重试。');
      data = next; loadedRoute = url; $('skills-root').textContent = data.root;
    } catch (error) {
      data = undefined; loadedRoute = ''; selected = null; showAdd();
      $('skills-root').textContent = '';
      $('skills-list').textContent = '列表加载失败，请点击底部刷新。';
      throw error;
    }
    if (selected && data.skills.some(skill => skill.name === selected)) await showDetail(selected);
    else showAdd();
  }
  async function mutate(action, source, name) {
    if (!data || loadedRoute !== route()) throw new Error('技能列表尚未加载，请先刷新列表。');
    if (data.restrictedMode) throw new Error('受限模式不支持技能管理');
    if (action === 'install' && !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(source)) throw new Error('请输入 GitHub 仓库，格式为 owner/repository，例如 obra/superpowers。');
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
    else syncControls();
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
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(source)) { report('请输入 owner/repository，例如 obra/superpowers。', true); $('skills-source').focus(); return; }
    void run(() => mutate('install', source), '正在下载并安装技能包…');
  };
  $('skills-search-form').onsubmit = event => {
    event.preventDefault();
    const query = $('skills-query').value.trim();
    if (!query || query.length > 100) { report('请输入 1–100 个字符的搜索关键词。', true); $('skills-query').focus(); return; }
    $('skills-results').replaceChildren();
    void run(async () => {
      const result = await api('/api/skills?q=' + encodeURIComponent(query));
      if (!Array.isArray(result.skills)) throw new Error('搜索接口返回异常，请重启 Long 服务后重试。');
      $('skills-results').replaceChildren(...result.skills.map(skill => {
        const row = document.createElement('div'); row.className = 'skills-result';
        const info = document.createElement('div'); const title = document.createElement('strong'); title.textContent = skill.name;
        const meta = document.createElement('p'); meta.textContent = `${skill.source} · ${skill.installs.toLocaleString()} installs`;
        info.append(title, meta);
        const install = button('安装', () => run(async () => { await mutate('install', skill.source, skill.name); install.textContent = '已安装'; }, '正在下载并安装技能…'));
        install.dataset.installSource = skill.source; install.dataset.installName = skill.name;
        row.append(info, install); return row;
      }));
      if (!result.skills.length) { const empty = document.createElement('p'); empty.className = 'skills-empty'; empty.textContent = '没有找到匹配技能，试试其他关键词。'; $('skills-results').append(empty); }
    }, '正在搜索…');
  };
}
