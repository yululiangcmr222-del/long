/**
 * Chat client for the harness.
 *
 * State lives in three layers: workspaces (directories), sessions (conversations
 * per workspace, persisted by the server) and the live stream of one run.
 * No framework, no build step.
 */

import { renderMarkdown } from './markdown.js';
import { shellCardContent, codeCardContent } from './shell-card.js';
import { renderEditDiff } from './edit-diff.js';
import { updateMarkdown } from './update-markdown.js';
import { initSidebarResize } from './sidebar-resize.js';
import { createChatScroll } from './chat-scroll.js';
import { createConversationOutline } from './conversation-outline.js';
import { bindFileMentions } from './file-mentions.js';
import { bindImagePreview } from './image-preview.js';
import { finishActivity } from './finish-activity.js';
import { getSessionView, saveSessionView, deleteSessionView } from './session-view-cache.js';
let chatScroll;
import { requestCompact } from './compact-request.js';
import { compactionRows, describeContextBudget, summarizeSession } from './session-overview.js';
import { bindSkillSettings } from './skill-settings.js';
import { getLocale, setLocale, onLocaleChange, t } from './i18n.js';
import { bindTranslatedText, bindRenderedText, bindTranslatedAttribute, bindRenderedAttribute, refreshTranslatedText } from './tool-locale.js';
import { apiError, errorMessage, resolveErrorOptions, runErrorNotice } from './error-locale.js';
import { bindTemplateLocale } from './static-locale.js';
import { applyChatLocale, updateSendLabel } from './chat-locale.js';
import { bindModelSettings } from './model-settings.js';
import { createRunProgress, describeRunProgress, describeToolTarget, describeToolWait, updateRunProgress } from './run-progress.js';

const dom = {
  sidebar: document.getElementById('sidebar'),
  sidebarBackdrop: document.getElementById('sidebar-backdrop'),
  sessionSearch: document.getElementById('session-search'),
  sessionCount: document.getElementById('session-count'),
  jumpBottom: document.getElementById('jump-bottom'),
  sidebarToggle: document.getElementById('sidebar-toggle'),
  workspaceToggle: document.getElementById('workspace-toggle'),
  modelSelect: document.getElementById('model-select'),
  thinkingSelect: document.getElementById('thinking-select'),
  workspaceForm: document.getElementById('workspace-form'),
  workspacePath: document.getElementById('workspace-path'),
  currentProject: document.getElementById('current-project'),
  sessionList: document.getElementById('session-list'),
  sessionTitle: document.getElementById('session-title'),
  runtimeSafety: document.getElementById('runtime-safety'),
  messages: document.getElementById('messages'),
  empty: document.getElementById('empty'),
  composer: document.getElementById('composer'),
  input: document.getElementById('input'),
  send: document.getElementById('send'),
  stop: document.getElementById('stop'),
  status: document.getElementById('status'),
  contextBudget: document.getElementById('context-budget'),
  sessionOverview: document.getElementById('session-overview'),
};

const state = {
  workspaces: [],
  workspaceId: null,
  sessions: [],
  sessionGroups: new Map(),
  collapsedWorkspaces: new Set(),
  creatingSession: false,
  sessionsRequest: 0,
  sessionId: null,
  unavailableSessionId: null,
  unresolvedSessionId: null,
  sessionRequest: 0,
  loadingSession: false,
  sessionSyncFailed: false,
  models: [],
  defaultModel: '',
  modelCatalog: [],
  busy: false,
  controller: null,
};

const storage = {
  get(key, fallback) {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* private mode */
    }
  },
};

const folderState = { path: '', parent: '', loading: false, request: 0 };

function openFolderPicker() {
  if (state.busy) return;
  document.getElementById('folder-dialog').showModal();
  const current = state.workspaces.find((workspace) => workspace.id === state.workspaceId);
  void browseFolder(current?.path ?? '');
}

async function browseFolder(path) {
  const request = ++folderState.request;
  folderState.loading = true;
  const list = document.getElementById('folder-list');
  const error = document.getElementById('folder-error');
  const select = document.getElementById('folder-select');
  select.disabled = true;
  error.textContent = '';
  bindTranslatedText(list, 'settings.readingFolder');
  try {
    const data = await api(`/api/directories?path=${encodeURIComponent(path)}`);
    if (request !== folderState.request) return;
    folderState.path = data.path;
    folderState.parent = data.parent;
    dom.workspacePath.value = data.path;
    document.getElementById('folder-current').textContent = data.path;
    document.getElementById('folder-up').disabled = data.path === data.parent;
    const shortcuts = document.getElementById('folder-shortcuts');
    shortcuts.replaceChildren();
    const places = [{ name: t('settings.home'), path: data.home }, ...data.roots.map((root) => ({ name: root, path: root })), ...state.workspaces];
    for (const place of places) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button ghost';
      button.textContent = place.name;
      button.title = place.path;
      button.addEventListener('click', () => void browseFolder(place.path));
      shortcuts.append(button);
    }
    list.replaceChildren();
    for (const directory of data.directories) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'folder-entry';
      button.textContent = `▱  ${directory.name}`;
      button.addEventListener('click', () => void browseFolder(directory.path));
      list.append(button);
    }
    if (!data.directories.length) bindTranslatedText(list, 'settings.emptyFolder');
    select.disabled = false;
  } catch (err) {
    if (request !== folderState.request) return;
    list.replaceChildren();
    if (err?.localeKey === 'server.notFound' || err?.message === 'Not found.') bindTranslatedText(error, 'feedback.browseUnavailable');
    else bindRenderedText(error, () => errorMessage(err));
  } finally {
    if (request === folderState.request) folderState.loading = false;
  }
}

let pendingImages = [];
let pendingFiles = [];
let readingImages = false;
let attachmentGeneration = 0;

let currentStatus = { key: 'chat.ready', options: {} };
function setStatusKey(key, options = {}) {
  currentStatus = { key, options };
  dom.status.textContent = t(key, options);
}
const languageSelect = document.getElementById('ui-locale');
const translateTemplate = bindTemplateLocale(document);
let runtimeMode;
function renderRuntimeSafety() {
  if (!runtimeMode || !dom.runtimeSafety) return;
  dom.runtimeSafety.hidden = false;
  dom.runtimeSafety.textContent = t(`runtime.${runtimeMode}`);
  dom.runtimeSafety.title = t(`runtime.${runtimeMode}Hint`);
}
function refreshLocale() {
  renderRuntimeSafety();
  translateTemplate(t);
  refreshTranslatedText(document);
  languageSelect.value = getLocale();
  applyChatLocale(document, { getLocale, t }, state.busy);
  if (!state.sessionId && !state.loadingSession) dom.sessionTitle.textContent = t('nav.new');
  if (currentStatus) dom.status.textContent = typeof currentStatus === 'function' ? currentStatus() : t(currentStatus.key, currentStatus.options);
}
refreshLocale();
onLocaleChange(refreshLocale);
languageSelect.addEventListener('change', () => {
  setLocale(languageSelect.value);
  dom.sessionList.querySelector('.session-rename')?.focus();
});
void init();

async function init() {
  bindEvents();
  bindSkillSettings({ api, workspaceId: () => state.workspaceId });
  bindModelSettings({ api, isBusy: () => state.busy, onSaved: async () => {
    const previous = dom.modelSelect.value;
    await loadInfo();
    if (state.sessionId) {
      if (state.models.includes(previous)) dom.modelSelect.value = previous;
      else dom.modelSelect.add(new Option(t('feedback.modelRemoved', { model: previous }), previous, true, true));
    }
    void refreshContextBudget();
    setStatusKey('feedback.saved');
  } });
  resizeInput();
  dom.send.disabled = true;
  await loadInfo();
  await loadWorkspaces();
  // Poll only when the sidebar is idle so menus and rename inputs keep focus.
  const pollSidebar = async () => {
    if (!document.hidden && !document.getElementById('home-workspace-menu').open && !dom.sessionList.contains(document.activeElement) && !dom.sessionList.querySelector('.row-menu[open], .session-rename')) {
      await refreshSessions();
    }
    setTimeout(pollSidebar, 4000);
  };
  setTimeout(pollSidebar, 4000);

  // `?prompt=...` keeps demo links self contained.
  const autoPrompt = new URLSearchParams(window.location.search).get('prompt');
  if (autoPrompt !== null && autoPrompt.trim() !== '') {
    dom.input.value = autoPrompt;
    void send(autoPrompt);
  }
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', 'x-long-locale': getLocale(), ...(options.headers ?? {}) },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw apiError(payload, `HTTP ${response.status}`);
  return payload;
}

async function loadInfo() {
  try {
    const info = await api('/api/info');
    runtimeMode = info.sandbox === 'workspace' ? 'restricted' : 'unrestricted';
    renderRuntimeSafety();
    state.models = Array.isArray(info.models) && info.models.length > 0 ? info.models : [info.model];
    state.defaultModel = info.model;
    state.modelCatalog = info.modelCatalog ?? [];
    dom.modelSelect.replaceChildren();
    if (state.modelCatalog.length) {
      const groups = new Map();
      for (const entry of state.modelCatalog) {
        const providerId = entry.key.split('/')[0];
        if (!groups.has(providerId)) {
          const group = document.createElement('optgroup'); group.label = entry.providerName;
          groups.set(providerId, group); dom.modelSelect.append(group);
        }
        const option = new Option(entry.name, entry.key);
        option.title = `${entry.key}${entry.contextWindow ? ` · ${entry.contextWindow} context` : ''}`;
        groups.get(providerId).append(option);
      }
    } else dom.modelSelect.append(...state.models.map((entry) => new Option(entry, entry)));
    dom.modelSelect.value = info.model;
  } catch {
    runtimeMode = 'offline';
    renderRuntimeSafety();
  }
}

/* ------------------------------------------------------------------ */
/* workspaces                                                          */
/* ------------------------------------------------------------------ */

async function loadWorkspaces() {
  try {
    const { workspaces } = await api('/api/workspaces');
    state.workspaces = workspaces;

    const saved = storage.get('harness-workspace', '');
    const chosen = workspaces.find((workspace) => workspace.id === saved) ?? workspaces[0];
    if (chosen !== undefined) await switchWorkspace(chosen.id, { restore: true });
  } catch (error) {
    showStatus(() => t('feedback.failed', { action: t('feedback.loadWorkspace'), error: errorMessage(error) }), true);
  }
}

const composerDrafts = new Map();
let composerKey = null;
function restoreComposerDraft() {
  const key = state.sessionId ?? `new:${state.workspaceId}`;
  if (key === composerKey) return;
  if (composerKey !== null) {
    if (dom.input.value) composerDrafts.set(composerKey, dom.input.value);
    else composerDrafts.delete(composerKey);
  }
  composerKey = key;
  dom.input.value = composerDrafts.get(key) ?? '';
  resizeInput();
  renderImagePreviews();
}

function leaveCurrentView() {
  state.loadingSession = false;
  state.activeRunId = null;
  state.sessionRequest++;
  state.controller?.abort(); // Disconnect only; the server keeps the run alive.
  state.controller = null;
  setBusy(false);
}

function renderCheckoutSelector(workspace) {
  const button = document.getElementById('checkout-selector');
  if (!button) return;
  button.hidden = !!state.sessionId || !workspace?.checkoutRoot || !!workspace.unavailable || workspace.checkoutRoot !== workspace.path;
  bindRenderedText(button, () => `${workspace?.branch === null ? t('feedback.detached') : workspace?.branch ?? workspace?.name ?? t('settings.worktree')} ▾`);
  button.title = workspace?.path ?? '';
  button.disabled = state.busy || state.creatingSession;
  button.onclick = () => {
    if (state.sessionId || state.busy || state.creatingSession || workspace?.unavailable) return;
    void manageWorktrees(workspace,true);
  };
}

let workspaceContextRequest = 0;
let workspaceContextInFlight = null;
async function refreshWorkspaceContext() {
  const workspaceId = state.workspaceId, sessionRequest = state.sessionRequest;
  if (workspaceContextInFlight?.workspaceId === workspaceId && workspaceContextInFlight.sessionRequest === sessionRequest && workspaceContextInFlight.request === workspaceContextRequest) return;
  const request = ++workspaceContextRequest;
  workspaceContextInFlight = {workspaceId, sessionRequest, request};
  try {
    const {workspaces} = await api('/api/workspaces');
    if (request !== workspaceContextRequest || workspaceId !== state.workspaceId || sessionRequest !== state.sessionRequest) return;
    state.workspaces = workspaces;
    const workspace = workspaces.find(w => w.id === workspaceId);
    if (state.sessionId && workspace && state.unresolvedSessionId !== state.sessionId) {
      state.unavailableSessionId = workspace.unavailable ? state.sessionId : null;
    }
    renderWorkspaceContext(workspace);
    renderCheckoutSelector(workspace);
    renderImagePreviews();
  } catch { /* Keep the last known context if the server is temporarily unreachable. */ }
  finally { if (workspaceContextInFlight?.request === request) workspaceContextInFlight = null; }
}

function renderWorkspaceContext(workspace) {
  if (!workspace) { dom.currentProject.textContent = ''; dom.currentProject.title = ''; return; }
  bindRenderedText(dom.currentProject, () => {
    const project = workspace.projectName ?? workspace.name;
    const checkout = workspace.branch === null ? t('feedback.detached') : workspace.branch ?? (workspace.projectRoot && workspace.projectRoot !== workspace.path ? workspace.name : '');
    return `${project}${checkout ? ` / ${checkout}` : ''} · ${workspace.path || t('settings.unknownExecutionDir')}`;
  });
  dom.currentProject.title = workspace.path;
}

async function switchWorkspace(workspaceId, options = {}) {
  if (state.creatingSession) return;
  leaveCurrentView();
  dom.sessionSearch.value = '';
  const workspace = state.workspaces.find((entry) => entry.id === workspaceId);
  if (workspace === undefined) return;

  clearAttachments();
  state.workspaceId = workspaceId;
  state.sessions = state.sessionGroups.get(workspaceId) ?? [];
  state.sessionId = null;
  restoreComposerDraft();
  storage.set('harness-workspace', workspaceId);
  renderWorkspaceContext(workspace);
  void refreshWorkspaceContext();

  if (options.restore !== true) clearConversation();
  await loadSessions();
  renderSessionList();
}

async function addWorkspace(path) {
  const trimmed = path.trim();
  if (trimmed === '') return;
  try {
    const { workspace } = await api('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ path: trimmed }),
    });
    const index = state.workspaces.findIndex(entry => entry.id === workspace.id);
    if (index === -1) state.workspaces.push(workspace);
    else state.workspaces[index] = workspace;
    document.getElementById('folder-dialog').close();
    setSidebarOpen(false);
    await switchWorkspace(workspace.id);
  } catch (error) {
    bindRenderedText(document.getElementById('folder-error'), () => t('feedback.failed', { action: t('feedback.add'), error: errorMessage(error) }));
  }
}

function remainingWorkspacesAfterRemoval(workspace) {
  const root = workspace.projectRoot ?? workspace.path;
  return state.workspaces.filter(w => w.id !== workspace.id && (workspace.path === root
    ? (w.projectRoot ?? w.path) !== root
    : (w.projectRoot ?? w.path) !== root || w.path !== workspace.path));
}

function isLastAvailableWorkspace(workspace) {
  return !remainingWorkspacesAfterRemoval(workspace).some(w => !w.unavailable);
}

async function removeWorkspace(workspaceId) {
  const workspace = state.workspaces.find((entry) => entry.id === workspaceId);
  if (workspace === undefined) return;
  if (isLastAvailableWorkspace(workspace)) {
    showStatus(() => t('feedback.keepWorkspace'), true);
    return;
  }
  if (!window.confirm(t('feedback.removeWorkspace', { name: workspace.name }))) return;

  try {
    await api(`/api/workspaces/${encodeURIComponent(workspace.id)}`, { method: 'DELETE' });
  } catch (error) {
    showStatus(() => t('feedback.failed', { action: t('feedback.remove'), error: errorMessage(error) }), true);
    return;
  }

  ++workspaceContextRequest;
  const remaining = remainingWorkspacesAfterRemoval(workspace);
  const kept = new Set(remaining.map(w => w.id));
  for (const id of state.sessionGroups.keys()) if (!kept.has(id)) state.sessionGroups.delete(id);
  state.workspaces = remaining;
  const next = remaining.find(w => !w.unavailable);
  if (!kept.has(state.workspaceId) && next) await switchWorkspace(next.id);
  else renderSessionList();
  setStatusKey('feedback.removed');
}

let modelRequest = 0;
async function changeModel(model) {
  if (state.sessionId === null) {
    showStatus(() => t('feedback.nextModel', { model }));
    return;
  }
  const sessionId = state.sessionId;
  const viewRequest = state.sessionRequest;
  const request = ++modelRequest;
  const previous = state.sessions.find(entry => entry.id === sessionId)?.model ?? state.defaultModel;
  const isCurrent = () => sessionId === state.sessionId && viewRequest === state.sessionRequest && request === modelRequest;
  dom.modelSelect.disabled = true;
  try {
    const { session } = await api(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ model }),
    });
    if (!isCurrent()) return;
    const index = state.sessions.findIndex((entry) => entry.id === session.id);
    if (index !== -1) state.sessions[index] = session;
    renderSessionList();
    void refreshContextBudget();
    showStatus(() => t('feedback.switchedModel', { model }));
  } catch (error) {
    if (!isCurrent()) return;
    showStatus(() => t('feedback.failed', { action: t('feedback.switch'), error: errorMessage(error) }), true);
    dom.modelSelect.value = previous;
  } finally {
    if (isCurrent()) dom.modelSelect.disabled = state.busy;
  }
}

/* ------------------------------------------------------------------ */
/* sessions                                                            */
/* ------------------------------------------------------------------ */

async function loadSessions() {
  try {
    const workspaceId = state.workspaceId;
    const request = state.sessionRequest;
    await refreshSessions();
    if (workspaceId !== state.workspaceId || request !== state.sessionRequest) return;
    const sessions = state.sessions;

    const saved = storage.get('harness-session', '');
    const candidate = sessions.find((session) => session.id === state.sessionId) ?? sessions.find((session) => session.id === saved);
    if (candidate !== undefined) await openSession(candidate.id, { quiet: true });
    else {
      state.sessionId = null;
      clearConversation();
    }
  } catch (error) {
    showStatus(() => t('feedback.failed', { action: t('feedback.loadChat'), error: errorMessage(error) }), true);
  }
}

function startNewSession(workspaceId) {
  if (state.creatingSession) return;
  const workspace = state.workspaces.find(w => w.id === workspaceId);
  const root = workspace?.projectRoot && workspace.projectRoot !== workspace.path
    ? state.workspaces.find(w => w.path === workspace.projectRoot && !w.unavailable)
    : workspace;
  if (!root || root.unavailable) {
    showStatus(() => t('feedback.projectRootUnavailable'), true);
    return;
  }
  newSession(root.id);
}

function newSession(workspaceId, carryDraft = false) {
  if (state.creatingSession) return;
  const workspace = state.workspaces.find((entry) => entry.id === workspaceId);
  if (!workspace || workspace.unavailable) { showStatus(() => t('feedback.available'), true); return; }
  const carry = carryDraft && !state.sessionId && (dom.input.value || pendingImages.length);
  if (carry && workspaceId !== state.workspaceId && composerDrafts.has(`new:${workspaceId}`) &&
      !confirm(t('feedback.draft'))) return;
  if (carryDraft && readingImages) { showStatus(() => t('feedback.waitAttachments'),true); return; }
  leaveCurrentView();
  if (carry) { composerDrafts.delete(composerKey); composerKey = `new:${workspaceId}`; }
  else clearAttachments();
  state.workspaceId = workspaceId;
  state.sessions = state.sessionGroups.get(workspaceId) ?? [];
  state.sessionId = null;
  restoreComposerDraft();
  state.collapsedWorkspaces.delete(workspaceId);
  storage.set('harness-workspace', workspaceId);
  storage.set('harness-session', '');
  renderWorkspaceContext(workspace);
  clearConversation();
  renderSessionList();
  setSidebarOpen(false);
  dom.input.focus();
}

async function createSession() {
  const { session } = await api('/api/sessions', {
    method: 'POST',
    body: JSON.stringify({ workspaceId: state.workspaceId, model: dom.modelSelect.value || state.defaultModel, thinking: dom.thinkingSelect.value }),
  });
  state.sessions.unshift(session);
  document.getElementById('archived-sessions').setAttribute('aria-pressed', 'false');
  state.sessionId = session.id;
  composerDrafts.delete(composerKey);
  composerKey = session.id;
  storage.set('harness-session', session.id);
  dom.sessionTitle.textContent = session.title;
  renderSessionList();
  return session;
}

let overviewData = null;
onLocaleChange(() => renderSessionOverview(overviewData));
function renderSessionOverview(data) {
  overviewData = data;
  const button = dom.contextBudget;
  const panel = dom.sessionOverview;
  if (!button || !panel) return;
  delete button.dataset.level;
  button.disabled = !data;
  button.title = data ? t('overview.toggle') : '';
  panel.replaceChildren();
  if (!data) {
    button.setAttribute('aria-label', t('overview.title'));
    button.setAttribute('aria-expanded', 'false');
    panel.hidden = true;
    return;
  }

  const budget = data.contextBudget;
  const estimate = describeContextBudget(budget);
  const format = (value) => value == null ? '—' : value.toLocaleString(getLocale());
  const percent = (value) => value == null ? '—' : `${value.toLocaleString(getLocale(), { maximumFractionDigits: 1 })}%`;
  const { counts, usage } = summarizeSession(data.messages ?? [], data.runs ?? []);
  button.setAttribute('aria-label', !budget || estimate.inputPercent === null
    ? t('overview.title')
    : t('overview.percentage', { percent: percent(estimate.inputPercent), warning: estimate.high ? t('overview.warningSuffix') : '' }));
  button.title = budget
    ? t('overview.hint', { input: format(budget.estimatedInputTokens), window: format(budget.contextWindow), default: budget.contextWindowSource === 'default' ? t('overview.default') : '' })
    : t('overview.open');
  if (estimate?.high) button.dataset.level = 'high';

  function group(title, rows) {
    const section = document.createElement('section');
    const heading = document.createElement('h2');
    heading.textContent = title;
    const list = document.createElement('dl');
    for (const [label, value] of rows) {
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = label;
      detail.textContent = value;
      list.append(term, detail);
    }
    section.append(heading, list);
    panel.append(section);
    return section;
  }

  let compact;
  if (!state.archived) {
    compact = document.createElement('button');
    compact.className = 'overview-compact';
    compact.type = 'button';
    compact.textContent = t('activity.compact');
    compact.onclick = () => { panel.hidden = true; void compactSession(); };
  }
  const label = key => t(`overview.${key}`);
  const contextSection = group(label('context'), [
    [label('estimate'), format(budget?.estimatedInputTokens)], [label('window'), `${format(budget?.contextWindow)}${budget?.contextWindowSource === 'default' ? label('defaultWindow') : ''}`],
    [label('inputPercent'), percent(estimate?.inputPercent)], [label('reserve'), format(budget?.reservedOutputTokens)],
    [label('totalPercent'), percent(estimate?.budgetPercent)], [label('warning'), estimate?.status ?? label('unavailable')],
  ]);
  if (compact) contextSection.append(compact);
  const hasUsage = (data.runs?.length ?? 0) > 0;
  group(label('tokens'), [
    [label('input'), hasUsage ? format(usage.input) : '—'], [label('output'), hasUsage ? format(usage.output) : '—'],
    [label('cache'), format(usage.cacheRead)], [label('total'), hasUsage ? format(usage.total) : '—'],
  ]);
  const history = compactionRows(data.compactionStats);
  if (history.length) group(label('compactions'), history);
  group(label('messages'), [
    [label('user'), format(counts.user)], [label('assistant'), format(counts.assistant)],
    [label('calls'), format(counts.toolCalls)], [label('results'), format(counts.toolResults)], [label('count'), format(counts.total)],
  ]);
  group(label('title'), [
    [label('id'), data.session.id], [label('path'), data.workspace?.path ?? '—'],
    [label('model'), data.session.model ?? state.defaultModel],
  ]);
}

async function refreshContextBudget() {
  const sessionId = state.sessionId;
  if (!sessionId) return;
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(sessionId)}`);
    if (state.sessionId === sessionId) renderSessionOverview(data);
  } catch {
    // Preserve the latest displayed snapshot on a transient refresh failure.
  }
}

async function openSession(sessionId, options = {}) {
  if (state.creatingSession) return;
  if (state.sessionId === sessionId && !state.sessionSyncFailed && options.quiet !== true) {
    setSidebarOpen(false);
    return;
  }
  leaveCurrentView();
  const request = state.sessionRequest;
  void refreshWorkspaceContext();
  const workspaceId = state.workspaceId;
  const isCurrent = () => request === state.sessionRequest && workspaceId === state.workspaceId;
  if (state.sessionId !== sessionId) {
    clearAttachments();
    renderSessionOverview(null);
    dom.messages.replaceChildren();
    hideEmpty();
  }
  state.sessionId = sessionId;
  restoreComposerDraft();
  const selected = state.sessions.find((session) => session.id === sessionId);
  dom.sessionTitle.textContent = selected?.title ?? t('feedback.loadingChat');
  if (options.quiet !== true) setSidebarOpen(false);
  state.loadingSession = true;
  setBusy(true);
  setStatusKey('feedback.loading');
  state.sessionSyncFailed = false;
  const cached = options.quiet === true ? null : getSessionView(sessionId);
  if (cached) renderHistory(cached.messages, cached.runs, cached.model);
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(sessionId)}`);
    if (!isCurrent()) return;
    state.unresolvedSessionId = data.workspace === null ? sessionId : null;
    state.unavailableSessionId = data.workspaceUnavailable ? sessionId : null;
    setArchivedView(Boolean(data.session.archivedAt));
    restoreComposerDraft();
    state.loadingSession = false;
    setBusy(Boolean(data.activeRun));
    storage.set('harness-session', sessionId);
    dom.sessionTitle.textContent = data.session.title;
    let selectedModel = data.session.model ?? state.defaultModel;
    if (!state.models.includes(selectedModel)) {
      const matches = state.modelCatalog.filter((m) => m.id === selectedModel);
      if (matches.length === 1) selectedModel = matches[0].key;
      else dom.modelSelect.add(new Option(t('feedback.modelUnavailable', { model: selectedModel }), selectedModel));
    }
    dom.modelSelect.value = selectedModel;
    dom.thinkingSelect.value = data.session.thinking ?? 'default';
    renderSessionOverview(data);
    saveSessionView(sessionId, data);
    if (data.activeRun) void observeRunningSession(sessionId, data);
    else if (!cached || cached.revision !== data.historyRevision) {
      renderHistory(data.messages ?? [], data.runs ?? [], data.session.model ?? state.defaultModel);
    }
    showBlockedRun(sessionId, data.blockedRun);
  } catch (error) {
    if (isCurrent()) {
      deleteSessionView(sessionId);
      state.loadingSession = false;
      state.sessionId = null;
      clearConversation();
      setBusy(false);
      showStatus(() => t('feedback.failed', { action: t('feedback.openChat'), error: errorMessage(error) }), true);
    }
  }
}

function showBlockedRun(sessionId, blockedRun) {
  if (!blockedRun) return;
  const view = appendSystemNotice();
  const unknown = blockedRun.reason === 'outcome-unknown';
  const hint = blockedRun.toolHint;
  const renderHint = () => typeof hint === 'string' ? hint : t(hint.phase === 'requested' ? 'feedback.batchRequested' : 'feedback.batchReturned', { step: hint.step, batch: hint.batch });
  showNotice(view, () => (unknown
    ? t('feedback.reviewWarning')
    : t('feedback.saveWarning')) + (hint ? t('feedback.lastTool', { hint: renderHint() }) : ''), true);
  const action = blockedRun.recoveryAction;
  if (action !== 'acknowledge' && action !== 'retry-save') return;
  const review = action === 'acknowledge';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button ghost';
  bindTranslatedText(button, review ? 'feedback.reviewed' : 'feedback.retrySave');
  button.addEventListener('click', async () => {
    if (state.busy || state.sessionId !== sessionId || !confirm(t(review ? 'feedback.confirmReview' : 'feedback.confirmSave'))) return;
    button.disabled = true;
    try {
      await api(`/api/runs/${action}`,  { method: 'POST', body: JSON.stringify({ sessionId, runId: blockedRun.runId, confirmed: true }) });
      await openSession(sessionId, { quiet: true });
      showStatus(() => t(review ? 'feedback.unlocked' : 'feedback.retried'));
    } catch (error) {
      button.disabled = false;
      showStatus(() => t('feedback.failed', { action: t('feedback.unlock'), error: errorMessage(error) }), true);
    }
  });
  view.article.append(button);
}

// Restore the active run from its server-side preview without resubmitting it.
async function observeRunningSession(sessionId, initialData = null) {
  let previewView;
  let previewBytes = -1;
  let previewTruncated = false;
  let replayedEvents = 0;
  let lastDeltaLength = 0;
  const request = state.sessionRequest;
  const isCurrent = () => request === state.sessionRequest && state.sessionId === sessionId;
  setBusy(true);
  try {
    while (isCurrent()) {
      const data = initialData ?? await api(`/api/sessions/${encodeURIComponent(sessionId)}`);
      initialData = null;
      if (!isCurrent()) return;
      if (!data.activeRun) {
        if (previewView?.renderFrame) cancelAnimationFrame(previewView.renderFrame);
        renderSessionOverview(data);
        renderHistory(data.messages ?? [], data.runs ?? [], data.session.model ?? state.defaultModel, true);
        dom.sessionTitle.textContent = data.session.title;
        showBlockedRun(sessionId, data.blockedRun);
        return;
      }
      state.activeRunId = data.activeRun.runId;
      const preview = data.activeRun.preview;
      if (preview && preview.bytes !== previewBytes) {
        previewBytes = preview.bytes;
        if (!previewView) {
          renderHistory(data.messages ?? [], data.runs ?? [], data.session.model ?? state.defaultModel);
          hideEmpty();
          appendUserMessage(preview.input.displayContent ?? preview.input.content, preview.input.images, preview.input.attachmentNames);
          previewView = createAssistantView(data.session.model ?? state.defaultModel);
          previewView.progress = createRunProgress(false);
          startElapsed(previewView);
          if (preview.startedAt) previewView.startedAt = performance.now() - Math.max(0, Date.now() - preview.startedAt);
        }
        // The server merges adjacent deltas; replay only their new suffix.
        for (let index = Math.max(0, replayedEvents - 1); index < preview.events.length; index++) {
          const event = preview.events[index];
          const delta = event.type === 'text-delta' || event.type === 'reasoning-delta';
          if (index >= replayedEvents) handleEvent(event, previewView);
          else if (delta && event.text.length > lastDeltaLength) {
            handleEvent({ ...event, text: event.text.slice(lastDeltaLength) }, previewView);
          }
        }
        replayedEvents = preview.events.length;
        lastDeltaLength = preview.events.at(-1)?.text?.length ?? 0;
      }
      if (preview?.truncated && !previewTruncated && previewView) {
        previewTruncated = true;
        showNotice(previewView, t('feedback.previewLimit'));
      }
      setStatusKey(data.activeRun.cancelling ? 'feedback.stopping' : 'feedback.syncing');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } catch (error) {
    if (isCurrent()) {
      state.sessionSyncFailed = true;
      showNotice(appendSystemNotice(), () => t('feedback.runState', { error: errorMessage(error) }), true);
    }
  } finally {
    if (previewView) stopElapsed(previewView);
    if (previewView?.renderFrame) cancelAnimationFrame(previewView.renderFrame);
    if (isCurrent()) setBusy(false);
    void refreshSessions();
  }
}

function setArchivedView(archived) {
  state.archived = archived;
  document.getElementById('composer-inner').hidden = archived;
  document.getElementById('restore-session').hidden = !archived;
}

async function setSessionArchived(sessionId, archived) {
  if (!sessionId) return;
  try {
    const { session } = await api(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH', body: JSON.stringify({ archived }),
    });
    state.sessionsRequest++;
    const sessions = state.sessionGroups.get(session.executionWorkspaceId ?? session.workspaceId);
    const index = sessions?.findIndex((entry) => entry.id === sessionId) ?? -1;
    if (index !== -1) sessions[index] = { ...sessions[index], ...session, archivedAt: session.archivedAt };
    if (state.sessionId === sessionId) setArchivedView(Boolean(session.archivedAt));
    renderSessionList();
    setStatusKey(archived ? 'feedback.archived' : 'feedback.restored');
    void refreshSessions();
  } catch (error) {
    showStatus(() => t('feedback.failed', { action: t(archived ? 'settings.archive' : 'settings.restore'), error: errorMessage(error) }), true);
  }
}

async function deleteSession(sessionId) {
  if (state.busy) return;
  if (!window.confirm(t('feedback.deleteChat'))) return;
  try {
    await api(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  } catch (error) {
    showStatus(() => t('feedback.failed', { action: t('feedback.delete'), error: errorMessage(error) }), true);
    return;
  }
  deleteSessionView(sessionId);
  for (const [workspaceId, sessions] of state.sessionGroups) {
    state.sessionGroups.set(workspaceId, sessions.filter((session) => session.id !== sessionId));
  }
  state.sessions = state.sessionGroups.get(state.workspaceId) ?? [];
  if (state.sessionId === sessionId) {
    state.sessionId = null;
    clearConversation();
  }
  renderSessionList();
}

function renderHomeWorkspace() {
  const menu = document.getElementById('home-workspace-menu');
  const current = state.workspaces.find((workspace) => workspace.id === state.workspaceId);
  renderCheckoutSelector(current);
  const homeName = document.getElementById('home-workspace-name');
  if (current?.path) homeName.textContent = current.path; else bindTranslatedText(homeName, 'settings.chooseFolder');
  menu.hidden = !!state.sessionId;
  if (current?.path) menu.querySelector('summary').title = current.path;
  else bindTranslatedAttribute(menu.querySelector('summary'), 'title', 'settings.pickFolder');
  const query = document.getElementById('home-workspace-search').value.trim().toLocaleLowerCase();
  const items = state.workspaces.filter((workspace) => !workspace.unavailable && `${workspace.name} ${workspace.path}`.toLocaleLowerCase().includes(query));
  const list = document.getElementById('home-workspace-list');
  list.replaceChildren(...items.map((workspace) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${workspace.id === state.workspaceId ? '✓' : '　'}  ${workspace.path}`;
    button.title = workspace.path;
    button.setAttribute('aria-pressed', String(workspace.id === state.workspaceId));
    button.disabled = state.busy || state.creatingSession;
    button.addEventListener('click', () => {
      if (state.busy || state.creatingSession) return;
      menu.open = false;
      if (state.sessionId) return;
      newSession(workspace.id,true);
    });
    return button;
  }));
  if (!items.length) bindTranslatedText(list, 'nav.noDirectories');
  if (current?.checkoutRoot && current.checkoutRoot === current.path && !current.unavailable) {
    const button = document.createElement('button');
    button.type = 'button'; bindTranslatedText(button, 'settings.pickTree');
    button.onclick = () => { menu.open = false; void manageWorktrees(current,true); };
    list.prepend(button);
  }
}

async function manageWorktrees(workspace, selecting = false) {
  if (selecting && state.sessionId) return;
  if (state.creatingSession || readingImages) { showStatus(() => t('feedback.wait'),true); return; }
  const dialog = document.getElementById('worktree-dialog');
  const endpoint = `/api/worktrees?workspaceId=${encodeURIComponent(workspace.id)}`;
  const errorBox = document.getElementById('worktree-feedback');
  const search = document.getElementById('worktree-search');
  const form = document.getElementById('worktree-form');
  let pending = false;
  const cancel = event => { if (pending) event.preventDefault(); };
  const isCurrent = () => dialog.open && dialog.oncancel === cancel;
  form.onsubmit = null;
  search.oninput = null;
  bindTranslatedText(errorBox, 'feedback.loadingTrees'); search.value = ''; form.reset();
  bindTranslatedText(document.getElementById('worktree-title'), selecting ? 'feedback.selectTree' : 'feedback.manageTrees');
  document.getElementById('worktree-options').replaceChildren();
  for (const control of form.elements) control.disabled = true;
  if (!dialog.open) dialog.showModal();
  dialog.oncancel = cancel;
  try {
    let { trees, token } = await api(endpoint);
    if (!isCurrent()) return;
    const post = body => api(endpoint, {method:'POST', headers:{'x-long-settings-token':token}, body:JSON.stringify(body)});
    const perform = async body => {
      if (!isCurrent() || pending || (selecting && state.sessionId)) return;
      pending = true;
      bindTranslatedText(errorBox, 'feedback.processing');
      for (const control of dialog.querySelectorAll('button,input')) control.disabled = true;
      try {
        let result;
        try { result = await post(body); } catch (error) {
          if (!isCurrent() || body.action !== 'remove' || !(error?.localeKey === 'server.ignoredFiles' || /contains modified or untracked files|is dirty|containing submodules|contains Git-ignored local files|包含被 Git 忽略的本地文件/i.test(errorMessage(error))) || !confirm(t('feedback.forceTree', { path: body.path }))) throw error;
          result = await post({...body,force:true});
        }
        if (!isCurrent()) return;
        const { workspaces } = await api('/api/workspaces');
        if (!isCurrent()) return;
        state.workspaces = workspaces;
        if (selecting && result.workspace) {
          newSession(result.workspace.id,true);
          if (state.workspaceId === result.workspace.id) dialog.close();
        }
        renderSessionList(); renderImagePreviews();
        if (!isCurrent()) return;
        if (!workspaces.some(w => w.id === workspace.id && !w.unavailable)) {
          dialog.close();
          setStatusKey('feedback.treeRemoved');
          return;
        }
        ({trees} = await api(endpoint));
        if (!isCurrent()) return;
        form.reset(); render();
        bindTranslatedText(errorBox, body.action === 'remove' ? 'feedback.treeRemoved' : 'feedback.done');
      } catch (error) { if (isCurrent()) bindRenderedText(errorBox, () => errorMessage(error)); }
      finally {
        pending = false;
        if (dialog.oncancel === cancel) {
          for (const control of dialog.querySelectorAll('button,input')) control.disabled = false;
        }
      }
    };
    const list = document.getElementById('worktree-options');
    const render = () => {
    const query = search.value.trim().toLocaleLowerCase();
    const matches = trees.filter(tree => `${tree.branch ?? ''} ${tree.path}`.toLocaleLowerCase().includes(query));
    list.replaceChildren(...matches.map(tree => {
      const row=document.createElement('div'); row.className='worktree-row';
      const info=document.createElement('div'); info.className='worktree-info';
      const branch=document.createElement('strong'); if (tree.branch) branch.textContent=tree.branch; else bindTranslatedText(branch, 'feedback.detached');
      const status=document.createElement('span'); status.className='worktree-status';
      const current=state.workspaces.find(w=>w.id===state.workspaceId)?.path===tree.path;
      bindRenderedText(status, () => [current && t('feedback.current'),tree.main && t('feedback.main'),tree.locked && t('feedback.locked'), !tree.checkoutId && t('feedback.unknownTree')].filter(Boolean).join(' · '));
      const path=document.createElement('span'); path.className='worktree-path'; path.textContent=tree.path; path.title=tree.path;
      info.append(branch,status,path); row.append(info);
      if (selecting && tree.checkoutId) {
        const select=document.createElement('button'); select.className='button'; bindTranslatedText(select, current ? 'feedback.useCurrent' : 'feedback.select');
        bindRenderedAttribute(select, 'aria-label', () => t('feedback.selectNamed', { name: tree.branch ?? tree.path }));
        select.onclick=()=>void perform({action:'select',path:tree.path,checkoutId:tree.checkoutId}); row.append(select);
      }
      if (!selecting && !tree.main && !tree.locked && tree.checkoutId) {
        const remove=document.createElement('button'); remove.className='button worktree-remove'; bindTranslatedText(remove, 'settings.remove'); bindRenderedAttribute(remove, 'aria-label', () => t('feedback.removeNamed', { name: tree.branch ?? tree.path }));
        remove.onclick=()=>{ if(confirm(t('feedback.removeTree', { path: tree.path }))) void perform({action:'remove',path:tree.path,checkoutId:tree.checkoutId}); }; row.append(remove);
      }
      return row;
    }));
    if (!matches.length) bindTranslatedText(list, 'feedback.noTrees');
    };
    search.oninput = render; render(); errorBox.textContent=''; search.focus();
    for (const control of form.elements) control.disabled = false;
    form.onsubmit=e=>{e.preventDefault(); const branch=new FormData(form).get('branch'); void perform({action:'create',branch});};
  } catch (error) { if (isCurrent()) bindRenderedText(errorBox, () => errorMessage(error)); }
}

function renderSessionList() {
  renderHomeWorkspace();
  const query = dom.sessionSearch.value.trim().toLocaleLowerCase();
  state.sessionGroups.set(state.workspaceId, state.sessions);
  const allSessions = state.workspaces.flatMap((w) => state.sessionGroups.get(w.id) ?? []);
  const archiveToggle = document.getElementById('archived-sessions');
  const archived = archiveToggle.getAttribute('aria-pressed') === 'true';
  document.getElementById('archive-count').textContent = String(allSessions.filter((session) => session.archivedAt).length);
  bindTranslatedText(document.getElementById('archive-label'), archived ? 'nav.back' : 'nav.archived');
  const visible = allSessions.filter((session) => Boolean(session.archivedAt) === archived);
  if (archived) visible.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
  const sessions = visible.filter((session) => session.title.toLocaleLowerCase().includes(query));
  dom.sessionCount.textContent = String(visible.length);
  dom.sessionList.replaceChildren(
    ...sessions.map((session) => {
      const item = document.createElement('li');
      item.className = `session${session.id === state.sessionId ? ' active' : ''}`;
      item.dataset.sessionId = session.id;
      const executionId = session.executionWorkspaceId ?? session.workspaceId;
      item.dataset.workspaceId = executionId;

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'session-main';
      button.disabled = state.creatingSession;
      if (session.id === state.sessionId) button.setAttribute('aria-current', 'true');
      const title = document.createElement('span');
      title.className = 'session-title';
      title.textContent = session.title;
      bindRenderedAttribute(title, 'title', () => `${session.title}\n${formatTime(session.updatedAt)}`);
      if (session.running) {
        const indicator = document.createElement('span');
        indicator.className = 'running-indicator';
        indicator.setAttribute('role', 'img');
        bindTranslatedAttribute(indicator, 'aria-label', 'settings.running');
        button.append(indicator);
      }
      button.append(title);
      button.addEventListener('click', () => {
        if (executionId !== state.workspaceId) {
          leaveCurrentView();
          clearAttachments();
          state.workspaceId = executionId;
          state.sessions = state.sessionGroups.get(executionId) ?? [];
          const workspace = state.workspaces.find((w) => w.id === executionId);
          renderWorkspaceContext(workspace);
          storage.set('harness-workspace', executionId);
        }
        void openSession(session.id);
      });

      const menu = rowMenu(() => t('settings.session', { name: session.title }), [
        ...(archived ? [] : [
          { label: session.generatingTitle ? 'chat.busy' : 'settings.generate', disabled: session.generatingTitle, action: () => generateTitle(session) },
          { label: 'settings.rename', disabled: () => state.busy || session.running, action: () => beginRename(session, title) },
        ]),
        { label: archived ? 'settings.restore' : 'settings.archive', disabled: () => session.running || (session.id === state.sessionId && state.busy), action: () => void setSessionArchived(session.id, !archived) },
        { label: 'settings.delete', disabled: () => state.busy || session.running, action: () => void deleteSession(session.id) },
      ]);
      item.append(button, menu);
      return item;
    }),
  );
  const projects = new Map();
  for (const w of state.workspaces) {
    const key = w.projectRoot || w.path || w.id;
    if (!projects.has(key)) projects.set(key, []);
    projects.get(key).push(w);
  }
  for (const members of projects.values()) {
    const workspace = members.find(w => w.path === w.projectRoot && !w.unavailable) ?? members.find(w => w.id === state.workspaceId && !w.unavailable) ?? members[0];
    const rows = [...dom.sessionList.children].filter(row => members.some(w=>w.id===row.dataset.workspaceId));
    if ((query || archived) && rows.length === 0) continue;
    const group = document.createElement('li');
    group.className = 'workspace-group';
    const details = document.createElement('details');
    details.className = 'project-sessions';
    details.open = query !== '' || !state.collapsedWorkspaces.has(workspace.id);
    details.addEventListener('toggle', () => {
      if (!details.isConnected || query) return;
      if (details.open) state.collapsedWorkspaces.delete(workspace.id);
      else state.collapsedWorkspaces.add(workspace.id);
    });
    const summary = document.createElement('summary');
    const name = document.createElement('span');
    name.className = 'workspace-group-name';
    name.textContent = workspace.projectName ?? workspace.name;
    summary.append(name);
    bindTranslatedAttribute(summary, 'title', 'feedback.workspaceChats', { path: workspace.path, count: rows.length });
    const list = document.createElement('ul');
    list.className = 'session-list';
    list.append(...rows);
    if (rows.length === 0 && !query) {
      const empty = document.createElement('li');
      empty.className = 'project-empty';
      bindTranslatedText(empty, 'nav.noChats');
      list.append(empty);
    }
    const running = members.some(w => state.sessionGroups.get(w.id)?.some(session => session.running));
    const menu = rowMenu(() => t('settings.projectMenu', { name: workspace.name }), [
      { label: 'nav.new', disabled: state.creatingSession, action: () => void startNewSession(workspace.id) },
      ...(workspace.checkoutRoot === workspace.path && workspace.checkoutRoot && !workspace.unavailable ? [{label:'settings.treeMenu', disabled:state.creatingSession, action:()=>void manageWorktrees(workspace)}] : []),
      { label: 'settings.remove', title: 'settings.sidebarOnly', disabled: running || state.creatingSession || isLastAvailableWorkspace(workspace), action: () => void removeWorkspace(workspace.id) },
    ]);
    menu.classList.add('project-menu');
    details.append(summary, list);
    group.append(details, menu);
    dom.sessionList.append(group);
  }
  if (sessions.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'session-empty';
    bindTranslatedText(empty, query ? 'nav.noMatches' : archived ? 'nav.noArchived' : 'nav.firstChat');
    dom.sessionList.append(empty);
  }
}

function rowMenu(label, actions) {
  const menu = document.createElement('details');
  menu.className = 'row-menu';
  const summary = document.createElement('summary');
  summary.className = 'icon-button';
  summary.textContent = '⋯';
  const description = () => t('settings.ops', { label: label() });
  bindRenderedAttribute(summary, 'title', description);
  bindRenderedAttribute(summary, 'aria-label', description);
  const panel = document.createElement('div');
  panel.className = 'row-menu-panel';
  for (const action of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button ghost';
    bindTranslatedText(button, action.label);
    if (action.title) bindTranslatedAttribute(button, 'title', action.title);
    const updateDisabled = () => { button.disabled = Boolean(typeof action.disabled === 'function' ? action.disabled() : action.disabled); };
    updateDisabled();
    menu.addEventListener('toggle', updateDisabled);
    button.addEventListener('click', () => {
      updateDisabled();
      if (button.disabled) return;
      menu.open = false;
      action.action();
    });
    panel.append(button);
  }
  menu.append(summary, panel);
  return menu;
}

async function generateTitle(session) {
  session.generatingTitle = true;
  renderSessionList();
  try {
    const { session: updated } = await api(`/api/sessions/${encodeURIComponent(session.id)}/generate-title`, { method: 'POST' });
    if (updated) {
      const unchanged = session.title === updated.title;
      session.title = updated.title;
      if (session.id === state.sessionId) dom.sessionTitle.textContent = updated.title;
      setStatusKey(unchanged ? 'feedback.sameTitle' : 'feedback.titleUpdated');
    }
  } catch (error) {
    showStatus(() => t('feedback.failed', { action: t('feedback.generateTitle'), error: errorMessage(error) }), true);
  } finally {
    session.generatingTitle = false;
    await refreshSessions();
  }
}

function beginRename(session, titleElement) {
  if (state.busy || !titleElement.isConnected) return;
  const input = document.createElement('input');
  input.className = 'session-main session-rename';
  bindTranslatedAttribute(input, 'aria-label', 'feedback.chatName');
  input.value = session.title;
  // Replace the button so editing cannot activate its open-session handler.
  titleElement.closest('.session-main').replaceWith(input);
  input.focus();
  input.select();

  let settled = false;
  const finish = async (commit) => {
    if (settled) return;
    settled = true;

    if (commit) {
      const title = input.value.trim();
      if (title !== '' && title !== session.title) {
        try {
          const { session: updated } = await api(`/api/sessions/${encodeURIComponent(session.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ title }),
          });
          session.title = updated.title;
          if (session.id === state.sessionId) dom.sessionTitle.textContent = updated.title;
        } catch (error) {
          showStatus(() => t('feedback.failed', { action: t('feedback.rename'), error: errorMessage(error) }), true);
        }
      }
    }
    renderSessionList();
  };

  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      void finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      void finish(false);
    }
  });
  input.addEventListener('blur', (event) => {
    if (event.relatedTarget === languageSelect) return;
    void finish(true);
  });
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = Date.now();
  const diff = now - date.getTime();
  if (diff < 60_000) return t('settings.justNow');
  if (diff < 3_600_000) return t('settings.mins', { n: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return t('settings.hours', { n: Math.floor(diff / 3_600_000) });
  return date.toLocaleDateString(getLocale(), { month: '2-digit', day: '2-digit' });
}

/* ------------------------------------------------------------------ */
/* events                                                              */
/* ------------------------------------------------------------------ */

function bindEvents() {
  const homeMenu = document.getElementById('home-workspace-menu');
  const homeSearch = document.getElementById('home-workspace-search');
  homeSearch.addEventListener('input', renderHomeWorkspace);
  homeMenu.addEventListener('toggle', () => {
    if (!homeMenu.open) return;
    homeSearch.value = '';
    renderHomeWorkspace();
    homeSearch.focus();
  });
  homeMenu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      homeMenu.open = false;
      homeMenu.querySelector('summary').focus();
    }
  });
  document.addEventListener('click', (event) => {
    if (!homeMenu.contains(event.target)) homeMenu.open = false;
  });
  document.getElementById('new-session').addEventListener('click', () => void startNewSession(state.workspaceId));
  dom.sessionSearch.addEventListener('input', renderSessionList);
  const archiveToggle = document.getElementById('archived-sessions');
  archiveToggle.addEventListener('click', () => {
    archiveToggle.setAttribute('aria-pressed', String(archiveToggle.getAttribute('aria-pressed') !== 'true'));
    renderSessionList();
  });
  document.getElementById('restore-session').addEventListener('click', () => void setSessionArchived(state.sessionId, false));
  initSidebarResize(dom.sidebar, storage);
  dom.sidebarBackdrop.addEventListener('click', () => setSidebarOpen(false));
  document.getElementById('sidebar-close').addEventListener('click', () => setSidebarOpen(false));
  chatScroll = createChatScroll(dom.messages, dom.jumpBottom);
  createConversationOutline(dom.messages, chatScroll);
  bindImagePreview(document, document.getElementById('image-preview-dialog'));
  dom.jumpBottom.addEventListener('click', () => chatScroll.latest());
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      setSidebarOpen(true);
      dom.sessionSearch.focus();
    }
    if (event.altKey && event.key.toLowerCase() === 'n' && !state.creatingSession) {
      event.preventDefault();
      void startNewSession(state.workspaceId);
    }
    if (event.key === 'Escape') setSidebarOpen(false);
  });
  const closeOverview = () => {
    dom.sessionOverview.hidden = true;
    dom.contextBudget.setAttribute('aria-expanded', 'false');
  };
  const sizeOverview = () => {
    if (dom.sessionOverview.hidden) return;
    const top = dom.sessionOverview.getBoundingClientRect().top;
    const composerTop = dom.composer.getBoundingClientRect().top;
    dom.sessionOverview.style.maxHeight = `${Math.max(0, Math.min(480, window.innerHeight * 0.6, composerTop - top - 8))}px`;
  };
  dom.contextBudget?.addEventListener('click', () => {
    dom.sessionOverview.hidden = !dom.sessionOverview.hidden;
    dom.contextBudget.setAttribute('aria-expanded', String(!dom.sessionOverview.hidden));
    sizeOverview();
  });
  window.addEventListener('resize', sizeOverview);
  document.addEventListener('pointerdown', event => {
    if (!dom.sessionOverview.hidden && !dom.sessionOverview.contains(event.target) && !dom.contextBudget.contains(event.target)) closeOverview();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || dom.sessionOverview.hidden || event.defaultPrevented) return;
    // A modal in the top layer owns Escape and its focus restoration.
    if (document.querySelector('dialog:modal')) return;
    closeOverview();
    dom.contextBudget.focus();
    event.preventDefault();
  });
  dom.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    if (homeMenu.contains(document.activeElement)) return;
    void send(dom.input.value);
  });

  bindFileMentions(dom.input, document.getElementById('file-mentions'), () => state.workspaceId, api);
  dom.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send(dom.input.value);
    }
  });

  dom.input.addEventListener('dragover', event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); });
  dom.input.addEventListener('drop', event => {
    if (event.dataTransfer.files.length) { event.preventDefault(); void addFiles([...event.dataTransfer.files]); }
  });
  document.getElementById('attach-image').addEventListener('click', () => {
    if (!state.busy) document.getElementById('image-input').click();
  });
  document.getElementById('image-input').addEventListener('change', (event) => {
    void addFiles([...event.target.files]);
    event.target.value = '';
  });
  dom.input.addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.items ?? [])]
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile()).filter(Boolean);
    if (files.length) { event.preventDefault(); void addImages(files); }
  });
  dom.input.addEventListener('input', () => {
    resizeInput();
    dom.send.disabled = dom.input.readOnly || state.loadingSession || readingImages || (!dom.input.value.trim() && !pendingImages.length && !(typeof pendingFiles !== 'undefined' && pendingFiles.length));
  });

  dom.stop.addEventListener('click', () => {
    if (compactController?.id === state.sessionId) { compactController.controller.abort(); return; }
    void (async () => {
      const sessionId = state.sessionId;
      const request = state.sessionRequest;
      try {
        const data = await api(`/api/sessions/${encodeURIComponent(sessionId)}`);
        if (!data.activeRun) return;
        await api('/api/runs/cancel', {
          method: 'POST',
          body: JSON.stringify({ sessionId, runId: data.activeRun.runId }),
        });
        if (request === state.sessionRequest) setStatusKey('feedback.stoppingCleanup');
      } catch (error) {
        if (request === state.sessionRequest) showStatus(() => t('feedback.failed', { action: t('feedback.stop'), error: errorMessage(error) }), true);
      }
    })();
  });

  dom.thinkingSelect.addEventListener('change', async () => {
    if (!state.sessionId) return;
    try {
      const { session } = await api(`/api/sessions/${encodeURIComponent(state.sessionId)}`, { method: 'PATCH', body: JSON.stringify({ thinking: dom.thinkingSelect.value }) });
      const index = state.sessions.findIndex((s) => s.id === session.id);
      if (index !== -1) state.sessions[index] = session;
      setStatusKey('feedback.effortSaved');
    } catch (error) {
      dom.thinkingSelect.value = state.sessions.find((s) => s.id === state.sessionId)?.thinking ?? 'default';
      showStatus(() => errorMessage(error), true);
    }
  });
  dom.modelSelect.addEventListener('change', () => {
    void changeModel(dom.modelSelect.value);
  });

  dom.workspaceToggle.addEventListener('click', openFolderPicker);
  document.addEventListener('click', (event) => {
    for (const menu of dom.sessionList.querySelectorAll('.row-menu[open]')) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
  dom.sessionList.addEventListener('keydown', (event) => {
    const menu = event.target.closest('.row-menu');
    if (event.key === 'Escape' && menu?.open) {
      event.stopPropagation();
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });
  document.getElementById('folder-close').addEventListener('click', () => document.getElementById('folder-dialog').close());
  document.getElementById('folder-up').addEventListener('click', () => void browseFolder(folderState.parent));
  document.getElementById('folder-select').addEventListener('click', async () => {
    if (!folderState.path || folderState.loading) return;
    const button = document.getElementById('folder-select');
    button.disabled = true;
    await addWorkspace(folderState.path);
    button.disabled = false;
  });

  dom.workspaceForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void browseFolder(dom.workspacePath.value);
  });

  dom.sidebarToggle.addEventListener('click', () => setSidebarOpen(true));
}

function setSidebarOpen(open) {
  dom.sidebar.classList.toggle('open', open);
  dom.sidebarBackdrop.hidden = !open;
  dom.sidebarToggle.setAttribute('aria-expanded', String(open));
}

function resizeInput() {
  dom.input.style.height = 'auto';
  dom.input.style.height = `${Math.min(dom.input.scrollHeight, 200)}px`;
}

function setBusy(busy) {
  state.busy = busy;
  if (!busy) {
    state.activeRunId = null;
    steeringQueue = [];
    renderSteeringQueue();
  }
  renderImagePreviews();
  dom.send.disabled = dom.input.readOnly || state.loadingSession || readingImages || (!dom.input.value.trim() && !pendingImages.length && !(typeof pendingFiles !== 'undefined' && pendingFiles.length));
  updateSendLabel(dom.send, t, busy);
  document.querySelector('.main').classList.toggle('is-busy', busy);
  for (const control of [dom.workspaceToggle, dom.modelSelect, dom.thinkingSelect, document.getElementById('model-settings-open')]) control.disabled = busy;
  for (const control of dom.workspaceForm.elements) control.disabled = busy;
  for (const menu of dom.sessionList.querySelectorAll('.row-menu[open]')) menu.open = false;
  for (const row of dom.sessionList.querySelectorAll('[data-session-id]')) {
    const active = row.dataset.sessionId === state.sessionId;
    row.classList.toggle('active', active);
    const button = row.querySelector('.session-main');
    if (active) button?.setAttribute('aria-current', 'true');
    else button?.removeAttribute('aria-current');
  }
  dom.stop.hidden = !busy || state.loadingSession;
  dom.send.hidden = false;
  setStatusKey(busy ? 'chat.busy' : 'chat.ready');
}

function showStatus(text, isError) {
  currentStatus = typeof text === 'function' ? text : null;
  dom.status.textContent = typeof text === 'function' ? text() : text;
  dom.status.classList.toggle('error', isError === true);
}

/* ------------------------------------------------------------------ */
/* conversation                                                        */
/* ------------------------------------------------------------------ */

function clearAttachments() {
  attachmentGeneration++;
  pendingImages = [];
  pendingFiles = [];
  renderImagePreviews();
}

function workspaceHistoryMessage(workspace) {
  switch (workspace?.unavailableReason) {
    case 'missing-directory': return 'feedback.historyMissingDirectory';
    case 'unregistered': return 'feedback.historyUnregistered';
    default: return 'feedback.historyUnknown';
  }
}

function renderImagePreviews() {
  const container = document.getElementById('image-previews');
  container.replaceChildren();
  dom.input.readOnly = (!!state.sessionId && state.sessionId === state.unavailableSessionId) || !!state.workspaces.find(w => w.id === state.workspaceId)?.unavailable;
  const notice = document.getElementById('workspace-history-notice');
  const workspace = state.workspaces.find(w => w.id === state.workspaceId);
  notice.hidden = !dom.input.readOnly;
  bindTranslatedText(notice, workspaceHistoryMessage(state.sessionId && state.unresolvedSessionId === state.sessionId ? {unavailableReason:'unregistered'} : workspace));
  dom.send.disabled = dom.input.readOnly || state.loadingSession || readingImages || (!dom.input.value.trim() && !pendingImages.length && !(typeof pendingFiles !== 'undefined' && pendingFiles.length));
  document.getElementById('attach-image').disabled = dom.input.readOnly || state.busy || readingImages || pendingImages.length >= 4;
  pendingImages.forEach((url, index) => {
    const tile = document.createElement('div');
    tile.className = 'attachment-tile';
    const button = document.createElement('button');
    button.className = 'attachment-remove';
    button.type = 'button';
    button.textContent = '×';
    button.disabled = state.busy || readingImages;
    button.title = t('feedback.removeImage');
    button.setAttribute('aria-label', button.title);
    const image = document.createElement('img');
    image.src = url;
    image.alt = t('feedback.pendingImage');
    const preview = document.createElement('button');
    preview.type = 'button';
    preview.className = 'message-image-button';
    preview.setAttribute('aria-label', t('feedback.enlargePending'));
    preview.append(image);
    tile.append(preview, button);
    button.onclick = () => { if (!state.busy && !readingImages) { pendingImages.splice(index, 1); renderImagePreviews(); } };
    container.append(tile);
  });
  const draftFileCount = typeof pendingFiles === 'undefined' ? 0 : pendingFiles.length;
  dom.send.disabled = dom.input.readOnly || state.loadingSession || readingImages || (!dom.input.value.trim() && !pendingImages.length && !draftFileCount);
}

async function addFiles(files) {
  if (dom.input.readOnly || state.busy || readingImages || !state.workspaceId) return;
  const draftFileCount = typeof pendingFiles === 'undefined' ? 0 : pendingFiles.length;
  if (files.length + draftFileCount + pendingImages.length > 4) {
    showStatus(() => t('feedback.fileCount'), true);
    return;
  }
  const generation = attachmentGeneration;
  for (const file of files) {
    if (generation !== attachmentGeneration) break;
    if (!file.size || file.size > 20 * 1024 * 1024) {
      showStatus(() => t('feedback.fileSize'), true);
      continue;
    }
    if (/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      await addImages([file]);
    } else {
      if (typeof pendingFiles !== 'undefined') pendingFiles.push(file);
    }
  }
  renderImagePreviews();
}

async function addImages(files) {
  if (dom.input.readOnly || state.busy || readingImages) return;
  const generation = attachmentGeneration;
  readingImages = true;
  renderImagePreviews();
  try {
    const added = [];
    if (pendingImages.length + files.length > 4) throw apiError({ errorKey: 'feedback.imageCount' });
    for (const file of files) {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || !file.size || file.size > 5 * 1024 * 1024) {
        throw apiError({ errorKey: 'feedback.imageSize' });
      }
      added.push(await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error(t('feedback.imageRead')));
        reader.readAsDataURL(file);
      }));
    }
    if (generation === attachmentGeneration && !state.busy) pendingImages.push(...added);
  } catch (error) { showStatus(() => errorMessage(error), true); }
  finally { readingImages = false; renderImagePreviews(); }
}

let steeringQueue = [];
function renderSteeringQueue() {
  const panel = document.getElementById('steering-queue');
  panel.hidden = steeringQueue.length === 0;
  panel.replaceChildren();
  if (panel.hidden) return;
  const heading = document.createElement('div');
  heading.className = 'steering-heading';
  bindTranslatedText(heading, 'feedback.queuedCount', { count: steeringQueue.length });
  panel.append(heading);
  for (const item of steeringQueue) {
    const row = document.createElement('div');
    row.className = 'steering-item';
    const badge = document.createElement('span');
    badge.className = 'steering-badge';
    bindTranslatedText(badge, 'chat.steer');
    const text = document.createElement('span');
    text.textContent = item.content;
    row.append(badge, text);
    panel.append(row);
  }
}

let steeringRequest = false;
async function sendSteering(content) {
  if (steeringRequest || !state.sessionId || !content) return;
  const sessionId = state.sessionId;
  const request = state.sessionRequest;
  steeringRequest = true;
  const item = { content };
  try {
    const runId = state.activeRunId;
    if (!runId) throw apiError({ errorKey: 'feedback.connecting' });
    steeringQueue.push(item);
    renderSteeringQueue();
    await api('/api/runs/steer', { method: 'POST', body: JSON.stringify({ sessionId, runId, content }) });
    if (request !== state.sessionRequest) return;
    if (dom.input.value.trim() === content) dom.input.value = '';
    resizeInput();
    setStatusKey('feedback.queued');
  } catch (error) {
    if (request === state.sessionRequest) {
      steeringQueue = steeringQueue.filter(entry => entry !== item);
      renderSteeringQueue();
      showStatus(() => errorMessage(error), true);
    }
  } finally { steeringRequest = false; }
}

let compactController;
async function compactSession(command) {
  const id = state.sessionId;
  if (!id || state.busy || state.archived || state.loadingSession || compactController || (command && pendingImages.length)) {
    showStatus(t('activity.compactUnavailable'), true); return;
  }
  const controller = new AbortController();
  compactController = { id, controller };
  const request = state.sessionRequest;
  setBusy(true);
  showStatus(t('activity.compacting'));
  try {
    const result = await requestCompact(`/api/sessions/${encodeURIComponent(id)}/compact`, command?.slice(8).trim(),
      controller.signal, progress => { if (request === state.sessionRequest) showStatus(progress); });
    if (request !== state.sessionRequest) return;
    if (command && dom.input.value.trim() === command) { dom.input.value = ''; resizeInput(); }
    showStatus(t('activity.compactResult', { before: result.tokensBefore, after: result.tokensAfter, seconds: (result.durationMs / 1000).toFixed(1) }));
    void refreshContextBudget();
  } catch (error) {
    if (request === state.sessionRequest) showStatus(controller.signal.aborted ? t('chat.stopped') : errorMessage(error), !controller.signal.aborted);
  } finally {
    compactController = undefined;
    if (request === state.sessionRequest) setBusy(false);
  }
}

async function send(text) {
  const draftFiles = typeof pendingFiles === 'undefined' ? [] : pendingFiles;
  if (state.loadingSession) return;
  if (state.archived || dom.input.readOnly) return;
  const message = text.trim();
  if (/^\/compact(?:\s|$)/.test(message)) { await compactSession(message); return; }
  if (compactController?.id === state.sessionId && compactController) return;
  if (state.busy) { await sendSteering(message); return; }
  if ((message === '' && !pendingImages.length && !draftFiles.length) || state.busy || readingImages) return;
  const images = [...pendingImages];
  const files = [...draftFiles];
  if (state.workspaceId === null) return;
  const request = ++state.sessionRequest;
  const isCurrent = () => request === state.sessionRequest;
  const creatingSession = state.sessionId === null;
  state.creatingSession = creatingSession;

  setBusy(true);
  hideEmpty();
  const userMessage = appendUserMessage(message, images, files.map(file => file.name));
  chatScroll?.beginTurn(userMessage);
  pendingImages = [];
  pendingFiles = [];
  renderImagePreviews();
  dom.input.value = '';
  resizeInput();

  const view = createAssistantView(dom.modelSelect.value || state.defaultModel);
  view.progress = createRunProgress(creatingSession);
  startElapsed(view);
  if (creatingSession) {
    try {
      await createSession();
    } catch (error) {
      showNotice(view, () => t('feedback.failed', { action: t('feedback.create'), error: errorMessage(error) }), true);
      finalizeView(view);
      dom.input.value = message;
      pendingImages = images;
      pendingFiles = files;
      renderImagePreviews();
      resizeInput();
      state.creatingSession = false;
      setBusy(false);
      return;
    }
  }
  state.creatingSession = false;
  setBusy(true);
  const sessionId = state.sessionId;

  view.progress.phase = 'connecting';
  view.lastActivity = performance.now();
  paintProgress(view);
  if (creatingSession) {
    dom.sessionTitle.textContent = message.length > 40 ? `${message.slice(0, 40)}…` : (message || t('feedback.imageMessage'));
  }

  state.controller = new AbortController();
  let receivedDone = false;
  let accepted = false;
  let rejected = false;

  try {
    const attachments = [];
    for (const file of files) {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error(t('feedback.fileRead')));
        reader.readAsDataURL(file);
      });
      const uploaded = await api('/api/uploads', { method: 'POST', body: JSON.stringify({ sessionId, name: file.name, data }), signal: state.controller.signal });
      attachments.push(uploaded.id);
    }
    for await (const event of streamChat(message, state.controller.signal, images, sessionId, attachments)) {
      if (!isCurrent()) break;
      if (event.type === 'run-start') accepted = true;
      handleEvent(event, view);
      if (event.type === 'done') { receivedDone = true; break; }
    }
  } catch (error) {
    if (!isCurrent()) return;
    if (error?.name === 'AbortError') {
      view.aborted = true;
    } else {
      showNotice(view, () => t('feedback.failed', { action: t('feedback.request'), error: errorMessage(error) }), true);
      rejected = !!error.rejected;
    }
  } finally {
    if (!isCurrent()) {
      stopElapsed(view);
      if (view.renderFrame) cancelAnimationFrame(view.renderFrame);
      return;
    }
    if (!view.aborted && (rejected || (!accepted && !receivedDone))) {
      dom.input.value = message;
      pendingImages = images;
      pendingFiles = files;
      resizeInput();
      renderImagePreviews();
    }
    finalizeView(view);
    state.controller = null;
    setBusy(false);
    dom.status.classList.remove('error');
    setStatusKey(view.aborted ? 'chat.stopped' : 'chat.ready');
    void refreshSessions();
    dom.input.focus();
    try {
      const data = await api(`/api/sessions/${encodeURIComponent(sessionId)}`);
      if (!isCurrent()) return;
      if (data.workspaceUnavailable) {
        state.unavailableSessionId = sessionId;
        renderImagePreviews();
      }
      // Keep the finished stream intact unless another run actually needs observing.
      if (data.activeRun) await observeRunningSession(sessionId, data);
      else {
        if (accepted && !receivedDone && !view.aborted && !rejected) renderHistory(data.messages ?? [], data.runs ?? [], data.session.model ?? state.defaultModel, true);
        renderSessionOverview(data);
        dom.sessionTitle.textContent = data.session.title;
        showBlockedRun(sessionId, data.blockedRun);
        if (!accepted && !receivedDone && !rejected && !view.aborted) showStatus(() => t('feedback.uncertain'), true);
      }
    } catch (error) {
      if (isCurrent()) showStatus(() => t('feedback.failed', { action: t('feedback.sync'), error: errorMessage(error) }), true);
    }
  }
}

async function refreshSessions() {
  void refreshWorkspaceContext();
  const request = ++state.sessionsRequest;
  try {
    const { sessions, unreadable = [] } = await api('/api/sessions?scope=registered&includeArchived=true');
    if (request !== state.sessionsRequest) return;
    state.sessionGroups = new Map(state.workspaces.map(workspace => [workspace.id, []]));
    for (const session of sessions) state.sessionGroups.get(session.executionWorkspaceId ?? session.workspaceId)?.push(session);
    state.sessions = state.sessionGroups.get(state.workspaceId) ?? [];
    const current = state.sessions.find((session) => session.id === state.sessionId);
    if (current !== undefined && !state.busy) {
      dom.sessionTitle.textContent = current.title;
      if (Boolean(current.archivedAt) !== Boolean(state.archived)) setArchivedView(Boolean(current.archivedAt));
    }
    renderSessionList();
    if (unreadable.length) showStatus(() => t('feedback.unreadable', { count: unreadable.length, id: unreadable[0] }), true);
  } catch (error) {
    if (request === state.sessionsRequest) showStatus(() => t('feedback.failed', { action: t('feedback.list'), error: errorMessage(error) }), true);
  }
}

async function* streamChat(message, signal, images, sessionId, attachments = []) {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-long-locale': getLocale() },
    body: JSON.stringify({ sessionId, message, images, attachments }),
    signal,
  });

  if (!response.ok) {
    let payload;
    try {
      payload = await response.json();
    } catch {
      /* keep the status text */
    }
    const error = apiError(payload, `HTTP ${response.status}`);
    error.rejected = true;
    throw error;
  }
  if (!response.body) throw apiError({ errorKey: 'feedback.noStream' });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const payload = parseSSEBlock(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      if (payload !== undefined) yield payload;
      boundary = buffer.indexOf('\n\n');
    }
  }

  const tail = parseSSEBlock(buffer);
  if (tail !== undefined) yield tail;
}

function parseSSEBlock(block) {
  const data = block
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n');
  if (data === '') return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */

function clearConversation() {
  setArchivedView(false);
  restoreComposerDraft();
  state.sessionRequest++;
  renderSessionOverview(null);
  chatScroll?.reset();
  dom.messages.replaceChildren(dom.empty);
  dom.empty.hidden = false;
  dom.sessionTitle.textContent = t('nav.new');
  dom.jumpBottom.hidden = true;
  setStatusKey('chat.ready');
  dom.status.classList.remove('error');
}

function showEmpty() {
  if (!dom.messages.contains(dom.empty)) dom.messages.append(dom.empty);
  dom.empty.hidden = false;
}

function hideEmpty() {
  dom.empty.hidden = true;
}

function messageCopyButton(getText) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'message-copy';
  button.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/></svg>';
  const label = document.createElement('span');
  label.setAttribute('role', 'status');
  button.append(label);
  button.title = t('feedback.copyBody');
  button.setAttribute('aria-label', button.title);
  let timer;
  button.addEventListener('click', async () => {
    const text = getText();
    if (!text.trim()) return;
    clearTimeout(timer);
    button.disabled = true;
    try {
      await navigator.clipboard.writeText(text);
      bindTranslatedText(label, 'feedback.copied');
    } catch {
      bindTranslatedText(label, 'feedback.copyFailed');
    } finally {
      button.disabled = false;
      timer = setTimeout(() => { label.textContent = ''; }, 1500);
    }
  });
  return button;
}

function appendUserMessage(text, images = [], attachmentNames = []) {
  const article = document.createElement('article');
  article.className = 'msg user';
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = text;
  for (const url of Array.isArray(images) ? images : []) {
    if (typeof url !== 'string' || !/^data:image\/(png|jpeg|webp|gif);base64,/.test(url)) continue;
    const image = document.createElement('img');
    image.className = 'message-image';
    image.src = url;
    image.alt = t('feedback.image');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'message-image-button';
    button.setAttribute('aria-label', t('feedback.enlarge'));
    button.append(image);
    bubble.append(button);
  }
  for (const name of Array.isArray(attachmentNames) ? attachmentNames : []) {
    const label = document.createElement('div');
    label.className = 'message-attachment';
    label.textContent = `${t('feedback.attachment')}: ${name}`;
    bubble.append(label);
  }
  article.append(bubble);
  if (text.trim()) article.append(messageCopyButton(() => text));
  dom.messages.append(article);
  scrollToBottom(true);
  return article;
}

function appendSystemNotice() {
  const view = createAssistantView();
  return view;
}

function createAssistantView(model) {
  const article = document.createElement('article');
  article.className = 'msg assistant';

  const head = document.createElement('div');
  head.className = 'assistant-head';
  head.innerHTML =
    '<img class="avatar" src="/long-pal.svg" alt="" /><span class="who">Long</span><span class="meta"></span>';

  const throughput = document.createElement('span');
  throughput.className = 'throughput';
  throughput.hidden = true;
  head.append(throughput);

  const reasoning = document.createElement('details');
  reasoning.className = 'reasoning';
  reasoning.hidden = true;
  const reasoningSummary = document.createElement('summary');
  bindTranslatedText(reasoningSummary, 'feedback.reasoning');
  const reasoningText = document.createElement('div');
  reasoningText.className = 'reasoning-text';
  reasoning.append(reasoningSummary, reasoningText);

  const trace = document.createElement('details');
  trace.className = 'tool-trace';
  trace.hidden = true;
  trace.open = false;
  const traceSummary = document.createElement('summary');
  const tools = document.createElement('div');
  tools.className = 'tools';
  trace.append(traceSummary, tools);

  const body = document.createElement('div');
  body.className = 'markdown streaming';

  // Token / timing line under the corresponding answer.
  const stats = document.createElement('div');
  stats.className = 'stats';
  stats.title = t('feedback.usage');
  stats.setAttribute('aria-label', stats.title);
  stats.hidden = true;

  const activity = document.createElement('div');
  activity.className = 'run-activity';
  activity.hidden = true;
  const phase = document.createElement('span');
  phase.setAttribute('role', 'status');
  const quiet = document.createElement('span');
  quiet.className = 'run-quiet';
  quiet.hidden = true;
  bindTranslatedText(quiet, 'feedback.waiting');
  activity.append(phase, quiet);
  const changes = document.createElement('details');
  changes.className = 'file-changes';
  changes.hidden = true;
  const changesSummary = document.createElement('summary');
  const changesList = document.createElement('ul');
  const changesNote = document.createElement('small');
  bindTranslatedText(changesNote, 'feedback.changes');
  changes.append(changesSummary, changesList, changesNote);
  const footer = document.createElement('div');
  footer.className = 'message-footer';
  footer.append(stats);
  article.append(head, reasoning, trace, body, changes, footer, activity);
  dom.messages.append(article);
  scrollToBottom(true);

  const view = {
    article,
    head,
    meta: head.querySelector('.meta'),
    throughput,
    outputTokens: null,
    outputDuration: null,
    outputUnits: 0,
    preparingTools: new Map(),
    model: model ?? '',
    reasoning,
    reasoningText,
    trace,
    traceSummary,
    tools,
    body,
    stats,
    activity,
    phase,
    quiet,
    progress: null,
    lastActivity: 0,
    text: '',
    reasoningBuffer: '',
    toolCards: new Map(),
    changes,
    changesSummary,
    changesList,
    changedFiles: new Map(),
    finalized: false,
    renderFrame: 0,
    lastRenderAt: 0,
    aborted: false,
    startedAt: 0,
    ticker: 0,
  };
  const copy = messageCopyButton(() => view.text);
  copy.hidden = true;
  view.copy = copy;
  footer.append(copy);
  return view;
}

function renderHistory(messages, runs = [], model = '', preserveScroll = false) {
  const following = preserveScroll ? chatScroll?.following ?? true : true;
  const reading = preserveScroll ? chatScroll?.captureReading() : null;
  chatScroll?.reset(following);
  dom.messages.replaceChildren();
  const runByIndex = new Map(runs.map((run) => [run.messageIndex, run]));
  let view;
  const finishHistoryView = () => {
    if (!view) return;
    settleToolCards(view);
    if (view.text !== '') {
      view.body.innerHTML = renderMarkdown(view.text);
      view.copy.hidden = false;
      decorateCodeBlocks(view.body);
    }
    view = undefined;
  };

  for (const [index, message] of messages.entries()) {
    if (message.role === 'user' && message.internal) continue;
    if (message.role === 'user') {
      finishHistoryView();
      appendUserMessage(message.displayContent ?? message.content, message.images, message.attachmentNames);
      const failedRun = runByIndex.get(index);
      if (failedRun) {
        view = createAssistantView(failedRun.model ?? model);
        view.finalized = true;
        view.meta.textContent = failedRun.model ?? model;
        view.body.classList.remove('streaming');
        renderStats(view, failedRun);
        view.historyRunEnded = true;
      }
      continue;
    }
    if (message.role === 'assistant') {
      if (view?.historyRunEnded) finishHistoryView();
      const hasText = typeof message.content === 'string' && message.content.trim() !== '';
      const calls = Array.isArray(message.toolCalls) ? message.toolCalls : [];
      const run = runByIndex.get(index);
      if (!hasText && calls.length === 0 && !message.reasoning && !view) continue;
      // The model can change mid-session; an old answer keeps the model that
      // actually produced it.
      if (!view) {
        view = createAssistantView(run?.model ?? model);
        view.finalized = true;
        view.meta.textContent = view.model;
        view.body.classList.remove('streaming');
      }
      if (hasText) view.text += `${view.text ? '\n\n' : ''}${message.content}`;
      if (typeof message.reasoning === 'string' && message.reasoning !== '') {
        view.reasoning.hidden = false;
        view.reasoningBuffer += `${view.reasoningBuffer ? '\n\n' : ''}${message.reasoning}`;
        view.reasoningText.textContent = view.reasoningBuffer;
      }
      for (const call of calls) addToolCard(view, call);
      if (run !== undefined) {
        view.meta.textContent = run.model ?? model;
        renderStats(view, run);
        paintToolTrace(view, run.durationMs);
        // A terminal tool call can still have a following result message.
        view.historyRunEnded = true;
      }
      continue;
    }
    if (message.role === 'tool') {
      const entry = view?.toolCards.get(message.toolCallId);
      if (entry !== undefined) {
        updateToolCard(entry, {
          isError: message.isError === true,
          content: message.content,
          diagnostic: message.diagnostic,
          failure: message.failure,
          outputPreview: message.outputPreview,
          displayContent: message.displayContent,
          durationMs: 0,
        });
      }
    }
  }
  finishHistoryView();

  if (dom.messages.children.length === 0) showEmpty();
  else hideEmpty();
  // Restore after layout and expansion state are rebuilt, including any needed spacer.
  if (reading) chatScroll.restoreReading(reading, following);
  else chatScroll?.reset(following);
  scrollToBottom(true);
}

function paintProgress(view) {
  if (view.progress === null) return;
  const label = describeRunProgress(view.progress);
  if (view.phase.textContent !== label) view.phase.textContent = label;
}

/** Elapsed-time readout in the message header while a run is streaming. */
function startElapsed(view) {
  if (view.startedAt !== 0 || view.finalized) return;
  view.startedAt = performance.now();
  view.lastActivity = view.startedAt;
  view.activity.hidden = false;
  paintProgress(view);
  const paint = () => {
    if (view.finalized) return;
    const now = performance.now();
    paintProgress(view);
    const elapsed = formatDuration(now - view.startedAt);
    view.quiet.hidden = now - view.lastActivity < 12_000;
    view.meta.textContent = view.model === '' ? elapsed : `${view.model} · ${elapsed}`;
    paintThroughput(view);
    for (const entry of view.toolCards.values()) {
      if (entry.status.dataset.state === 'pending') {
        entry.status.textContent = describeToolWait(now - entry.startedAt);
      }
    }
  };
  paint();
  view.ticker = setInterval(paint, 500);
}

function stopElapsed(view) {
  for (const entry of view.preparingTools.values()) entry.row.remove();
  view.preparingTools.clear();
  if (!view.toolCards.size) view.trace.hidden = true;
  if (view.ticker !== 0) clearInterval(view.ticker);
  view.ticker = 0;
  finishActivity(view.activity);
  view.meta.textContent = view.model;
  paintThroughput(view);
}

function paintThroughput(view) {
  const tokens = view.outputTokens ?? Math.ceil(view.outputUnits);
  const duration = view.outputDuration ?? (view.startedAt ? performance.now() - view.startedAt : 0);
  view.throughput.hidden = tokens === 0 && view.outputTokens === null;
  const speed = duration > 0 ? ` · ${(tokens * 1000 / duration).toFixed(1)} t/s` : '';
  const count = document.createElement('span');
  count.textContent = `↓ ${formatTokens(tokens)}`;
  const badge = document.createElement('span');
  badge.className = 'throughput-speed';
  badge.textContent = speed.replace(/^ · /, '');
  badge.hidden = !speed;
  view.throughput.replaceChildren(count, badge);
  view.throughput.title = view.outputTokens === null
    ? t('feedback.estimatedSpeed')
    : t('feedback.reportedSpeed');
}

/**
 * Token / timing line under an answer.
 *
 * Mirrors the composer footer: `步骤 · in/out tokens · cache · 耗时`, so a run
 * can be compared with the previous one at a glance.
 */
function renderMessageTime(view, at) {
  if (!at) return;
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return;
  let time = view.head.querySelector('.message-time');
  if (!time) {
    time = document.createElement('time');
    time.className = 'message-time';
    view.head.querySelector('.who').after(time);
  }
  time.dateTime = date.toISOString();
  time.title = `${t('chat.replyTime')}: ${date.toLocaleString(getLocale(), { hour12: false })}`;
  const today = date.toDateString() === new Date().toDateString();
  time.textContent = date.toLocaleString(getLocale(), {
    ...(today ? {} : { month: '2-digit', day: '2-digit', ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }),
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function renderStats(view, stats) {
  if (stats === null || typeof stats !== 'object') return;
  if (stats.at) renderMessageTime(view, stats.at);
  if (typeof stats.usage?.outputTokens === 'number') {
    view.outputTokens = stats.usage.outputTokens;
    view.outputDuration = stats.durationMs ?? null;
    paintThroughput(view);
  }
  view.stats.replaceChildren(
    ...describeRun(stats).map((text) => {
      const part = document.createElement('span');
      part.textContent = text;
      return part;
    }),
  );
  view.stats.hidden = view.stats.children.length === 0;
  view.steps = stats.steps;
  if (typeof stats.error === 'string' && stats.error) showNotice(view, runErrorNotice(stats), true);
  paintToolTrace(view, stats.durationMs);
}

function compactTokens(count) {
  if (!Number.isFinite(count) || count < 0) return '—';
  return Intl.NumberFormat(getLocale(),  { notation: 'compact', maximumFractionDigits: 1 }).format(count);
}

function describeRun(stats) {
  const parts = [];

  const usage = stats.usage;
  if (usage !== undefined && usage !== null) {
    parts.push(`↑ ${compactTokens(usage.inputTokens)}`);
    parts.push(`↓ ${compactTokens(usage.outputTokens)}`);
    if (typeof usage.cacheReadTokens === 'number' && usage.cacheReadTokens > 0) {
      parts.push(`R ${compactTokens(usage.cacheReadTokens)}`);
    }
  }

  // Only abnormal endings get words; `stop` / `tool-calls` need none.
  const abnormal = FINISH_LABELS[stats.finishReason] ? t(FINISH_LABELS[stats.finishReason]) : '';
  if (abnormal) parts.push(abnormal);
  return parts;
}

const FINISH_LABELS = {
  length: 'feedback.length',
  'max-steps': 'feedback.steps',
  'content-filter': 'feedback.filter',
  aborted: 'feedback.aborted',
  error: 'feedback.error',
};

function handleEvent(event, view) {
  if (event.type === 'run-start') { state.activeRunId = event.runId; return; }
  if (event.type === 'steer') {
    const index = steeringQueue.findIndex(item => item.content === event.content);
    if (index !== -1) steeringQueue.splice(index, 1);
    renderSteeringQueue();
    const note = document.createElement('div');
    note.className = 'notice';
    bindTranslatedText(note, event.applied ? 'feedback.steeringApplied' : 'feedback.steeringSkipped', { content: event.content });
    view.body.before(note);
    return;
  }
  view.lastActivity = performance.now();
  view.quiet.hidden = true;
  if (event.type === 'text-delta' || event.type === 'reasoning-delta' || event.type === 'tool-call-delta') {
    const fragment = event.type === 'tool-call-delta' ? event.argumentsDelta ?? '' : event.text;
    for (const char of fragment) view.outputUnits += char.codePointAt(0) > 127 ? 1 : 0.25;
  }
  if (view.progress !== null) {
    updateRunProgress(view.progress, event);
    paintProgress(view);
  }
  switch (event.type) {
    case 'step-start': {
      if (event.step > 1 && view.text !== '' && !view.text.endsWith('\n')) view.text += '\n\n';
      setStatusKey('chat.generatingStep', { step: event.step });
      break;
    }
    case 'text-delta': {
      view.text += event.text;
      view.copy.hidden = !view.text.trim();
      if (view.renderFrame === 0) {
        const paint = (now) => {
          // Batch small token chunks instead of reflowing the reply every frame.
          if (now - view.lastRenderAt < 80) {
            view.renderFrame = requestAnimationFrame(paint);
            return;
          }
          view.lastRenderAt = now;
          view.renderFrame = 0;
          updateMarkdown(view.body, view.text, { streaming: true });
          chatScroll?.update();
        };
        view.renderFrame = requestAnimationFrame(paint);
      }
      break;
    }
    case 'reasoning-delta': {
      view.reasoningBuffer += event.text;
      view.reasoning.hidden = false;
      view.reasoningText.textContent = view.reasoningBuffer;
      scrollToBottom(false);
      break;
    }
    case 'tool-call-delta': {
      let entry = view.preparingTools.get(event.index);
      if (!entry) {
        const row = document.createElement('div');
        row.className = 'tool tool-preparing';
        entry = { row, name: '' };
        view.preparingTools.set(event.index, entry);
        view.tools.append(row);
        if (view.trace.hidden) view.trace.open = true;
        view.trace.hidden = false;
        if (view.toolCards.size === 0) bindTranslatedText(view.traceSummary, 'tools.preparing');
      }
      if (event.name) entry.name = event.name;
      const label = `${entry.name || t('feedback.tool')} · ${t('activity.arguments')}`;
      if (entry.row.textContent !== label) entry.row.textContent = label;
      break;
    }
    case 'tool-call': {
      for (const entry of view.preparingTools.values()) entry.row.remove();
      view.preparingTools.clear();
      addToolCard(view, event.call);
      scrollToBottom(false);
      break;
    }
    case 'tool-result': {
      const entry = view.toolCards.get(event.result.call.id) ?? addToolCard(view, event.result.call);
      updateToolCard(entry, event.result);
      paintToolTrace(view);
      scrollToBottom(false);
      break;
    }
    case 'error': {
      showNotice(view, () => t('feedback.runError', { error: event.detailKey ? t(event.detailKey, resolveErrorOptions(event.detailOptions ?? {})) : (event.detail ?? t('feedback.unknown')) }), true);
      break;
    }
    case 'done': {
      applyResult(view, event.result);
      break;
    }
    default:
      break;
  }
}

function paintToolTrace(view, durationMs = view.toolTraceDuration) {
  view.toolTraceDuration = durationMs;
  if (view.toolCards.size === 0) return;
  view.trace.hidden = false;
  const failed = [...view.toolCards.values()].filter(({ status }) => status.dataset.state === 'error').length;
  bindTranslatedText(view.traceSummary, 'tools.trace', { steps: view.steps, tools: view.toolCards.size, failed, duration: typeof durationMs === 'number' ? formatDuration(durationMs) : '' });
}

function addToolCard(view, call) {
  const existing = view.toolCards.get(call.id);
  if (existing) return existing;
  const card = document.createElement('details');
  card.className = 'tool';
  card.dataset.callId = call.id;

  const summary = document.createElement('summary');
  const name = document.createElement('span');
  name.className = 'tool-name';
  name.textContent = call.name;
  const status = document.createElement('span');
  status.className = 'tool-status';
  status.dataset.state = 'pending';
  status.textContent = describeToolWait(0);
  status.title = t('feedback.waitHint');
  const target = document.createElement('span');
  target.className = 'tool-target';
  target.textContent = describeToolTarget(call);
  target.title = target.textContent;
  target.hidden = target.textContent === '';
  summary.append(name, target, status);

  const args = document.createElement('pre');
  args.textContent = JSON.stringify(call.arguments ?? {}, null, 2);

  const output = document.createElement(call.name === 'edit' ? 'div' : 'pre');
  if (call.name === 'edit') output.className = 'edit-output';
  output.hidden = true;

  card.append(summary, args, output);
  view.tools.append(card);

  const entry = { status, output, args, call, view, startedAt: performance.now() };
  view.toolCards.set(call.id, entry);
  if (view.trace.hidden && !view.finalized) view.trace.open = true;
  view.trace.hidden = false;
  paintToolTrace(view);
  return entry;
}

function updateToolCard(entry, result) {
  entry.status.removeAttribute('title');
  entry.status.dataset.state = result.isError ? 'error' : 'ok';
  bindTranslatedText(entry.status, `tools.${result.isError ? 'error' : 'done'}${result.durationMs ? 'Timed' : ''}`, { duration: formatDuration(result.durationMs || 0) });
  entry.output.hidden = false;
  const content = String(result.displayContent ?? result.content ?? '');
  const diff = !result.isError && entry.call.name === 'edit' ? renderEditDiff(content) : null;
  entry.args.hidden = Boolean(diff);
  const diagnostic = result.diagnostic;
  if (result.isError && (diagnostic?.kind === 'timeout' || diagnostic?.kind === 'cancelTimeout') && Number.isFinite(diagnostic.milliseconds)) {
    entry.output.textContent = content;
  } else if (result.failure) {
    const failure = result.failure;
    bindRenderedText(entry.output, () => t('feedback.toolFailed', { tool: entry.call.name, reason: failure.key ? t(failure.key, resolveErrorOptions(failure.options)) : failure.reason }));
  } else if (result.outputPreview && !result.displayContent) {
    const preview = result.outputPreview;
    bindRenderedText(entry.output, () => `${preview.head}\n${t('feedback.outputOmitted', { count: preview.omitted })}\n${preview.tail}`);
  } else if (entry.call.name === 'bash') {
    entry.output.textContent = shellCardContent(content);
  } else if (entry.call.name === 'run_js') {
    entry.output.textContent = codeCardContent(content);
  } else if (diff) entry.output.replaceChildren(diff);
  else if (entry.call.name === 'edit') {
    const text = document.createElement('pre');
    text.textContent = content;
    entry.output.replaceChildren(text);
  } else entry.output.textContent = content;
  if (!result.isError) recordFileChange(entry.view, entry.call);
}

function recordFileChange(view, call) {
  // shortcut: explicit file tools only; use server-side snapshots to cover shell/run_js.
  const args = call.arguments ?? {};
  const operation = ['write', 'edit', 'delete', 'move'].includes(call.name) ? t(`feedback.${call.name}`) : undefined;
  if (!operation) return;
  const path = call.name === 'move' ? args.from : args.path;
  if (typeof path !== 'string' || !path || (call.name === 'move' && typeof args.to !== 'string')) return;
  view.changedFiles.set(path, `${operation}  ${path}${call.name === 'move' ? ` → ${args.to}` : ''}`);
  view.changesList.replaceChildren(...[...view.changedFiles.values()].map((text) => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));
  bindTranslatedText(view.changesSummary, 'tools.changed', { count: view.changedFiles.size });
  view.changes.hidden = false;
}

function settleToolCards(view) {
  // Finishing must not collapse a trace the user is still reading.
  for (const { status } of view.toolCards.values()) {
    if (status.dataset.state === 'pending') {
      status.removeAttribute('title');
      status.dataset.state = 'missing';
      bindTranslatedText(status, 'tools.noResult');
    }
  }
  paintToolTrace(view);
}

function applyResult(view, result) {
  paintToolTrace(view, result.durationMs);
  if (result.aborted) view.aborted = true;
  if (typeof result.error === 'string' && result.error !== '') {
    showNotice(view, runErrorNotice(result), true);
  }
  if (result.usage) renderStats(view, result);
  if (result.finishReason === 'max-steps') {
    showNotice(view, t('feedback.limit', { count: result.steps }), false);
    const sessionId = state.sessionId;
    const resume = document.createElement('button');
    resume.type = 'button';
    resume.className = 'button ghost';
    resume.style.alignSelf = 'flex-start';
    bindTranslatedText(resume, 'feedback.resume');
    resume.addEventListener('click', () => {
      if (state.busy || state.sessionId !== sessionId) return;
      resume.disabled = true;
      void send(t('feedback.continuePrompt'));
    });
    view.article.append(resume);
  }
  if (typeof result.text === 'string' && result.text !== '' && view.text.trim() === '') {
    view.text = result.text;
  }
}

function finalizeView(view) {
  if (!view.head.querySelector('.message-time')) renderMessageTime(view, new Date().toISOString());
  if (view.finalized) return;
  view.finalized = true;
  if (view.renderFrame !== 0) {
    cancelAnimationFrame(view.renderFrame);
    view.renderFrame = 0;
  }

  view.body.classList.remove('streaming');
  view.copy.hidden = !view.text.trim();
  if (view.text.trim() === '') {
    if (view.aborted) {
      bindTranslatedText(view.body, 'feedback.stopped');
    } else if (!view.article.querySelector('.notice')) {
      bindTranslatedText(view.body, 'feedback.empty');
    }
  } else {
    updateMarkdown(view.body, view.text);
    decorateCodeBlocks(view.body);
  }

  if (view.aborted && view.text.trim() !== '') {
    const notice = document.createElement('div');
    notice.className = 'notice';
    bindTranslatedText(notice, 'feedback.generationStopped');
    view.article.append(notice);
  }

  // A run that never delivered `done` (abort, network drop) still gets a timing
  // line, so the answer does not look like it finished instantly.
  if (view.stats.hidden && view.startedAt !== 0) {
    renderStats(view, { durationMs: performance.now() - view.startedAt });
  }
  settleToolCards(view);
  if (view.toolTraceDuration === undefined && view.startedAt !== 0) {
    paintToolTrace(view, performance.now() - view.startedAt);
  }
  stopElapsed(view);

  scrollToBottom(false);
}

function showNotice(view, text, isError) {
  const renderText = typeof text === 'function' ? text : () => text;
  const rendered = renderText();
  const className = isError ? 'notice error' : 'notice';
  if ([...view.article.querySelectorAll('.notice')].some(notice => notice.className === className && notice.textContent === rendered)) return;
  const notice = document.createElement('div');
  notice.className = className;
  bindRenderedText(notice, renderText);
  view.article.append(notice);
  scrollToBottom(true);
}

/* ------------------------------------------------------------------ */
/* code block copy buttons                                             */
/* ------------------------------------------------------------------ */

function decorateCodeBlocks(container) {
  for (const pre of container.querySelectorAll('pre')) {
    if (pre.querySelector('.copy')) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'copy';
    bindTranslatedText(button, 'feedback.copy');
    button.addEventListener('click', async () => {
      const code = pre.querySelector('code')?.textContent ?? '';
      try {
        await navigator.clipboard.writeText(code);
        bindTranslatedText(button, 'feedback.copied');
      } catch {
        bindTranslatedText(button, 'feedback.copyFailed');
      }
      setTimeout(() => {
        bindTranslatedText(button, 'feedback.copy');
      }, 1500);
    });
    pre.append(button);
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function scrollToBottom(force) {
  chatScroll?.request(force);
}

function formatDuration(milliseconds) {
  const value = Number(milliseconds) || 0;
  if (value < 1000) return `${Math.round(value)}ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(1)}s`;
  const minutes = Math.floor(value / 60_000);
  return `${minutes}m${Math.round((value % 60_000) / 1000)}s`;
}

/** Exact token counts with thousands separators: 109568 → 109,568. */
function formatTokens(count) {
  const value = Math.round(Number(count) || 0);
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
