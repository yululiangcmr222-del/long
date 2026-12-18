import { t } from '@long/shared/i18n';
import { bindTranslatedText, bindTranslatedAttribute, bindRenderedText } from './tool-locale.js';
import { errorMessage } from '@long/shared/error-locale';
import { mergeDiscoveredModels } from './model-discovery.js';

export function bindModelSettings({ api, onSaved, isBusy }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('model-settings-dialog');
  const setHeaderBusy = busy => dialog.querySelectorAll('.settings-header button').forEach(button => { button.disabled = busy; });
  const error = $('model-settings-error');
  const key = $('settings-api-key');
  const save = $('model-settings-save');
  let loadRequest = 0;
  let draft, pi = 0, mi = 0, token = '', editable = false, saving = false, view = 'provider';
  const provider = () => draft.providers[pi];
  const model = () => provider()?.models[mi];
  const ref = (p, m) => `${p.id}/${m.id}`;
  const fillSelect = (id, entries, value) => {
    $(id).replaceChildren(...entries.map(([key, label]) => new Option(label, key)));
    $(id).value = value;
  };
  const globalFields = [['reserveTokens', 'settings-global-reserve'], ['keepRecentTokens', 'settings-global-keep'], ['maxSummaryTokens', 'settings-global-summary']];
  function capture() {
    if (!draft) return;
    const defaults = {};
    if (!$('settings-global-auto').checked) defaults.autoCompact = false;
    for (const [field, id] of globalFields) {
      if ($(id).value !== '') defaults[field] = Number($(id).value);
    }
    draft.compaction = defaults;
    if (!provider()) return;
    const p = provider(), m = model();
    const oldDefault = m ? ref(p, m) : '';
    p.id = $('settings-provider-id').value.trim();
    p.name = $('settings-provider-name').value.trim();
    p.baseUrl = $('settings-base-url').value.trim();
    p.apiKeyEnv = $('settings-key-env').value.trim();
    if ($('settings-clear-key').checked) p.apiKey = '';
    else if (key.value.trim()) p.apiKey = key.value.trim();
    if (!m) return;
    m.id = $('settings-model-id').value.trim();
    m.name = $('settings-model-name').value.trim() || m.id;
    const auto = $('settings-auto-compact').value;
    if (auto === '') delete m.autoCompact; else m.autoCompact = auto === 'true';
    for (const [field, id] of [['maxSummaryTokens', 'settings-summary-limit'], ['reserveTokens', 'settings-reserve'], ['keepRecentTokens', 'settings-keep'], ['contextWindow', 'settings-context'], ['maxOutputTokens', 'settings-output'], ['temperature', 'settings-temperature']]) {
      if ($(id).value === '') delete m[field]; else m[field] = Number($(id).value);
    }
    if ($('settings-effort').value) m.reasoningEffort = $('settings-effort').value; else delete m.reasoningEffort;
    m.tokenParameter = $('settings-token-param').value;
    if (draft.defaultModel === oldDefault) draft.defaultModel = ref(p, m);
  }
  function leaveEditor() {
    capture();
    const p = provider(), m = model();
    if (m && !m.id && !m.name && Object.keys(m).every((key) => ['id', 'name', 'tokenParameter'].includes(key)) && m.tokenParameter === 'max_tokens') {
      p.models.splice(mi, 1); mi = 0;
    }
  }
  function validateDraft() {
    capture();
    for (let i = 0; i < draft.providers.length; i++) {
      const invalid = draft.providers[i].models.findIndex((m) => !m.id.trim());
      if (invalid < 0) continue;
      pi = i; mi = invalid; view = 'model'; render();
      bindTranslatedText(error, 'settings.incomplete');
      $('settings-model-id').focus();
      return false;
    }
    return $('model-settings-form').reportValidity();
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
          const target = modelIndex === null ? null : p.models[modelIndex];
          leaveEditor(); pi = providerIndex; mi = target ? Math.max(0, p.models.indexOf(target)) : 0;
          view = target && p.models.includes(target) ? 'model' : 'provider';
          render();
        });
        list.append(button);
      };
      addEntry(p.name || p.id, null);
      p.models.forEach((m, index) => addEntry(m.name || m.id || t('settings.missingId'), index));
    });
  }
  function render() {
    const p = provider(), m = model();
    renderNavigation();
    const empty = !p;
    $('settings-empty').hidden = !empty || view === 'default';
    $('settings-default-panel').hidden = view !== 'default';
    for (const panel of ['settings-provider-panel', 'settings-model-panel']) {
      for (const control of $(panel).querySelectorAll('input, select, button')) control.disabled = empty || (panel === 'settings-model-panel' && !m) || !editable || saving;
    }
    $('provider-delete').disabled = empty || !editable || saving;
    if (empty) {
      $('settings-provider-panel').hidden = true;
      $('settings-model-panel').hidden = true;
      renderDefaults();
      return;
    }
    $('settings-provider-panel').hidden = view !== 'provider';
    $('settings-model-panel').hidden = view !== 'model' || !m;
    $('settings-provider-id').value = p.id;
    $('settings-provider-name').value = p.name;
    $('settings-base-url').value = p.baseUrl;
    $('settings-key-env').value = p.apiKeyEnv || '';
    key.value = p.apiKey || '';
    bindTranslatedAttribute(key, 'placeholder', p.hasApiKey ? 'settings.storedKey' : 'settings.optionalKey');
    $('settings-clear-key').checked = p.apiKey === '';
    if (!m) { renderDefaults(); return; }
    $('settings-model-id').value = m.id;
    $('settings-model-name').value = m.name || m.id;
    $('settings-context').value = m.contextWindow ?? '';
    $('settings-auto-compact').value = String(m.autoCompact ?? '');
    $('settings-summary-limit').value = m.maxSummaryTokens ?? '';
    $('settings-reserve').value = m.reserveTokens ?? '';
    $('settings-keep').value = m.keepRecentTokens ?? '';
    $('settings-output').value = m.maxOutputTokens ?? '';
    $('settings-temperature').value = m.temperature ?? '';
    $('settings-effort').value = m.reasoningEffort || '';
    $('settings-token-param').value = m.tokenParameter || 'max_tokens';
    renderDefaults();
    $('provider-delete').disabled = !editable || saving;
    $('model-delete').disabled = !editable || saving;
  }
  function renderDefaults() {
    const entries = draft.providers.flatMap((p) => p.models.filter((m) => m.id.trim()).map((m) => [ref(p, m), `${p.name} / ${m.name || m.id}`]));
    if (!entries.some(([key]) => key === draft.defaultModel)) draft.defaultModel = entries[0]?.[0] ?? '';
    fillSelect('settings-default-model', entries, draft.defaultModel);
  }
  const newModel = (id = '') => ({ id, name: id, tokenParameter: 'max_tokens' });
  for (const id of ['settings-provider-id', 'settings-provider-name', 'settings-model-id', 'settings-model-name']) {
    $(id).addEventListener('change', () => { capture(); renderDefaults(); });
  }
  $('settings-default-open').addEventListener('click', () => {
    if (saving || !draft) return;
    leaveEditor(); view = 'default'; render();
  });
  $('settings-default-model').addEventListener('change', (e) => { capture(); draft.defaultModel = e.target.value; });
  $('provider-add').addEventListener('click', () => {
    leaveEditor(); let n = 1;
    while (draft.providers.some((p) => p.id === `provider-${n}`)) n++;
    draft.providers.push({ id: `provider-${n}`, name: `Provider ${n}`, api: 'openai-completions', baseUrl: 'https://api.openai.com/v1', models: [] });
    pi = draft.providers.length - 1; mi = 0; view = 'provider'; render();
  });
  $('provider-delete').addEventListener('click', () => {
    if (!draft.providers.length || !confirm(t('settings.confirmDelete'))) return;
    capture(); draft.providers.splice(pi, 1); pi = 0; mi = 0; view = 'provider'; render();
  });
  $('model-add').addEventListener('click', () => {
    capture();
    mi = provider().models.findIndex((m) => !m.id.trim());
    if (mi < 0) { provider().models.push(newModel()); mi = provider().models.length - 1; }
    view = 'model'; render(); $('settings-model-id').focus();
  });
  $('model-delete').addEventListener('click', () => {
    if (!model()) return;
    capture(); provider().models.splice(mi, 1); mi = 0;
    if (!provider().models.length) view = 'provider';
    render();
  });
  $('models-discover').addEventListener('click', async () => {
    if (!editable || saving || !draft || !validateDraft()) return;
    capture();
    saving = true; setHeaderBusy(true);
    const p = provider();
    for (const control of $('model-settings-form').elements) control.disabled = true;
    error.dataset.state = 'pending';
    bindTranslatedText(error, 'settings.fetching');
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
      bindRenderedText(error, () => (data.models.length
        ? t('settings.fetched', { total: data.models.length, added: merged.added, omitted: merged.omitted ? t('settings.omitted', { n: merged.omitted }) : '' })
        : t('settings.noModels')));
    } catch (err) {
      error.dataset.state = 'error';
      bindRenderedText(error, () => `${errorMessage(err)} ${t('settings.retry')}`);
    } finally {
      saving = false;
      for (const control of $('model-settings-form').elements) control.disabled = !editable && control.id !== 'skills-settings-open';
      setHeaderBusy(false);
      render();
    }
  });
  $('model-settings-open').addEventListener('click', async () => {
    if (isBusy()) return;
    const request = ++loadRequest;
    draft = undefined; error.dataset.state = ''; error.textContent = ''; save.disabled = true; setHeaderBusy(true); $('model-settings-close').disabled = false; dialog.showModal();
    for (const control of $('model-settings-form').elements) if (control.id !== 'model-settings-close') control.disabled = true;
    try {
      const config = await api('/api/model-settings');
      if (!dialog.open || request !== loadRequest) return;
      token = config.token; editable = config.editable;
      draft = { version: 2, providers: config.providers, defaultModel: config.defaultModel, compaction: config.compaction };
      $('settings-global-auto').checked = config.compaction?.autoCompact !== false;
      for (const [field, id] of globalFields) $(id).value = config.compaction?.[field] ?? '';
      pi = 0; mi = 0; view = 'provider';
      for (const control of $('model-settings-form').elements) if (control.id !== 'model-settings-close') control.disabled = !editable && control.id !== 'skills-settings-open';
      render();
      if (!editable) bindTranslatedText(error, 'settings.readOnly');
    } catch (err) { if (dialog.open && request === loadRequest) bindRenderedText(error, () => errorMessage(err)); }
    finally { if (request === loadRequest) setHeaderBusy(false); }
  });
  $('model-settings-close').addEventListener('click', () => { if (!saving) dialog.close(); });
  dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => { loadRequest++; key.value = ''; draft = undefined; });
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
    event.preventDefault(); if (!editable || saving || !draft || !validateDraft()) return;
    capture(); saving = true; setHeaderBusy(true);
    for (const control of $('model-settings-form').elements) control.disabled = true;
    error.textContent = '';
    try {
      await api('/api/model-settings', { method: 'PUT', headers: { 'x-long-settings-token': token }, body: JSON.stringify(draft) });
      await onSaved(); dialog.close();
    } catch (err) { error.dataset.state = 'error'; bindRenderedText(error, () => errorMessage(err)); }
    finally {
      saving = false;
      for (const control of $('model-settings-form').elements) control.disabled = !editable && control.id !== 'skills-settings-open';
      setHeaderBusy(false);
      if (draft) render();
    }
  });
}
