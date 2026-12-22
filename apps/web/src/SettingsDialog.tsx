import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { Box, ChevronRight, Layers, Search, SlidersHorizontal, X } from 'lucide-react';
import { getLocale, onLocaleChange, t } from '@long/shared/i18n';
import { errorMessage } from '@long/shared/error-locale';
import { api } from './api';
import { AppearanceSettings } from './AppearanceSettings';
import { ProviderIcon } from './providerIcons';
import { Input } from './components/ui/input';
import { Button } from './components/ui/button';
import { Switch } from './components/ui/switch';
import { Select } from './components/ui/select';
import { onOpenSettings } from './settingsBus';
import { mergeDiscoveredModels } from './shared/model-discovery.js';
import {
  defaultOptions,
  leaveEditor,
  modelAt,
  modelRef,
  navigationEntries,
  newModel,
  providerAt,
  retargetDefault,
  validateDraft,
  visiblePanel,
  type ModelDraft,
  type ModelEntry,
  type ProviderEntry,
  type SettingsView,
} from './settings/modelDraft';

export type SettingsDialogProps = {
  workspaceId: () => string | undefined;
  onSaved: () => void;
};

function useLocale(): string {
  return useSyncExternalStore(onLocaleChange, getLocale);
}

/* ------------------------------------------------------------------ model */

type ErrorSpec =
  | { kind: 'key'; key: string; options?: Record<string, unknown>; state?: 'pending' | 'success' | 'error' }
  | { kind: 'error'; error: unknown; retry?: boolean }
  | { kind: 'fetched'; total: number; added: number; omitted: number };

function useModelSettings({ onSaved, closeDialog }: { onSaved: () => void; closeDialog: () => void }) {
  const draftRef = useRef<ModelDraft | undefined>(undefined);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editable, setEditable] = useState(false);
  const [pi, setPi] = useState(0);
  const [mi, setMi] = useState(0);
  const [view, setView] = useState<SettingsView>('provider');
  const [error, setError] = useState<ErrorSpec | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const tokenRef = useRef('');
  const loadRequest = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);
  const modelIdRef = useRef<HTMLInputElement>(null);

  const draft = draftRef.current;
  const provider = providerAt(draft, pi);
  const model = modelAt(draft, pi, mi);

  const syncKeyFor = (index: number, source = draftRef.current) => {
    const next = providerAt(source, index);
    setApiKey(next?.apiKey ?? '');
    setClearKey(next?.apiKey === '');
  };

  function commitKey() {
    const current = providerAt(draftRef.current, pi);
    if (!current) return;
    if (clearKey) current.apiKey = '';
    else if (apiKey.trim()) current.apiKey = apiKey.trim();
  }

  const reset = useCallback(() => {
    loadRequest.current++;
    draftRef.current = undefined;
    setLoading(false);
    setSaving(false);
    setEditable(false);
    setPi(0);
    setMi(0);
    setView('provider');
    setError(null);
    setApiKey('');
    setClearKey(false);
    bump();
  }, []);

  const load = useCallback(async () => {
    const request = ++loadRequest.current;
    setLoading(true);
    setSaving(false);
    setError(null);
    draftRef.current = undefined;
    setPi(0);
    setMi(0);
    setView('provider');
    setApiKey('');
    setClearKey(false);
    bump();
    try {
      const config = await api<{ editable: boolean; token: string; providers: ProviderEntry[]; defaultModel: string; compaction?: ModelDraft['compaction'] }>('/api/model-settings');
      if (request !== loadRequest.current) return;
      tokenRef.current = config.token;
      setEditable(config.editable);
      draftRef.current = { version: 2, providers: config.providers, defaultModel: config.defaultModel, compaction: config.compaction };
      syncKeyFor(0);
      if (!config.editable) setError({ kind: 'key', key: 'settings.readOnly' });
    } catch (err) {
      if (request !== loadRequest.current) return;
      setError({ kind: 'error', error: err });
    } finally {
      if (request === loadRequest.current) {
        setLoading(false);
        bump();
      }
    }
  }, []);

  function validate(): boolean {
    const current = draftRef.current;
    if (!current) return false;
    const result = validateDraft(current);
    if (!result.ok) {
      setPi(result.pi);
      setMi(result.mi);
      setView('model');
      setError({ kind: 'key', key: 'settings.incomplete', state: 'error' });
      requestAnimationFrame(() => modelIdRef.current?.focus());
      return false;
    }
    return formRef.current?.reportValidity() ?? true;
  }

  async function save() {
    const current = draftRef.current;
    if (!editable || saving || !current || !validate()) return;
    commitKey();
    setSaving(true);
    setError(null);
    try {
      await api('/api/model-settings', { method: 'PUT', headers: { 'x-long-settings-token': tokenRef.current }, body: JSON.stringify(current) });
      await onSaved();
      closeDialog();
    } catch (err) {
      setError({ kind: 'error', error: err });
    } finally {
      setSaving(false);
      bump();
    }
  }

  async function discover() {
    const current = draftRef.current;
    if (!editable || saving || !current || !validate()) return;
    commitKey();
    setSaving(true);
    setError({ kind: 'key', key: 'settings.fetching', state: 'pending' });
    const active = providerAt(current, pi)!;
    try {
      await api('/api/model-settings', { method: 'PUT', headers: { 'x-long-settings-token': tokenRef.current }, body: JSON.stringify(current) });
      for (const item of current.providers) {
        if (item.apiKey !== undefined) item.hasApiKey = Boolean(item.apiKey);
        delete item.apiKey;
      }
      setApiKey('');
      setClearKey(false);
      await onSaved();
      const data = await api<{ models: string[] }>('/api/model-settings', { method: 'POST', headers: { 'x-long-settings-token': tokenRef.current }, body: JSON.stringify({ providerId: active.id }) });
      const merged = mergeDiscoveredModels(active, data.models);
      if (merged.selected >= 0) setMi(merged.selected);
      if (data.models.length) setError({ kind: 'fetched', total: data.models.length, added: merged.added, omitted: merged.omitted });
      else setError({ kind: 'key', key: 'settings.noModels', state: 'success' });
    } catch (err) {
      setError({ kind: 'error', error: err, retry: true });
    } finally {
      setSaving(false);
      bump();
    }
  }

  function updateProvider(field: 'id' | 'name' | 'baseUrl' | 'apiKeyEnv', value: string) {
    const current = draftRef.current;
    const active = providerAt(current, pi);
    if (!current || !active) return;
    const previous = model ? modelRef(active, model) : '';
    active[field] = value;
    if (model) retargetDefault(current, previous, modelRef(active, model));
    bump();
  }

  function updateModel(field: string, raw: string) {
    const current = draftRef.current;
    const active = providerAt(current, pi);
    const entry = modelAt(current, pi, mi);
    if (!current || !active || !entry) return;
    const previous = modelRef(active, entry);
    if (field === 'autoCompact') {
      if (raw === '') delete entry.autoCompact;
      else entry.autoCompact = raw === 'true';
    } else if (field === 'reasoningEffort') {
      if (raw) entry.reasoningEffort = raw;
      else delete entry.reasoningEffort;
    } else if (field === 'tokenParameter') {
      entry.tokenParameter = raw;
    } else if (['maxSummaryTokens', 'reserveTokens', 'keepRecentTokens', 'contextWindow', 'maxOutputTokens', 'temperature'].includes(field)) {
      if (raw === '') delete entry[field];
      else entry[field] = Number(raw);
    } else {
      entry[field] = raw;
      if (field === 'id' && !entry.name) entry.name = raw;
    }
    retargetDefault(current, previous, modelRef(active, entry));
    bump();
  }

  function updateCompaction(field: 'autoCompact' | 'maxSummaryTokens' | 'reserveTokens' | 'keepRecentTokens', value: string | boolean) {
    const current = draftRef.current;
    if (!current) return;
    const next = { ...(current.compaction ?? {}) };
    if (field === 'autoCompact') {
      if (value === true) delete next.autoCompact;
      else next.autoCompact = false;
    } else if (value === '') {
      delete next[field];
    } else {
      next[field] = Number(value);
    }
    current.compaction = next;
    bump();
  }

  function selectEntry(providerIndex: number, modelIndex: number | null) {
    if (saving) return;
    const current = draftRef.current;
    if (!current) return;
    commitKey();
    const target = modelIndex === null ? null : providerAt(current, providerIndex)?.models[modelIndex] ?? null;
    leaveEditor(current, pi, mi);
    const nextProvider = providerAt(current, providerIndex);
    setPi(providerIndex);
    setMi(target ? Math.max(0, nextProvider?.models.indexOf(target) ?? 0) : 0);
    setView(target && nextProvider?.models.includes(target) ? 'model' : 'provider');
    syncKeyFor(providerIndex);
    bump();
  }

  function addProvider() {
    const current = draftRef.current;
    if (!current || saving) return;
    commitKey();
    leaveEditor(current, pi, mi);
    let index = 1;
    while (current.providers.some((item) => item.id === `provider-${index}`)) index++;
    current.providers.push({ id: `provider-${index}`, name: `Provider ${index}`, api: 'openai-completions', baseUrl: 'https://api.openai.com/v1', models: [] });
    const last = current.providers.length - 1;
    setPi(last);
    setMi(0);
    setView('provider');
    syncKeyFor(last);
    bump();
  }

  function deleteProvider() {
    const current = draftRef.current;
    if (!current?.providers.length || saving) return;
    if (!confirm(t('settings.confirmDelete'))) return;
    commitKey();
    current.providers.splice(pi, 1);
    setPi(0);
    setMi(0);
    setView('provider');
    syncKeyFor(0);
    bump();
  }

  function addModel() {
    const current = draftRef.current;
    const active = providerAt(current, pi);
    if (!current || !active || saving) return;
    commitKey();
    let next = active.models.findIndex((item) => !item.id.trim());
    if (next < 0) {
      active.models.push(newModel());
      next = active.models.length - 1;
    }
    setMi(next);
    setView('model');
    bump();
    requestAnimationFrame(() => modelIdRef.current?.focus());
  }

  function deleteModel() {
    const current = draftRef.current;
    const active = providerAt(current, pi);
    if (!current || !active || !modelAt(current, pi, mi) || saving) return;
    commitKey();
    active.models.splice(mi, 1);
    setMi(0);
    if (!active.models.length) setView('provider');
    bump();
  }

  function openDefaults() {
    const current = draftRef.current;
    if (!current || saving) return;
    commitKey();
    leaveEditor(current, pi, mi);
    setView('default');
    bump();
  }

  const panels = visiblePanel(view, !!provider, !!model);
  const entries = navigationEntries(draft);
  const defaults = defaultOptions(draft);

  return {
    loading, saving, editable, error, setError,
    draft, provider, model, pi, mi, view, panels, entries, defaults,
    apiKey, setApiKey, clearKey, setClearKey,
    formRef, modelIdRef,
    load, reset, save, discover,
    updateProvider, updateModel, updateCompaction,
    selectEntry, addProvider, deleteProvider, addModel, deleteModel, openDefaults,
    setDefault: (value: string) => { const current = draftRef.current; if (!current) return; current.defaultModel = value; bump(); },
  };
}

type ModelSettingsApi = ReturnType<typeof useModelSettings>;

function ModelError({ spec, onRetry }: { spec: ErrorSpec | null; onRetry: () => void }) {
  useLocale();
  if (!spec) return null;
  if (spec.kind === 'key') return <>{t(spec.key, spec.options)}</>;
  if (spec.kind === 'fetched') {
    return <>{t('settings.fetched', { total: spec.total, added: spec.added, omitted: spec.omitted ? t('settings.omitted', { n: spec.omitted }) : '' })}</>;
  }
  return <>{errorMessage(spec.error)}{spec.retry ? <> {t('settings.retry')}</> : null}</>;
}

/* ----------------------------------------------------------------- skills */

type SkillInfo = { name: string; description?: string };
type SkillPackage = { source: string; names: string[]; revision: string; disabled: boolean };
type SkillsPayload = {
  skills: SkillInfo[]; packages: SkillPackage[]; disabled: string[]; token: string; root: string;
  issues?: Array<{ path: string } & Record<string, unknown>>;
  restrictedMode?: boolean; registryError?: boolean;
};
type SkillDetail = { name: string; path: string; description: string; content: string };
type SearchResult = { name: string; source: string; installs: number };
type MessageSpec =
  | { kind: 'key'; key: string; options?: Record<string, unknown>; failed?: boolean }
  | { kind: 'error'; cause: unknown; failed?: boolean }
  | { kind: 'plain'; text: string; failed?: boolean };

function useSkillsSettings({ workspaceId }: { workspaceId: () => string | undefined }) {
  const [scope, setScope] = useState('global');
  const [data, setData] = useState<SkillsPayload>();
  const [loadedRoute, setLoadedRoute] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillDetail>();
  // Packages start collapsed so a large installed collection stays scannable.
  // Only packages the user explicitly opens are kept in this set.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<'search' | 'repo'>('search');
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [message, setMessage] = useState<MessageSpec>({ kind: 'key', key: 'settings.trust' });
  const [listError, setListError] = useState<string | null>(null);

  const busyRef = useRef(false);
  const dataRef = useRef<SkillsPayload | undefined>(undefined);
  const selectedRef = useRef<string | null>(null);
  const loadedRouteRef = useRef('');
  const queryRef = useRef<HTMLInputElement>(null);
  const sourceRef = useRef<HTMLInputElement>(null);

  const route = useCallback((nextScope = scope) => '/api/skills?' + new URLSearchParams({ scope: nextScope, workspaceId: workspaceId() || '' }), [scope, workspaceId]);

  const showAdd = useCallback(() => {
    selectedRef.current = null;
    setSelected(null);
    setDetail(undefined);
  }, []);

  async function showDetail(name: string, activeData = dataRef.current) {
    if (!activeData) return;
    const payload = await api<SkillDetail>(route() + '&name=' + encodeURIComponent(name));
    selectedRef.current = name;
    setSelected(name);
    setDetail({ ...payload, name });
  }

  async function refresh(activeRoute = route()) {
    try {
      const next = await api<SkillsPayload>(activeRoute);
      if (!Array.isArray(next.skills) || !Array.isArray(next.packages) || !Array.isArray(next.disabled) || typeof next.token !== 'string') {
        throw new Error(t('settings.invalidResponse'));
      }
      dataRef.current = next;
      loadedRouteRef.current = activeRoute;
      setData(next);
      setLoadedRoute(activeRoute);
      setListError(null);
      if (selectedRef.current && next.skills.some((skill) => skill.name === selectedRef.current)) {
        await showDetail(selectedRef.current, next);
      } else {
        showAdd();
      }
    } catch (err) {
      dataRef.current = undefined;
      loadedRouteRef.current = '';
      setData(undefined);
      setLoadedRoute('');
      showAdd();
      setListError('settings.loadFailed');
      throw err;
    }
  }

  async function run(action: () => Promise<void>, messageKey = '') {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage({ kind: 'key', key: messageKey || 'settings.loading' });
    try {
      await action();
      setMessage({ kind: 'key', key: dataRef.current?.restrictedMode ? 'settings.restricted' : 'settings.trusted' });
    } catch (err) {
      setMessage({ kind: 'error', cause: err, failed: true });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function mutate(action: string, targetSource: string, name?: string) {
    const active = dataRef.current;
    if (!active || loadedRouteRef.current !== route()) throw new Error(t('settings.refreshFirst'));
    if (active.restrictedMode) throw new Error(t('settings.noManage'));
    if (action === 'install' && !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(targetSource)) throw new Error(t('settings.invalidRepo'));
    await api(route(), { method: 'POST', headers: { 'x-long-settings-token': active.token }, body: JSON.stringify({ action, source: targetSource, name }) });
    await refresh(route());
  }

  const openSkills = useCallback(() => {
    const activeRoute = route();
    void run(() => refresh(activeRoute));
  }, [route]);

  function changeScope(next: string) {
    setScope(next);
    selectedRef.current = null;
    setSelected(null);
    setDetail(undefined);
    setResults(null);
    // route() reads the scope state which updates next render; compute explicitly.
    const nextRoute = '/api/skills?' + new URLSearchParams({ scope: next, workspaceId: workspaceId() || '' });
    void run(() => refresh(nextRoute));
  }

  function toggleGroup(sourceKey: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(sourceKey)) next.delete(sourceKey);
      else next.add(sourceKey);
      return next;
    });
  }

  function installRepo() {
    const value = source.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value)) {
      setMessage({ kind: 'key', key: 'settings.repoFormat', failed: true });
      sourceRef.current?.focus();
      return;
    }
    void run(() => mutate('install', value), 'settings.installingPkg');
  }

  function searchSkills() {
    const value = query.trim();
    if (!value || value.length > 100) {
      setMessage({ kind: 'key', key: 'settings.querySize', failed: true });
      queryRef.current?.focus();
      return;
    }
    setResults(null);
    void run(async () => {
      const result = await api<{ skills: SearchResult[] }>('/api/skills?q=' + encodeURIComponent(value));
      if (!Array.isArray(result.skills)) throw new Error(t('settings.searchError'));
      setResults(result.skills);
    }, 'settings.searching');
  }

  const currentRoute = route();
  const unavailable = busy || !data || loadedRoute !== currentRoute || !!data.restrictedMode || !!data.registryError;

  return {
    scope, setScope: changeScope,
    data, busy, selected, detail, expanded, toggleGroup, listError,
    tab, setTab, query, setQuery, source, setSource, results, message, unavailable,
    queryRef, sourceRef,
    openSkills, refresh: () => run(() => refresh(route())), showAdd,
    showDetail: (name: string) => run(() => showDetail(name)),
    toggleSkill: () => { const active = dataRef.current; if (!active) return; void run(() => mutate(active.disabled.includes(selectedRef.current ?? '') ? 'enable' : 'disable', '', selectedRef.current ?? undefined)); },
    togglePackage: (pkg: SkillPackage) => void run(() => mutate(pkg.disabled ? 'enable-package' : 'disable-package', pkg.source)),
    updatePackage: (pkgSource: string) => void run(() => mutate('update', pkgSource), 'settings.updating'),
    removePackage: (pkgSource: string) => { if (confirm(t('settings.confirmRemove', { name: pkgSource }))) void run(() => mutate('remove', pkgSource)); },
    installRepo, searchSkills,
    installResult: (skill: SearchResult) => void run(async () => { await mutate('install', skill.source, skill.name); }, 'settings.installing'),
    setPanelTab: (next: 'search' | 'repo') => {
      setTab(next);
      requestAnimationFrame(() => (next === 'search' ? queryRef.current : sourceRef.current)?.focus());
    },
    report: (spec: MessageSpec) => setMessage(spec),
    routeKey: currentRoute,
  };
}

type SkillsApi = ReturnType<typeof useSkillsSettings>;

function SkillsPanel({ skills, hidden }: { skills: SkillsApi; hidden: boolean }) {
  useLocale();
  const { data, busy, selected, detail, expanded, unavailable } = skills;
  const scope = skills.scope;
  const addPanelRef = useRef<HTMLElement>(null);
  const detailPanelRef = useRef<HTMLElement>(null);
  const detailTitleRef = useRef<HTMLHeadingElement>(null);
  const [addRequest, setAddRequest] = useState(0);
  const list = data?.skills ?? [];
  const packages = data?.packages ?? [];
  const issues = data?.issues ?? [];
  // The add form lives below the installed list. Treat the button as a real
  // action even when the add panel is already the selected view: bring the
  // panel into the scrollport and put the caret in its active input.
  useEffect(() => {
    if (!addRequest) return;
    addPanelRef.current?.scrollIntoView({ block: 'start' });
    const input = skills.tab === 'search' ? skills.queryRef.current : skills.sourceRef.current;
    input?.focus({ preventScroll: true });
  }, [addRequest]);
  // Selecting a skill fetches its detail asynchronously; reveal the detail
  // once it is rendered instead of leaving the user on the list above it.
  useEffect(() => {
    if (selected === null) return;
    detailPanelRef.current?.scrollIntoView({ block: 'start' });
    detailTitleRef.current?.focus({ preventScroll: true });
  }, [selected]);
  const grouped = new Map<string, SkillInfo[]>();
  const local: SkillInfo[] = [];
  for (const skill of list) {
    const pkg = packages.find((item) => item.names.includes(skill.name));
    if (!pkg) local.push(skill);
    else {
      if (!grouped.has(pkg.source)) grouped.set(pkg.source, []);
      grouped.get(pkg.source)!.push(skill);
    }
  }
  const groupKey = (pkgSource: string) => `${skills.routeKey || ''}:${pkgSource}`;
  const isEnabled = (name: string) => {
    const pkg = packages.find((item) => item.names.includes(name));
    return !(pkg?.disabled || data?.disabled.includes(name));
  };

  return (
    <section id="skills-dialog" className="flex min-h-0 flex-1 flex-col bg-transparent" aria-label={t('settings.skillTab')} aria-busy={busy || undefined} hidden={hidden}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden px-8 py-6 max-[760px]:px-4 max-[760px]:py-[18px]">
        <aside className="flex flex-col gap-2 rounded-xl border border-border bg-background px-[18px] py-4 shadow-[0_1px_2px_rgb(0_0_0/3%)]">
          <label className="px-2 text-xs text-muted-foreground" htmlFor="skills-scope">{t('settings.scope')}</label>
          <Select id="skills-scope" value={scope} disabled={busy} onValueChange={(value) => skills.setScope(value)} options={[{ value: 'global', label: t('settings.global') }, { value: 'project', label: t('settings.project') }]} />
          <div className="mt-1.5 flex justify-between px-2 text-xs text-muted-foreground">{t('settings.installed')} <span id="skills-count">{list.length}</span></div>
          <Button id="skills-add" className="inline-flex h-9 w-auto flex-none items-center justify-center gap-1.5 self-start rounded-lg border border-border bg-transparent px-3.5 text-[13px] font-medium text-foreground hover:bg-muted disabled:opacity-50 [&[aria-current=true]]:bg-muted" type="button" disabled={busy} aria-current={selected === null ? 'true' : 'false'} aria-controls="skills-add-panel" onClick={() => { skills.showAdd(); setAddRequest((count) => count + 1); }}>
            {t('settings.add')}
          </Button>
          <div id="skills-list" className="min-w-0 text-[13px] leading-relaxed text-muted-foreground">
            {packages.map((pkg) => {
              const key = `${skills.routeKey}:${pkg.source}`;
              const isExpanded = expanded.has(key);
              const groupId = `skills-group-${key.replace(/[^a-z0-9]/gi, '-')}`;
              const enabled = pkg.names.filter((name) => !data?.disabled.includes(name)).length;
              return (
                <section className="skills-group mb-2 min-w-0 px-0.5 py-2" key={pkg.source}>
                  <div className="skills-group-header flex items-center gap-2">
                    <Button
                      type="button"
                      className="skills-group-heading relative min-w-0 flex-1 justify-start border-0 bg-transparent pl-4 text-left text-foreground before:absolute before:left-0 before:top-0 before:text-muted-foreground before:content-['▸'] [&[aria-expanded=true]::before]:content-['▾'] hover:bg-muted"
                      aria-expanded={isExpanded}
                      aria-controls={groupId}
                      title={pkg.source}
                      disabled={busy}
                      onClick={() => skills.toggleGroup(key)}
                    >
                      <strong>{pkg.source.split('/').at(-1)}</strong>
                      <span className="skills-group-source block min-w-0 truncate text-xs font-normal text-muted-foreground">{pkg.source}</span>
                    </Button>
                    <Switch
                      className="skills-group-switch flex-none"
                      aria-label={t(pkg.disabled ? 'settings.enableNamedPkg' : 'settings.disableNamedPkg', { name: pkg.source })}
                      title={t(pkg.disabled ? 'settings.enablePkg' : 'settings.disablePkg')}
                      data-mutation="true"
                      checked={!pkg.disabled}
                      disabled={unavailable}
                      onCheckedChange={() => skills.togglePackage(pkg)}
                    />
                  </div>
                  <p className="skills-group-status mb-2 ml-4 mt-1 text-xs text-muted-foreground">
                    {pkg.disabled
                      ? t('settings.disabledPkg')
                      : t('settings.enabledCount', { enabled, total: pkg.names.length })}
                  </p>
                  <div className="skills-group-items pl-2" id={groupId} hidden={!isExpanded}>
                    {(grouped.get(pkg.source) ?? []).map((skill) => (
                      <SkillRow key={skill.name} skill={skill} skills={skills} selected={selected} enabled={isEnabled(skill.name)} />
                    ))}
                  </div>
                </section>
              );
            })}
            {local.length > 0 && (
              <section className="skills-group mb-2 min-w-0 px-0.5 py-2">
                <p className="skills-group-status mb-2 ml-4 mt-1 text-xs text-muted-foreground">{t('settings.local')}</p>
                {local.map((skill) => (
                  <SkillRow key={skill.name} skill={skill} skills={skills} selected={selected} enabled={isEnabled(skill.name)} />
                ))}
              </section>
            )}
            {!list.length && <p className="px-2 py-2.5 text-[13px] leading-relaxed text-muted-foreground">{t(skills.listError ?? 'settings.noSkills')}</p>}
            {issues.map((issue, index) => (
              <p className="px-2 py-2.5 text-[13px] leading-relaxed text-muted-foreground" key={index}>{issue.path}: {errorMessage(issue)}</p>
            ))}
            {issues.length > 0 && packages.map((pkg) => (
              <Button
                type="button"
                className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-transparent px-2.5 text-[13px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
                key={`remove-${pkg.source}`}
                data-mutation="true"
                disabled={busy || !!data?.restrictedMode}
                onClick={() => skills.removePackage(pkg.source)}
              >
                {t('settings.removeNamed', { name: pkg.source })}
              </Button>
            ))}
          </div>
        </aside>
        <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-visible">
          <section id="skills-add-panel" ref={addPanelRef} className="rounded-xl border border-border/75 bg-background px-6 py-5 shadow-[0_1px_2px_rgb(0_0_0/3%)] max-[760px]:p-4" hidden={selected !== null}>
            <div className="flex items-center justify-between gap-3"><h3>{t('settings.addTitle')}</h3><a href="https://skills.sh" target="_blank" rel="noreferrer">skills.sh ↗</a></div>
            <p id="skills-root" className="my-2 font-mono text-[11px] leading-normal text-muted-foreground [overflow-wrap:anywhere]">{data?.root ?? ''}</p>
            <div className="mb-4 flex gap-1" role="group" aria-label={t('settings.method')}>
              <Button id="skills-search-tab" className="rounded-md border border-transparent bg-transparent px-2 py-2 text-[13px] text-muted-foreground hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground disabled:opacity-50" type="button" aria-pressed={skills.tab === 'search'} disabled={busy} onClick={() => skills.setPanelTab('search')}>{t('settings.searchSkills')}</Button>
              <Button id="skills-repo-tab" className="rounded-md border border-transparent bg-transparent px-2 py-2 text-[13px] text-muted-foreground hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground disabled:opacity-50" type="button" aria-pressed={skills.tab === 'repo'} disabled={busy} onClick={() => skills.setPanelTab('repo')}>{t('settings.github')}</Button>
            </div>
            <div id="skills-search-panel" hidden={skills.tab !== 'search'}>
              <form id="skills-search-form" className="mb-4 flex gap-2 max-[600px]:flex-wrap" onSubmit={(event) => { event.preventDefault(); skills.searchSkills(); }}>
                <Input ref={skills.queryRef} className="h-[38px] min-w-0 flex-1 rounded-lg border border-border bg-muted/40 px-3 text-[15px] md:text-[15px] text-foreground outline-none disabled:opacity-50 max-[600px]:basis-full" id="skills-query" aria-label={t('settings.searchSkills')} placeholder={t('settings.query')} value={skills.query} disabled={busy} onChange={(event) => skills.setQuery(event.target.value)} />
                <Button id="skills-search" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-transparent bg-primary px-3 text-[13px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50" type="submit" disabled={busy || !skills.query.trim()}>{t('settings.search')}</Button>
              </form>
              <div id="skills-results">
                {skills.results === null
                  ? <p className="px-2 py-2.5 text-[13px] leading-relaxed text-muted-foreground">{t('settings.searchHelp')}</p>
                  : skills.results.length === 0
                    ? <p className="px-2 py-2.5 text-[13px] leading-relaxed text-muted-foreground">{t('settings.noResults')}</p>
                    : skills.results.map((skill) => {
                      const installed = !!data?.packages.some((pkg) => pkg.source === skill.source && pkg.names.includes(skill.name));
                      return (
                        <div className="flex items-center gap-4 border-b border-border py-4 max-[600px]:gap-2" key={`${skill.source}/${skill.name}`}>
                          <div>
                            <strong>{skill.name}</strong>
                            <p>{t('settings.installCount', { name: skill.source, count: skill.installs })}</p>
                          </div>
                          <Button
                            type="button"
                            className="inline-flex h-8 min-w-14 flex-none items-center justify-center gap-1.5 rounded-md border border-border bg-transparent px-2.5 text-[13px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
                            data-install-source={skill.source}
                            data-install-name={skill.name}
                            disabled={unavailable || installed}
                            onClick={() => skills.installResult(skill)}
                          >
                            {t(installed ? 'settings.installed' : 'settings.install')}
                          </Button>
                        </div>
                      );
                    })}
              </div>
            </div>
            <div id="skills-repo-panel" hidden={skills.tab !== 'repo'}>
              <form id="skills-install-form" className="mb-4 flex gap-2 max-[600px]:flex-wrap" onSubmit={(event) => { event.preventDefault(); skills.installRepo(); }}>
                <Input ref={skills.sourceRef} className="h-[38px] min-w-0 flex-1 rounded-lg border border-border bg-muted/40 px-3 text-[15px] md:text-[15px] text-foreground outline-none disabled:opacity-50 max-[600px]:basis-full" id="skills-source" aria-label={t('settings.repository')} placeholder="owner/repository" value={skills.source} disabled={busy} onChange={(event) => skills.setSource(event.target.value)} />
                <Button id="skills-install" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-transparent bg-primary px-3 text-[13px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50" type="submit" disabled={unavailable || !skills.source.trim()}>{t('settings.installAll')}</Button>
              </form>
              <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">{t('settings.repoHelp')}</p>
            </div>
          </section>
          <section id="skills-detail-panel" ref={detailPanelRef} className="rounded-xl border border-border/75 bg-background px-6 py-5 shadow-[0_1px_2px_rgb(0_0_0/3%)] max-[760px]:p-4" hidden={selected === null}>
            <div className="flex items-center justify-between gap-3">
              <h3 id="skills-detail-title" ref={detailTitleRef} tabIndex={-1} className="m-0 min-w-0 text-base font-semibold outline-none [overflow-wrap:anywhere]">{detail?.name ?? ''}</h3>
              <Button id="skills-toggle" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-transparent px-2.5 text-[13px] font-medium text-foreground hover:bg-muted disabled:opacity-50" type="button" disabled={unavailable || !selected} onClick={skills.toggleSkill}>
                {t(data?.disabled.includes(selected ?? '') ? 'settings.enableSkill' : 'settings.disableSkill')}
              </Button>
            </div>
            <p id="skills-detail-source" className="my-2 font-mono text-[11px] leading-normal text-muted-foreground [overflow-wrap:anywhere]">{detail?.path ?? ''}</p>
            <p id="skills-detail-description" className="m-0 text-[13px] leading-relaxed text-muted-foreground">{detail?.description ?? ''}</p>
            <pre id="skills-content" className="my-6 whitespace-pre-wrap font-mono text-xs leading-[1.7] text-foreground [overflow-wrap:anywhere]">{detail?.content ?? ''}</pre>
            <div id="skills-packages" className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-xs text-muted-foreground empty:hidden">
              {(() => {
                const pkg = selected ? packages.find((item) => item.names.includes(selected)) : undefined;
                if (!pkg) return null;
                return (
                  <>
                    <span className="min-w-0 [overflow-wrap:anywhere]">{t(pkg.disabled ? 'settings.packageInactive' : 'settings.packageRevision', { name: pkg.source, revision: pkg.revision.slice(0, 8) })}</span>
                    <div className="ml-auto flex flex-wrap items-center gap-2">
                      <Button type="button" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-transparent px-2.5 text-[13px] font-medium text-foreground hover:bg-muted disabled:opacity-50" data-mutation="true" disabled={unavailable} onClick={() => skills.updatePackage(pkg.source)}>{t('settings.update')}</Button>
                      <Button type="button" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-transparent px-2.5 text-[13px] font-medium text-foreground hover:bg-muted disabled:opacity-50" data-mutation="true" disabled={unavailable} onClick={() => skills.removePackage(pkg.source)}>{t('settings.removePkg')}</Button>
                    </div>
                  </>
                );
              })()}
            </div>
          </section>
        </main>
      </div>
      <footer className="flex h-16 flex-none items-center justify-between gap-4 border-t border-border/80 bg-transparent px-8 max-[760px]:px-4">
        <p id="skills-message" className="m-0 max-h-[42px] overflow-auto text-[13px] leading-normal text-muted-foreground [overflow-wrap:anywhere] data-[state=error]:text-destructive" role="status" aria-live="polite" data-state={skills.message.failed ? 'error' : undefined}>
          {skills.message.kind === 'key'
            ? t(skills.message.key, skills.message.options)
            : skills.message.kind === 'plain'
              ? skills.message.text
              : (errorMessage(skills.message.cause) || t('settings.failed'))}
        </p>
        <Button id="skills-refresh" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-transparent px-2.5 text-[13px] font-medium text-foreground hover:bg-muted disabled:opacity-50" type="button" disabled={busy} onClick={() => skills.refresh()}>{t('settings.refresh')}</Button>
      </footer>
    </section>
  );
}

function SkillRow({ skill, skills, selected, enabled }: { skill: SkillInfo; skills: SkillsApi; selected: string | null; enabled: boolean }) {
  const pkg = skills.data?.packages.find((item) => item.names.includes(skill.name));
  const title = t(pkg?.disabled ? 'settings.namedPkgOff' : !enabled ? 'settings.namedOff' : 'settings.namedOn', { name: skill.name });
  return (
    <Button
      type="button"
      className="skills-list-item relative block h-auto w-full overflow-hidden text-ellipsis whitespace-nowrap rounded-lg border-0 bg-transparent px-2 py-[9px] text-left text-[13px] font-normal text-muted-foreground before:mr-2 before:inline-block before:size-1.5 before:rounded-full before:bg-muted hover:bg-muted hover:text-foreground data-[enabled=true]:before:bg-primary [&[aria-current=true]]:bg-muted [&[aria-current=true]]:font-medium [&[aria-current=true]]:text-foreground"
      aria-current={selected === skill.name ? 'true' : 'false'}
      data-enabled={String(enabled)}
      title={title}
      disabled={skills.busy}
      onClick={() => skills.showDetail(skill.name)}
    >
      {skill.name}
    </Button>
  );
}

/* -------------------------------------------------------------- dialog */

export function SettingsDialog(props: SettingsDialogProps) {
  useLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'general' | 'models' | 'skills'>('general');
  const [query, setQuery] = useState('');
  const [expandedProviders, setExpandedProviders] = useState<Set<ProviderEntry>>(new Set());
  const railRef = useRef<HTMLElement>(null);

  const closeDialog = useCallback(() => setOpen(false), []);
  const model = useModelSettings({ onSaved: props.onSaved, closeDialog });
  const skills = useSkillsSettings({ workspaceId: props.workspaceId });

  const skillsPanel: SkillsApi = skills;
  const blocking = model.saving || skills.busy;
  const ensureModelLoaded = useCallback(() => {
    if (!model.draft && !model.loading) void model.load();
  }, [model.draft, model.loading, model.load]);

  const openModels = useCallback(() => {
    setTab('models');
    setOpen(true);
    setExpandedProviders(new Set());
    void model.load();
    railRef.current?.scrollTo({ top: 0 });
  }, [model.load]);

  const openGeneral = useCallback(() => {
    setTab('general');
    setOpen(true);
    ensureModelLoaded();
    railRef.current?.scrollTo({ top: 0 });
  }, [ensureModelLoaded]);

  const openSkills = useCallback(() => {
    setTab('skills');
    setOpen(true);
    ensureModelLoaded();
    skills.openSkills();
    railRef.current?.scrollTo({ top: 0 });
  }, [ensureModelLoaded, skills.openSkills]);

  // The sidebar "设置" button, skills shortcut and model picker open the dialog through the bus.
  useEffect(() => onOpenSettings((tab) => {
    if (tab === 'skills') openSkills();
    else if (tab === 'general') openGeneral();
    else openModels();
  }), [openModels, openSkills, openGeneral]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    if (open && !dialog.open) {
      try { dialog.showModal(); } catch { /* already open */ }
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  function handleClose() {
    setOpen(false);
    model.reset();
    setExpandedProviders(new Set());
  }

  function toggleProvider(provider: ProviderEntry) {
    setExpandedProviders((previous) => {
      const next = new Set(previous);
      if (next.has(provider)) next.delete(provider);
      else next.add(provider);
      return next;
    });
  }

  function revealProvider(provider: ProviderEntry | undefined) {
    if (!provider) return;
    setExpandedProviders((previous) => previous.has(provider) ? previous : new Set(previous).add(provider));
  }

  const q = query.trim().toLowerCase();
  const match = (text: string) => !q || text.toLowerCase().includes(q);
  const providerMatches = (provider: ProviderEntry) => {
    if (match(provider.name || provider.id)) return true;
    return provider.models.some((entry) => match(entry.name || entry.id || t('settings.missingId')));
  };

  const errorSpec = model.error;
  const disabledBase = !model.editable || model.saving || model.loading;
  const railBusy = model.loading || model.saving;
  const globalAuto = model.draft?.compaction?.autoCompact !== false;
  const globalField = (field: 'maxSummaryTokens' | 'reserveTokens' | 'keepRecentTokens') => model.draft?.compaction?.[field] ?? '';

  return (
    <dialog
      id="model-settings-dialog"
      ref={dialogRef}
      className="m-auto w-[min(940px,calc(100vw-32px))] flex-row overflow-hidden rounded-xl border border-border bg-muted p-0 shadow-[var(--shadow)] backdrop:bg-black/35 open:flex [&[open]]:h-[min(660px,calc(100dvh-40px))]"
      aria-labelledby="model-settings-title"
      onCancel={(event) => { if (blocking) event.preventDefault(); else setOpen(false); }}
      onClose={handleClose}
    >
      <h2 id="model-settings-title" className="sr-only">{t('nav.settings')}</h2>
      <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-row max-[600px]:flex-col">
        <aside className="settings-rail flex w-[240px] flex-none flex-col overflow-x-hidden overflow-y-auto border-r border-border bg-[color-mix(in_srgb,var(--text)_2.5%,var(--surface))] px-2.5 py-3 [scrollbar-width:thin] max-[760px]:w-[200px] max-[600px]:max-h-[42%] max-[600px]:w-full max-[600px]:border-b max-[600px]:border-r-0 max-[600px]:border-border max-[600px]:py-2 max-[340px]:max-h-[31%]" aria-label={t('settings.categories')} ref={railRef}>
          <div className="settings-rail-head mb-2 flex h-8 flex-none items-center justify-between pl-2 pr-0.5">
            <span className="text-sm font-semibold text-foreground">{t('nav.settings')}</span>
            <Button
              id="model-settings-close"
              className="settings-close grid size-7 place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              type="button"
              aria-label={t('settings.close')}
              disabled={model.saving || skills.busy}
              onClick={() => setOpen(false)}
            >
              <X size={16} aria-hidden />
            </Button>
          </div>
          <label className="settings-rail-search mb-2 flex h-9 w-full flex-none items-center gap-2 rounded-lg border border-border bg-background px-2 text-muted-foreground transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20">
            <Search size={16} aria-hidden />
            <Input
              className="min-w-0 flex-1 border-0 bg-transparent p-0 text-sm leading-5 text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-transparent focus-visible:ring-0"
              id="settings-search"
              type="search"
              placeholder={t('settings.searchSettings')}
              aria-label={t('settings.searchSettings')}
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="mt-3.5 flex-none" hidden={!!q && !match(t('settings.general'))}>
            <div className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">{t('nav.settings')}</div>
            <Button
              id="settings-general-tab"
              type="button"
              className="rail-item flex h-9 w-full items-center justify-start gap-2 rounded-md border-0 bg-transparent px-2 text-left text-sm font-normal text-foreground hover:bg-muted [&[aria-current=page]]:bg-muted [&[aria-current=page]]:font-medium"
              aria-current={tab === 'general' ? 'page' : 'false'}
              disabled={railBusy || skills.busy}
              onClick={openGeneral}
            >
              <SlidersHorizontal size={16} aria-hidden />
              <span>{t('settings.general')}</span>
            </Button>
          </div>
          <div className="rail-group-models mt-3.5 flex min-h-[204px] flex-1 flex-col max-[600px]:flex-none" hidden={!!q && !match(t('settings.models')) && !model.draft?.providers.some(providerMatches)}>
            <div className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">{t('settings.models')}</div>
            <Button
              id="settings-default-open"
              className="settings-provider-entry mt-0.5 flex h-9 w-full items-center justify-start gap-2 overflow-hidden text-ellipsis whitespace-nowrap rounded-md border-0 bg-transparent px-2 text-left text-[13px] font-normal text-foreground hover:bg-muted [&[aria-current=true]]:bg-muted [&[aria-current=true]]:font-medium"
              type="button"
              aria-current={tab === 'models' && model.view === 'default' ? 'true' : undefined}
              disabled={railBusy || skills.busy || !model.editable}
              hidden={!!q && !match(t('settings.defaultModel'))}
              onClick={() => { setTab('models'); model.openDefaults(); }}
            >
              <Box className="rail-ic size-[18px] shrink-0" aria-hidden="true" />
              {t('settings.defaultModel')}
            </Button>
            <div id="settings-provider-list" className="mt-0.5 min-h-[112px] flex-1 overflow-y-auto [scrollbar-width:thin] max-[600px]:max-h-[132px] max-[600px]:flex-none">
              {model.entries.filter((entry) => entry.modelIndex === null).map((entry) => {
                if (q && !providerMatches(entry.provider)) return null;
                const selected = tab === 'models' && model.view === 'provider' && model.pi === entry.providerIndex;
                const providerOpen = !!q || expandedProviders.has(entry.provider);
                const listId = `settings-provider-models-${entry.providerIndex}`;
                const disclosureLabel = t(providerOpen ? 'settings.collapseProviderModels' : 'settings.expandProviderModels', { name: entry.title });
                return (
                  <div className="settings-provider-group" key={entry.key}>
                    <div className="mt-0.5 flex items-center gap-0.5">
                      <Button
                        type="button"
                        className="settings-provider-entry flex h-9 min-w-0 flex-1 items-center justify-start gap-2 overflow-hidden text-ellipsis whitespace-nowrap rounded-md border-0 bg-transparent px-2 text-left text-[13px] font-normal text-foreground hover:bg-muted [&[aria-current=true]]:bg-muted [&[aria-current=true]]:font-medium"
                        title={entry.title}
                        aria-current={selected ? 'true' : undefined}
                        disabled={railBusy || !model.editable}
                        onClick={() => { setTab('models'); model.selectEntry(entry.providerIndex, null); }}
                      >
                        <ProviderIcon modelKey={`${entry.provider.id} ${entry.provider.name ?? ''} ${entry.provider.models.map((item) => item.id).join(' ')}`} className="rail-ic size-[18px] shrink-0" />
                        <span className="min-w-0 truncate">{entry.title}</span>
                      </Button>
                      <Button
                        type="button"
                        className="settings-provider-toggle grid size-7 flex-none place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                        aria-label={disclosureLabel}
                        aria-expanded={providerOpen}
                        aria-controls={listId}
                        title={disclosureLabel}
                        disabled={!!q || railBusy || !model.editable}
                        onClick={() => toggleProvider(entry.provider)}
                      >
                        <ChevronRight size={15} aria-hidden className={`transition-transform ${providerOpen ? 'rotate-90' : ''}`} />
                      </Button>
                    </div>
                    <div id={listId} className="settings-provider-models" hidden={!providerOpen}>
                      {entry.provider.models.map((item, modelIndex) => {
                        const modelSelected = tab === 'models' && model.view === 'model' && model.pi === entry.providerIndex && model.mi === modelIndex;
                        const modelName = item.name || item.id || t('settings.missingId');
                        return (
                          <Button
                            key={`m:${entry.providerIndex}:${modelIndex}:${item.id}`}
                            type="button"
                            className="settings-model-entry flex h-8 w-full items-center justify-start overflow-hidden text-ellipsis whitespace-nowrap rounded-md border-0 bg-transparent pl-[26px] pr-2 text-left text-xs font-normal text-muted-foreground hover:bg-muted hover:text-foreground [&[aria-current=true]]:bg-muted [&[aria-current=true]]:font-medium [&[aria-current=true]]:text-foreground"
                            title={modelName}
                            aria-current={modelSelected ? 'true' : undefined}
                            disabled={railBusy || !model.editable}
                            onClick={() => { setTab('models'); model.selectEntry(entry.providerIndex, modelIndex); }}
                          >
                            {modelName}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            <Button
              id="provider-add"
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-transparent px-2.5 text-[13px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
              type="button"
              disabled={railBusy || !model.editable}
              hidden={!!q && !match(t('settings.addProvider'))}
              onClick={() => { setTab('models'); model.addProvider(); }}
            >
              {t('settings.addProvider')}
            </Button>
          </div>
          <div className="mt-3.5 flex-none" hidden={!!q && !match(t('settings.skills'))}>
            <div className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">{t('settings.functions')}</div>
            <Button
              id="skills-settings-open"
              type="button"
              className="rail-item flex h-9 w-full items-center justify-start gap-2 rounded-md border-0 bg-transparent px-2 text-left text-sm font-normal text-foreground hover:bg-muted [&[aria-current=page]]:bg-muted [&[aria-current=page]]:font-medium"
              aria-current={tab === 'skills' ? 'page' : 'false'}
              disabled={skills.busy}
              onClick={openSkills}
            >
              <Layers size={16} aria-hidden />
              <span>{t('settings.skills')}</span>
            </Button>
          </div>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-transparent">
          <section id="settings-general-panel" className="flex min-h-0 flex-1 flex-col" aria-label={t('settings.generalTab')} hidden={tab !== 'general'}>
            <AppearanceSettings />
          </section>
          <SkillsPanel skills={skillsPanel} hidden={tab !== 'skills'} />
          <form
            id="model-settings-form"
            className="model-settings-form flex min-h-0 flex-1 flex-col bg-transparent"
            ref={model.formRef}
            hidden={tab !== 'models'}
            onSubmit={(event) => { event.preventDefault(); void model.save(); }}
          >
            <div className="grid min-h-0 flex-1 content-start gap-4 overflow-auto bg-transparent px-8 pb-6 pt-7 max-[760px]:px-3.5 max-[760px]:pb-[18px] max-[760px]:pt-1">
              <div className="grid max-w-[700px] grid-cols-1 items-start gap-4">
                <p id="settings-empty" className="m-0 text-[13px] leading-relaxed text-muted-foreground" hidden={!model.panels.empty}>{t('settings.empty')}</p>
                <section id="settings-provider-panel" className="grid gap-4 rounded-xl border border-border/75 bg-background px-6 py-5 shadow-[0_1px_2px_rgb(0_0_0/3%)] max-[760px]:p-4" hidden={!model.panels.provider}>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
                    <div><h3 className="m-0 text-base font-semibold">{t('settings.connection')}</h3><p className="mb-0 mt-0.5 text-[13px] text-muted-foreground">{t('settings.connectionHelp')}</p></div>
                    <Button id="provider-delete" className="settings-delete inline-flex h-8 flex-none items-center justify-center rounded-lg border border-destructive/45 bg-transparent px-2.5 text-[13px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50" type="button" disabled={disabledBase || !model.provider} onClick={() => model.deleteProvider()}>{t('settings.deleteProvider')}</Button>
                  </div>
                  <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.displayName')}
                    <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-provider-name" required disabled={disabledBase || !model.provider} value={model.provider?.name ?? ''} onChange={(event) => model.updateProvider('name', event.target.value)} />
                  </label>
                  <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.endpoint')}
                    <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-base-url" type="url" required placeholder="https://api.openai.com/v1" spellCheck={false} disabled={disabledBase || !model.provider} value={model.provider?.baseUrl ?? ''} onChange={(event) => model.updateProvider('baseUrl', event.target.value)} />
                  </label>
                  <label className="grid gap-2 text-[15px] md:text-[15px]">API Key
                    <Input
                      id="settings-api-key"
                      type="password"
                      autoComplete="new-password"
                      placeholder={t(model.provider?.hasApiKey ? 'settings.storedKey' : 'settings.optionalKey')}
                      disabled={disabledBase || !model.provider}
                      value={model.apiKey}
                      onChange={(event) => model.setApiKey(event.target.value)}
                    />
                  </label>
                  <details className="mt-1 rounded-[10px] border border-border bg-background px-3 text-[13px] text-muted-foreground">
                    <summary className="cursor-pointer py-2.5">{t('settings.advanced')}</summary>
                    <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.envKey')}
                      <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-key-env" placeholder={t('settings.envExample')} spellCheck={false} disabled={disabledBase || !model.provider} value={model.provider?.apiKeyEnv ?? ''} onChange={(event) => model.updateProvider('apiKeyEnv', event.target.value)} />
                    </label>
                    <label className="flex items-center gap-2">{t('settings.clearKey')}
                      <Switch id="settings-clear-key" disabled={disabledBase || !model.provider} checked={model.clearKey} onCheckedChange={(checked) => model.setClearKey(checked)} />
                    </label>
                    <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.providerId')}
                      <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-provider-id" required pattern="[A-Za-z0-9_-]+" disabled={disabledBase || !model.provider} value={model.provider?.id ?? ''} onChange={(event) => model.updateProvider('id', event.target.value)} />
                    </label>
                  </details>
                  <div className="flex flex-wrap gap-2 border-t border-border pt-4">
                    <Button id="model-add" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-transparent px-2.5 text-[13px] font-medium text-foreground hover:bg-muted disabled:opacity-50" type="button" disabled={disabledBase || !model.provider} onClick={() => { revealProvider(model.provider); model.addModel(); }}>{t('settings.addModel')}</Button>
                    <Button id="models-discover" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-transparent px-2.5 text-[13px] font-medium text-foreground hover:bg-muted disabled:opacity-50" type="button" disabled={disabledBase || !model.provider} onClick={() => { revealProvider(model.provider); void model.discover(); }}>{t('settings.discover')}</Button>
                  </div>
                  <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">{t('settings.discoverHelp')}</p>
                </section>
                <section id="settings-model-panel" className="grid gap-4 rounded-xl border border-border/75 bg-background px-6 py-5 shadow-[0_1px_2px_rgb(0_0_0/3%)] max-[760px]:p-4" hidden={!model.panels.model}>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
                    <div><h3 className="m-0 text-base font-semibold">{t('settings.models')}</h3><p className="mb-0 mt-0.5 text-[13px] text-muted-foreground">{t('settings.modelHelp')}</p></div>
                  </div>
                  <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.modelId')}
                    <Input ref={model.modelIdRef} className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-model-id" required placeholder={t('settings.modelPlaceholder')} spellCheck={false} disabled={disabledBase || !model.model} value={model.model?.id ?? ''} onChange={(event) => model.updateModel('id', event.target.value)} />
                  </label>
                  <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.modelName')}
                    <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-model-name" disabled={disabledBase || !model.model} value={model.model?.name || model.model?.id || ''} onChange={(event) => model.updateModel('name', event.target.value)} />
                  </label>
                  <details className="mt-1 rounded-[10px] border border-border bg-background px-3 text-[13px] text-muted-foreground">
                    <summary className="cursor-pointer py-2.5">{t('settings.advancedModel')}</summary>
                    <div className="grid grid-cols-2 gap-3 max-[540px]:grid-cols-1">
                      <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.context')}
                        <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-context" type="number" min={1} placeholder={t('settings.unspecified')} disabled={disabledBase || !model.model} value={model.model?.contextWindow ?? ''} onChange={(event) => model.updateModel('contextWindow', event.target.value)} />
                      </label>
                      <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.autoCompact')}
                        <Select id="settings-auto-compact" disabled={disabledBase || !model.model} value={String(model.model?.autoCompact ?? '')} onValueChange={(value) => model.updateModel('autoCompact', value)} options={[{ value: '', label: t('settings.inheritCompact') }, { value: 'true', label: t('settings.compactOn') }, { value: 'false', label: t('settings.compactOff') }]} />
                      </label>
                      <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.maxSummaryTokens')}
                        <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-summary-limit" type="number" min={1} placeholder={t('settings.defaultValue')} disabled={disabledBase || !model.model} value={model.model?.maxSummaryTokens ?? ''} onChange={(event) => model.updateModel('maxSummaryTokens', event.target.value)} />
                      </label>
                      <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.reserveTokens')}
                        <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-reserve" type="number" min={1} placeholder={t('settings.defaultValue')} disabled={disabledBase || !model.model} value={model.model?.reserveTokens ?? ''} onChange={(event) => model.updateModel('reserveTokens', event.target.value)} />
                      </label>
                      <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.keepRecentTokens')}
                        <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-keep" type="number" min={1} placeholder={t('settings.defaultValue')} disabled={disabledBase || !model.model} value={model.model?.keepRecentTokens ?? ''} onChange={(event) => model.updateModel('keepRecentTokens', event.target.value)} />
                      </label>
                      <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.maxTokens')}
                        <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-output" type="number" min={1} placeholder={t('settings.defaultValue')} disabled={disabledBase || !model.model} value={model.model?.maxOutputTokens ?? ''} onChange={(event) => model.updateModel('maxOutputTokens', event.target.value)} />
                      </label>
                      <label className="grid gap-2 text-[15px] md:text-[15px]">Temperature
                        <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-temperature" type="number" min={0} max={2} step="0.05" placeholder={t('settings.omit')} disabled={disabledBase || !model.model} value={model.model?.temperature ?? ''} onChange={(event) => model.updateModel('temperature', event.target.value)} />
                      </label>
                      <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.effort')}
                        <Select id="settings-effort" disabled={disabledBase || !model.model} value={model.model?.reasoningEffort ?? ''} onValueChange={(value) => model.updateModel('reasoningEffort', value)} options={[{ value: '', label: t('settings.omit') }, { value: 'low', label: 'low' }, { value: 'medium', label: 'medium' }, { value: 'high', label: 'high' }]} />
                      </label>
                    </div>
                    <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.limitField')}
                      <Select id="settings-token-param" disabled={disabledBase || !model.model} value={model.model?.tokenParameter ?? 'max_tokens'} onValueChange={(value) => model.updateModel('tokenParameter', value)} options={[{ value: 'max_tokens', label: 'max_tokens' }, { value: 'max_completion_tokens', label: 'max_completion_tokens' }]} />
                    </label>
                  </details>
                  <div className="flex flex-wrap gap-2 border-t border-border pt-4">
                    <Button id="model-delete" className="settings-delete inline-flex h-8 flex-none items-center justify-center rounded-lg border border-destructive/45 bg-transparent px-2.5 text-[13px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50" type="button" disabled={disabledBase || !model.model} onClick={() => model.deleteModel()}>{t('settings.deleteModel')}</Button>
                  </div>
                </section>
              </div>
              <section id="settings-default-panel" className="settings-section settings-default grid gap-4 rounded-xl border border-border/75 bg-background px-6 py-5 shadow-[0_1px_2px_rgb(0_0_0/3%)] max-[760px]:p-4" hidden={!model.panels.defaults}>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
                  <div><h3 className="m-0 text-base font-semibold">{t('settings.defaults')}</h3><p className="mb-0 mt-0.5 text-[13px] text-muted-foreground">{t('settings.defaultsHelp')}</p></div>
                </div>
                <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.chatModel')}
                  <Select id="settings-default-model" disabled={disabledBase} value={model.draft?.defaultModel ?? ''} onValueChange={(value) => model.setDefault(value)} options={model.defaults.map(([value, label]) => ({ value, label }))} />
                </label>
                <h3>{t('settings.compactDefaults')}</h3>
                <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">{t('settings.compactHelp')}</p>
                <div className="grid grid-cols-2 gap-3 max-[540px]:grid-cols-1">
                  <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.autoCompact')}
                    <Switch id="settings-global-auto" disabled={disabledBase} checked={globalAuto} onCheckedChange={(checked) => model.updateCompaction('autoCompact', checked)} />
                  </label>
                  <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.maxSummaryTokens')}
                    <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-global-summary" type="number" min={1} disabled={disabledBase} value={globalField('maxSummaryTokens')} onChange={(event) => model.updateCompaction('maxSummaryTokens', event.target.value)} />
                  </label>
                  <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.reserveTokens')}
                    <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-global-reserve" type="number" min={1} disabled={disabledBase} value={globalField('reserveTokens')} onChange={(event) => model.updateCompaction('reserveTokens', event.target.value)} />
                  </label>
                  <label className="grid gap-2 text-[15px] md:text-[15px]">{t('settings.keepRecentTokens')}
                    <Input className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[15px] md:text-[15px] text-foreground outline-none focus-visible:border-ring disabled:opacity-50" id="settings-global-keep" type="number" min={1} disabled={disabledBase} value={globalField('keepRecentTokens')} onChange={(event) => model.updateCompaction('keepRecentTokens', event.target.value)} />
                  </label>
                </div>
                <details className="mt-1 rounded-[10px] border border-border bg-background px-3 text-[13px] text-muted-foreground">
                  <summary className="cursor-pointer py-2.5">{t('settings.security')}</summary>
                  <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">{t('settings.securityHelp')}</p>
                </details>
              </section>
            </div>
            <div className="flex h-16 flex-none items-center gap-4 border-t border-border/80 bg-transparent px-6 max-[760px]:px-4">
              <p id="model-settings-error" className="m-0 max-h-[42px] overflow-auto text-[15px] md:text-[15px] text-destructive empty:hidden data-[state=pending]:text-muted-foreground data-[state=success]:text-[var(--ok)]" role="status" data-state={errorSpec?.kind === 'fetched' || (errorSpec?.kind === 'key' && errorSpec.state === 'success') ? 'success' : errorSpec ? (errorSpec.kind === 'key' && errorSpec.state === 'pending' ? 'pending' : 'error') : undefined}>
                <ModelError spec={errorSpec} onRetry={() => { revealProvider(model.provider); void model.discover(); }} />
              </p>
              <div className="flex flex-none items-center gap-4 border-0 p-0 ml-auto">
                <Button id="model-settings-save" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-transparent bg-primary px-3 text-[13px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50" type="submit" disabled={disabledBase}>{t('settings.save')}</Button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </dialog>
  );
}
