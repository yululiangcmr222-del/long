import { mergeDiscoveredModels } from './model-discovery.js';

export function bindModelSettings({ api, onSaved, isBusy }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('model-settings-dialog');
  const error = $('model-settings-error');
  const key = $('settings-api-key');
  const save = $('model-settings-save');
  let draft, pi = 0, mi = 0, token = '', editable = false, saving = false, view = 'provider';
  const provider = () => draft.providers[pi];
  const model = () => provider()?.models[mi];
  const ref = (p, m) => `${p.id}/${m.id}`;
  const fillSelect = (id, entries, value) => {
    $(id).replaceChildren(...entries.map(([key, label]) => new Option(label, key)));
    $(id).value = value;
  };
  function capture() {
    if (!draft || !provider()) return;
    const p = provider(), m = model();
    const oldDefault = ref(p, m);
    p.id = $('settings-provider-id').value.trim();
    p.name = $('settings-provider-name').value.trim();
    p.baseUrl = $('settings-base-url').value.trim();
    p.apiKeyEnv = $('settings-key-env').value.trim();
    if ($('settings-clear-key').checked) p.apiKey = '';
    else if (key.value.trim()) p.apiKey = key.value.trim();
    m.id = $('settings-model-id').value.trim();
    m.name = $('settings-model-name').value.trim() || m.id;
    for (const [field, id] of [['contextWindow', 'settings-context'], ['maxOutputTokens', 'settings-output'], ['temperature', 'settings-temperature']]) {
      if ($(id).value === '') delete m[field]; else m[field] = Number($(id).value);
    }
    if ($('settings-effort').value) m.reasoningEffort = $('settings-effort').value; else delete m.reasoningEffort;
    m.tokenParameter = $('settings-token-param').value;
    if (draft.defaultModel === oldDefault) draft.defaultModel = ref(p, m);
  }
  function renderNavigation() {
    const list = $('settings-provider-list');
    list.replaceChildren();
    $('settings-default-open').disabled = saving;
    if (view === 'default') $('settings-default-open').setAttribute('aria-current', 'true');
    else $('settings-default-open').removeAttribute('aria-current');
    draft.providers.forEach((p, providerIndex) => {
      const addEntry = (label, modelIndex) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = modelIndex === null ? 'settings-provider-entry' : 'settings-model-entry';
        button.textContent = label;
        button.title = label;
        const selected = pi === providerIndex && (modelIndex === null ? view === 'provider' : view === 'model' && mi === modelIndex);
        if (selected) button.setAttribute('aria-current', 'true');
        button.disabled = saving;
        button.addEventListener('click', () => {
          if (saving) return;
          capture(); pi = providerIndex; mi = modelIndex ?? 0;
          view = modelIndex === null ? 'provider' : 'model';
          render();
        });
        list.append(button);
      };
      addEntry(p.name || p.id, null);
      p.models.forEach((m, index) => addEntry(m.name || m.id, index));
    });
  }
  function render() {
    const p = provider(), m = model();
    renderNavigation();
    const empty = !p;
    $('settings-empty').hidden = !empty || view === 'default';
    $('settings-default-panel').hidden = view !== 'default';
    for (const panel of ['settings-provider-panel', 'settings-model-panel']) {
      for (const control of $(panel).querySelectorAll('input, select, button')) control.disabled = empty || !editable || saving;
    }
    $('provider-delete').disabled = empty || !editable || saving;
    if (empty) {
      $('settings-provider-panel').hidden = true;
      $('settings-model-panel').hidden = true;
      renderDefaults();
      return;
    }
    $('settings-provider-panel').hidden = view !== 'provider';
    $('settings-model-panel').hidden = view !== 'model';
    $('settings-provider-id').value = p.id;
    $('settings-provider-name').value = p.name;
    $('settings-base-url').value = p.baseUrl;
    $('settings-key-env').value = p.apiKeyEnv || '';
    key.value = p.apiKey || '';
    key.placeholder = p.hasApiKey ? '已保存，留空保留（更换地址除外）' : '可留空或使用环境变量';
    $('settings-clear-key').checked = p.apiKey === '';
    $('settings-model-id').value = m.id;
    $('settings-model-name').value = m.name || m.id;
    $('settings-context').value = m.contextWindow ?? '';
    $('settings-output').value = m.maxOutputTokens ?? '';
    $('settings-temperature').value = m.temperature ?? '';
    $('settings-effort').value = m.reasoningEffort || '';
    $('settings-token-param').value = m.tokenParameter || 'max_tokens';
    renderDefaults();
    $('provider-delete').disabled = !editable || saving;
    $('model-delete').disabled = !editable || p.models.length === 1;
  }
  function renderDefaults() {
    const entries = draft.providers.flatMap((p) => p.models.map((m) => [ref(p, m), `${p.name} / ${m.name || m.id}`]));
    if (!entries.some(([key]) => key === draft.defaultModel)) draft.defaultModel = entries[0]?.[0] ?? '';
    fillSelect('settings-default-model', entries, draft.defaultModel);
  }
  const newModel = (id = 'model-id') => ({ id, name: id, tokenParameter: 'max_tokens' });
  for (const id of ['settings-provider-id', 'settings-provider-name', 'settings-model-id', 'settings-model-name']) {
    $(id).addEventListener('change', () => { capture(); renderDefaults(); });
  }
  $('settings-default-open').addEventListener('click', () => {
    if (saving || !draft) return;
    capture(); view = 'default'; render();
  });
  $('settings-default-model').addEventListener('change', (e) => { capture(); draft.defaultModel = e.target.value; });
  $('provider-add').addEventListener('click', () => {
    capture(); let n = 1;
    while (draft.providers.some((p) => p.id === `provider-${n}`)) n++;
    draft.providers.push({ id: `provider-${n}`, name: `Provider ${n}`, api: 'openai-completions', baseUrl: 'https://api.openai.com/v1', models: [newModel()] });
    pi = draft.providers.length - 1; mi = 0; view = 'provider'; render();
  });
  $('provider-delete').addEventListener('click', () => {
    if (!draft.providers.length || !confirm('删除此 Provider？已有会话仍保留，需手动选择其他模型。')) return;
    capture(); draft.providers.splice(pi, 1); pi = 0; mi = 0; view = 'provider'; render();
  });
  $('model-add').addEventListener('click', () => {
    capture(); let n = 1;
    while (provider().models.some((m) => m.id === `model-${n}`)) n++;
    provider().models.push(newModel(`model-${n}`)); mi = provider().models.length - 1; view = 'model'; render();
  });
  $('model-delete').addEventListener('click', () => {
    if (provider().models.length < 2) return;
    capture(); provider().models.splice(mi, 1); mi = 0; render();
  });
  $('models-discover').addEventListener('click', async () => {
    if (!editable || saving || !draft || !$('model-settings-form').reportValidity()) return;
    capture();
    saving = true;
    const p = provider();
    for (const control of $('model-settings-form').elements) control.disabled = true;
    error.dataset.state = 'pending';
    error.textContent = '正在保存配置，然后获取模型列表…';
    try {
      await api('/api/model-settings', { method: 'PUT', headers: { 'x-long-settings-token': token }, body: JSON.stringify(draft) });
      // Saved credentials must not be accidentally resubmitted after an endpoint change.
      for (const item of draft.providers) {
        if (item.apiKey !== undefined) item.hasApiKey = Boolean(item.apiKey);
        delete item.apiKey;
      }
      key.value = '';
      $('settings-clear-key').checked = false;
      await onSaved();
      const data = await api('/api/model-settings', { method: 'POST', headers: { 'x-long-settings-token': token }, body: JSON.stringify({ providerId: p.id }) });
      const merged = mergeDiscoveredModels(p, data.models);
      if (merged.selected >= 0) mi = merged.selected;
      render();
      error.dataset.state = 'success';
      error.textContent = data.models.length
        ? `已获取 ${data.models.length} 个模型，新增 ${merged.added} 个，已自动填入当前模型。${merged.omitted ? `另有 ${merged.omitted} 个因数量上限未导入。` : ''}点击“保存并关闭”应用导入结果。`
        : '连接配置已保存，但服务未返回模型。可以手动填写模型 ID。';
    } catch (err) {
      error.dataset.state = 'error';
      error.textContent = `${err.message} 若连接配置已保存，无需重新打开设置，可直接重试。`;
    } finally {
      saving = false;
      for (const control of $('model-settings-form').elements) control.disabled = !editable;
      $('model-settings-close').disabled = false;
      render();
    }
  });
  $('model-settings-open').addEventListener('click', async () => {
    if (isBusy()) return;
    draft = undefined; error.dataset.state = ''; error.textContent = ''; save.disabled = true; dialog.showModal();
    for (const control of $('model-settings-form').elements) if (control.id !== 'model-settings-close') control.disabled = true;
    try {
      const config = await api('/api/model-settings');
      if (!dialog.open) return;
      token = config.token; editable = config.editable;
      draft = { version: 2, providers: config.providers, defaultModel: config.defaultModel };
      pi = 0; mi = 0; view = 'provider';
      for (const control of $('model-settings-form').elements) if (control.id !== 'model-settings-close') control.disabled = !editable;
      render();
      if (!editable) error.textContent = '固定 provider / 强制 demo 模式下只读。';
    } catch (err) { error.textContent = err.message; }
  });
  $('model-settings-close').addEventListener('click', () => { if (!saving) dialog.close(); });
  dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => { key.value = ''; draft = undefined; });
  $('model-settings-form').addEventListener('invalid', (event) => {
    view = event.target.closest('#settings-model-panel') ? 'model' : 'provider';
    $('settings-default-panel').hidden = true;
    $('settings-provider-panel').hidden = view !== 'provider';
    $('settings-model-panel').hidden = view !== 'model';
    const advanced = event.target.closest('details');
    if (advanced) advanced.open = true;
    renderNavigation();
  }, true);
  $('model-settings-form').addEventListener('submit', async (event) => {
    event.preventDefault(); if (!editable || saving || !draft) return;
    capture(); saving = true;
    for (const control of $('model-settings-form').elements) control.disabled = true;
    error.textContent = '';
    try {
      await api('/api/model-settings', { method: 'PUT', headers: { 'x-long-settings-token': token }, body: JSON.stringify(draft) });
      await onSaved(); dialog.close();
    } catch (err) { error.dataset.state = 'error'; error.textContent = err.message; }
    finally {
      saving = false;
      for (const control of $('model-settings-form').elements) control.disabled = !editable;
      $('model-settings-close').disabled = false;
      if (draft) render();
    }
  });
}
