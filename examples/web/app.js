/**
 * Chat client for the harness.
 *
 * State lives in three layers: workspaces (directories), sessions (conversations
 * per workspace, persisted by the server) and the live stream of one run.
 * No framework, no build step.
 */

import { renderMarkdown } from './markdown.js';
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
import { describeContextBudget, summarizeSession } from './session-overview.js';
import { bindSkillSettings } from './skill-settings.js';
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
  list.textContent = '正在读取文件夹…';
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
    const places = [{ name: '⌂ 主目录', path: data.home }, ...data.roots.map((root) => ({ name: root, path: root })), ...state.workspaces];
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
    if (!data.directories.length) list.textContent = '没有子文件夹，可以直接使用当前目录。';
    select.disabled = false;
  } catch (err) {
    if (request !== folderState.request) return;
    list.replaceChildren();
    error.textContent = err.message === 'Not found.'
      ? '目录浏览接口尚未启用，请重启 Long 服务（npm run chat）后重试。'
      : err.message;
  } finally {
    if (request === folderState.request) folderState.loading = false;
  }
}

let pendingImages = [];
let readingImages = false;
let attachmentGeneration = 0;

void init();

async function init() {
  bindEvents();
  bindSkillSettings({ api, workspaceId: () => state.workspaceId });
  bindModelSettings({ api, isBusy: () => state.busy, onSaved: async () => {
    const previous = dom.modelSelect.value;
    await loadInfo();
    if (state.sessionId) {
      if (state.models.includes(previous)) dom.modelSelect.value = previous;
      else dom.modelSelect.add(new Option(`${previous}（已移除，请切换）`, previous, true, true));
    }
    void refreshContextBudget();
    showStatus('模型配置已保存');
  } });
  resizeInput();
  dom.send.disabled = true;
  await loadInfo();
  await loadWorkspaces();
  // Poll only when the sidebar is idle so menus and rename inputs keep focus.
  const pollSidebar = async () => {
    if (!document.hidden && !document.getElementById('home-workspace-menu').open && !dom.sessionList.contains(document.activeElement) && !dom.sessionList.querySelector('.row-menu[open]')) {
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
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`);
  return payload;
}

async function loadInfo() {
  try {
    const info = await api('/api/info');
    if (dom.runtimeSafety) {
      dom.runtimeSafety.hidden = false;
      dom.runtimeSafety.textContent = info.sandbox === 'workspace' ? '受限工作区' : '⚠ 未隔离';
      dom.runtimeSafety.title = info.sandbox === 'workspace' ? '命令执行已禁用' : '本机执行，未启用沙箱隔离；命令与脚本以服务进程权限运行，可修改本机文件';
    }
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
    if (dom.runtimeSafety) {
      dom.runtimeSafety.hidden = false;
      dom.runtimeSafety.textContent = '服务未连接';
      dom.runtimeSafety.title = '无法读取 /api/info';
    }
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
    showStatus(`工作区加载失败：${error.message}`, true);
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
  button.hidden = !!state.sessionId || !workspace?.projectRoot || !!workspace.unavailable || (!!workspace.checkoutRoot && workspace.checkoutRoot !== workspace.path);
  button.textContent = `${workspace?.branch ?? workspace?.name ?? '工作树'} ▾`;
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
  if (workspaceRecoveryPending) return;
  const workspaceId = state.workspaceId, sessionRequest = state.sessionRequest;
  if (workspaceContextInFlight?.workspaceId === workspaceId && workspaceContextInFlight.sessionRequest === sessionRequest && workspaceContextInFlight.request === workspaceContextRequest) return;
  const request = ++workspaceContextRequest;
  workspaceContextInFlight = {workspaceId, sessionRequest, request};
  try {
    const {workspaces} = await api('/api/workspaces');
    if (request !== workspaceContextRequest || workspaceId !== state.workspaceId || sessionRequest !== state.sessionRequest) return;
    state.workspaces = workspaces;
    const workspace = workspaces.find(w => w.id === workspaceId);
    if (workspace && !workspace.unavailable) state.unavailableSessionId = null;
    renderWorkspaceContext(workspace);
    renderCheckoutSelector(workspace);
    renderImagePreviews();
  } catch { /* Keep the last known context if the server is temporarily unreachable. */ }
  finally { if (workspaceContextInFlight?.request === request) workspaceContextInFlight = null; }
}

function renderWorkspaceContext(workspace) {
  if (!workspace) { dom.currentProject.textContent = ''; dom.currentProject.title = ''; return; }
  const project = workspace.projectName ?? workspace.name;
  const checkout = workspace.branch ?? (workspace.projectRoot ? workspace.name : '');
  dom.currentProject.textContent = `${project}${checkout ? ` / ${checkout}` : ''} · ${workspace.path || '执行目录未知（只读历史）'}`;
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
    document.getElementById('folder-error').textContent = `添加失败：${error.message}`;
  }
}

function isLastAvailableWorkspace() {
  return state.workspaces.filter(w => !w.unavailable).length <= 1;
}

async function removeWorkspace(workspaceId) {
  const workspace = state.workspaces.find((entry) => entry.id === workspaceId);
  if (workspace === undefined) return;
  if (isLastAvailableWorkspace()) {
    showStatus('至少保留一个工作区。', true);
    return;
  }
  if (!window.confirm(`移除工作区「${workspace.name}」？会话文件不会删除，只是从列表里去掉。`)) return;

  try {
    await api(`/api/workspaces/${encodeURIComponent(workspace.id)}`, { method: 'DELETE' });
  } catch (error) {
    showStatus(`移除失败：${error.message}`, true);
    return;
  }

  state.workspaces = state.workspaces.filter((entry) => entry.id !== workspace.id);
  state.sessionGroups.delete(workspace.id);
  if (state.workspaceId === workspace.id) await switchWorkspace(state.workspaces[0].id);
  else renderSessionList();
  showStatus('已移除工作区');
}

let modelRequest = 0;
async function changeModel(model) {
  if (state.sessionId === null) {
    showStatus(`新会话将使用 ${model}`);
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
    showStatus(`模型已切换为 ${model}`);
  } catch (error) {
    if (!isCurrent()) return;
    showStatus(`切换失败：${error.message}`, true);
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
    showStatus(`会话加载失败：${error.message}`, true);
  }
}

let newWorkspaceRequestPending = false;
async function startNewSession(workspaceId) {
  if (state.creatingSession || newWorkspaceRequestPending) return;
  const workspace = state.workspaces.find(w => w.id === workspaceId);
  if (!workspace) { showStatus('请先选择工作目录。', true); return; }
  if (!workspace.unavailable) { newSession(workspaceId); return; }
  if (!workspace.path) { showStatus('这份历史没有原目录信息，请通过添加工作区选择目录，新会话不会改绑历史。', true); return; }
  const view = state.sessionRequest;
  newWorkspaceRequestPending = true;
  ++workspaceContextRequest;
  try {
    const {workspace: registered} = await api('/api/workspaces', {method:'POST', body:JSON.stringify({path:workspace.path})});
    ++workspaceContextRequest;
    const index = state.workspaces.findIndex(w => w.id === registered.id);
    if (index < 0) state.workspaces.push(registered);
    else state.workspaces[index] = registered;
    if (view === state.sessionRequest) {
      if (registered.unavailable) throw new Error('当前目录仍不可用，请通过添加工作区选择可用目录。');
      newSession(registered.id);
    }
    renderSessionList();
  } catch (error) {
    if (view === state.sessionRequest) showStatus(`无法在当前目录新建：${error.message}。可通过添加工作区选择其他目录，历史会话保持不变。`, true);
  } finally { newWorkspaceRequestPending = false; }
}

function newSession(workspaceId, carryDraft = false) {
  if (state.creatingSession) return;
  const workspace = state.workspaces.find((entry) => entry.id === workspaceId);
  if (!workspace || workspace.unavailable) { showStatus('请选择可用的工作区。', true); return; }
  const carry = carryDraft && !state.sessionId && (dom.input.value || pendingImages.length);
  if (carry && workspaceId !== state.workspaceId && composerDrafts.has(`new:${workspaceId}`) &&
      !confirm('目标工作区已有未发送草稿。用当前草稿替换它？取消将保留两份草稿并留在当前工作区。')) return;
  if (carryDraft && readingImages) { showStatus('请等待附件读取完成再切换。',true); return; }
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

function renderSessionOverview(data) {
  const button = dom.contextBudget;
  const panel = dom.sessionOverview;
  if (!button || !panel) return;
  delete button.dataset.level;
  button.disabled = !data;
  button.title = data ? '展开或收起会话信息' : '';
  panel.replaceChildren();
  if (!data) {
    button.setAttribute('aria-label', '会话信息');
    button.setAttribute('aria-expanded', 'false');
    panel.hidden = true;
    return;
  }

  const budget = data.contextBudget;
  const estimate = describeContextBudget(budget);
  const format = (value) => value == null ? '—' : value.toLocaleString('zh-CN');
  const percent = (value) => value == null ? '—' : `${value.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}%`;
  const { counts, usage } = summarizeSession(data.messages ?? [], data.runs ?? []);
  button.setAttribute('aria-label', !budget || estimate.inputPercent === null
    ? '会话信息'
    : `上下文 ${percent(estimate.inputPercent)}${estimate.high ? ' · 预警' : ''}`);
  button.title = budget
    ? `估算输入 ${format(budget.estimatedInputTokens)} Token · 上下文窗口 ${format(budget.contextWindow)}${budget.contextWindowSource === 'default' ? '（默认估算）' : ''}；点击查看会话信息`
    : '点击查看会话信息';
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
  }

  group('当前上下文', [
    ['输入估算', format(budget?.estimatedInputTokens)], ['窗口上限', `${format(budget?.contextWindow)}${budget?.contextWindowSource === 'default' ? '（默认 128K，非检测值）' : ''}`],
    ['输入占比', percent(estimate?.inputPercent)], ['输出预留', format(budget?.reservedOutputTokens)],
    ['含预留占比', percent(estimate?.budgetPercent)], ['85% 预警', estimate?.status ?? '暂无法判断'],
  ]);
  const hasUsage = (data.runs?.length ?? 0) > 0;
  group('累计 Token', [
    ['输入', hasUsage ? format(usage.input) : '—'], ['输出', hasUsage ? format(usage.output) : '—'],
    ['缓存读取（已上报）', format(usage.cacheRead)], ['总计（缓存不重复加）', hasUsage ? format(usage.total) : '—'],
  ]);
  group('消息', [
    ['用户', format(counts.user)], ['助手', format(counts.assistant)],
    ['工具调用', format(counts.toolCalls)], ['工具结果', format(counts.toolResults)], ['消息总数', format(counts.total)],
  ]);
  group('会话信息', [
    ['会话 ID', data.session.id], ['项目目录', data.workspace?.path ?? '—'],
    ['当前模型', data.session.model ?? state.defaultModel],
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
  dom.sessionTitle.textContent = selected?.title ?? '加载会话…';
  if (options.quiet !== true) setSidebarOpen(false);
  state.loadingSession = true;
  setBusy(true);
  showStatus('正在加载会话…');
  state.sessionSyncFailed = false;
  const cached = options.quiet === true ? null : getSessionView(sessionId);
  if (cached) renderHistory(cached.messages, cached.runs, cached.model);
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(sessionId)}`);
    if (!isCurrent()) return;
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
      else dom.modelSelect.add(new Option(`${selectedModel}（不可用，请切换）`, selectedModel));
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
      showStatus(`打开会话失败：${error.message}`, true);
    }
  }
}

function showBlockedRun(sessionId, blockedRun) {
  if (!blockedRun) return;
  const view = appendSystemNotice();
  const unknown = blockedRun.reason === 'outcome-unknown';
  showNotice(view, (unknown
    ? '工具中断或上次运行未正常收尾，执行结果不确定。请先检查相关进程是否停止、文件或外部操作是否已生效；不要直接重跑旧命令。'
    : '会话保存失败，结果可能未可靠保存。修复存储问题后可仅重试保存，不会重跑工具；若恢复快照也未写入，需保留数据目录并人工核查。') + (blockedRun.toolHint ? ` 最近工具记录：${blockedRun.toolHint}` : ''), true);
  const action = blockedRun.recoveryAction;
  if (action !== 'acknowledge' && action !== 'retry-save') return;
  const review = action === 'acknowledge';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button ghost';
  button.textContent = review ? '已人工核查，允许继续' : '仅重试保存';
  button.addEventListener('click', async () => {
    if (state.busy || state.sessionId !== sessionId || !confirm(review ? '确认已检查相关进程和副作用，可以安全继续？此操作不会重跑旧命令，也不能撤销已发生的操作。' : '仅重试保存当前结果，不重新执行工具？')) return;
    button.disabled = true;
    try {
      await api(`/api/runs/${action}`,  { method: 'POST', body: JSON.stringify({ sessionId, runId: blockedRun.runId, confirmed: true }) });
      await openSession(sessionId, { quiet: true });
      showStatus(review ? '保护已解除；旧命令不会自动重跑。' : '保存已重试，请查看当前会话保护状态。');
    } catch (error) {
      button.disabled = false;
      showStatus(`解除失败：${error.message}`, true);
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
          appendUserMessage(preview.input.content, preview.input.images);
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
        showNotice(previewView, '本轮预览已达到大小上限，完整结果将在任务结束后显示。');
      }
      showStatus(data.activeRun.cancelling ? '正在停止…' : '任务运行中，正在同步输出…');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } catch (error) {
    if (isCurrent()) {
      state.sessionSyncFailed = true;
      showNotice(appendSystemNotice(), `无法获取运行状态：${error.message}。任务可能仍在后台运行，请重新打开会话。`, true);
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
    const sessions = state.sessionGroups.get(session.workspaceId);
    const index = sessions?.findIndex((entry) => entry.id === sessionId) ?? -1;
    if (index !== -1) sessions[index] = { ...sessions[index], ...session, archivedAt: session.archivedAt };
    if (state.sessionId === sessionId) setArchivedView(Boolean(session.archivedAt));
    renderSessionList();
    showStatus(archived ? '会话已归档，仍可查看历史。' : '会话已恢复。');
    void refreshSessions();
  } catch (error) {
    showStatus(`${archived ? '归档' : '恢复'}失败：${error.message}`, true);
  }
}

async function deleteSession(sessionId) {
  if (state.busy) return;
  if (!window.confirm('删除这个会话？此操作无法撤销。')) return;
  try {
    await api(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  } catch (error) {
    showStatus(`删除失败：${error.message}`, true);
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
  document.getElementById('home-workspace-name').textContent = current?.path ?? '选择目录';
  menu.hidden = !!state.sessionId;
  menu.querySelector('summary').title = current?.path ?? '选择任务工作目录';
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
  if (!items.length) list.textContent = '没有匹配的目录';
  if (current?.projectRoot && !current.unavailable) {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = '选择 Git 分支 / 工作区…';
    button.onclick = () => { menu.open = false; void manageWorktrees(current,true); };
    list.prepend(button);
  }
}

async function manageWorktrees(workspace, selecting = false) {
  if (selecting && state.sessionId) return;
  if (state.creatingSession || readingImages) { showStatus('请等待当前操作完成。',true); return; }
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
  errorBox.textContent = '正在加载…'; search.value = ''; form.reset();
  document.getElementById('worktree-title').textContent = selecting ? '选择 Git 工作区' : '管理 Git 工作区';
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
      errorBox.textContent = '正在处理，请稍候…';
      for (const control of dialog.querySelectorAll('button,input')) control.disabled = true;
      try {
        let result;
        try { result = await post(body); } catch (error) {
          if (!isCurrent() || body.action !== 'remove' || !/contains modified or untracked files|is dirty|containing submodules|包含被 Git 忽略的本地文件/i.test(error.message) || !confirm(`强制移除 ${body.path}？未提交、未跟踪和被 Git 忽略的文件（如 .env）可能永久丢失。`)) throw error;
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
          showStatus('工作区已移除，分支和历史保留。');
          return;
        }
        ({trees} = await api(endpoint));
        if (!isCurrent()) return;
        form.reset(); render();
        errorBox.textContent = body.action === 'remove' ? '工作区已移除，分支和历史保留。' : '操作完成。';
      } catch (error) { if (isCurrent()) errorBox.textContent = error.message; }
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
      const branch=document.createElement('strong'); branch.textContent=tree.branch ?? '分离 HEAD';
      const status=document.createElement('span'); status.className='worktree-status';
      const current=state.workspaces.find(w=>w.id===state.workspaceId)?.path===tree.path;
      status.textContent=[current && '当前',tree.main && '主工作区',tree.locked && '已锁定', !tree.checkoutId && '无法确认工作树身份'].filter(Boolean).join(' · ');
      const path=document.createElement('span'); path.className='worktree-path'; path.textContent=tree.path; path.title=tree.path;
      info.append(branch,status,path); row.append(info);
      if (selecting && tree.checkoutId) {
        const select=document.createElement('button'); select.className='button'; select.textContent=current ? '使用当前' : '选择';
        select.setAttribute('aria-label',`选择 ${tree.branch ?? tree.path}`);
        select.onclick=()=>void perform({action:'select',path:tree.path,checkoutId:tree.checkoutId}); row.append(select);
      }
      if (!selecting && !tree.main && !tree.locked && tree.checkoutId) {
        const remove=document.createElement('button'); remove.className='button worktree-remove'; remove.textContent='移除'; remove.setAttribute('aria-label',`移除 ${tree.branch ?? tree.path}`);
        remove.onclick=()=>{ if(confirm(`移除工作目录 ${tree.path}？分支和对话保留。`)) void perform({action:'remove',path:tree.path,checkoutId:tree.checkoutId}); }; row.append(remove);
      }
      return row;
    }));
    if (!matches.length) list.textContent='没有匹配的工作区';
    };
    search.oninput = render; render(); errorBox.textContent=''; search.focus();
    for (const control of form.elements) control.disabled = false;
    form.onsubmit=e=>{e.preventDefault(); const branch=new FormData(form).get('branch'); void perform({action:'create',branch});};
  } catch (error) { if (isCurrent()) errorBox.textContent = error.message; }
}

function renderSessionList() {
  renderHomeWorkspace();
  const query = dom.sessionSearch.value.trim().toLocaleLowerCase();
  state.sessionGroups.set(state.workspaceId, state.sessions);
  const allSessions = state.workspaces.flatMap((w) => state.sessionGroups.get(w.id) ?? []);
  const archiveToggle = document.getElementById('archived-sessions');
  const archived = archiveToggle.getAttribute('aria-pressed') === 'true';
  document.getElementById('archive-count').textContent = String(allSessions.filter((session) => session.archivedAt).length);
  document.getElementById('archive-label').textContent = archived ? '返回会话' : '已归档';
  const visible = allSessions.filter((session) => Boolean(session.archivedAt) === archived);
  if (archived) visible.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
  const sessions = visible.filter((session) => session.title.toLocaleLowerCase().includes(query));
  dom.sessionCount.textContent = String(visible.length);
  dom.sessionList.replaceChildren(
    ...sessions.map((session) => {
      const item = document.createElement('li');
      item.className = `session${session.id === state.sessionId ? ' active' : ''}`;
      item.dataset.sessionId = session.id;
      item.dataset.workspaceId = session.workspaceId;

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'session-main';
      button.disabled = state.creatingSession;
      if (session.id === state.sessionId) button.setAttribute('aria-current', 'true');
      const title = document.createElement('span');
      title.className = 'session-title';
      title.textContent = session.title;
      title.title = `${session.title}\n${formatTime(session.updatedAt)}`;
      if (session.running) {
        const indicator = document.createElement('span');
        indicator.className = 'running-indicator';
        indicator.setAttribute('role', 'img');
        indicator.setAttribute('aria-label', '正在运行');
        button.append(indicator);
      }
      button.append(title);
      button.addEventListener('click', () => {
        if (session.workspaceId !== state.workspaceId) {
          leaveCurrentView();
          clearAttachments();
          state.workspaceId = session.workspaceId;
          state.sessions = state.sessionGroups.get(session.workspaceId) ?? [];
          const workspace = state.workspaces.find((w) => w.id === session.workspaceId);
          renderWorkspaceContext(workspace);
          storage.set('harness-workspace', session.workspaceId);
        }
        void openSession(session.id);
      });

      const menu = rowMenu(`会话 ${session.title}`, [
        ...(archived ? [] : [
          { label: session.generatingTitle ? '生成中…' : '生成标题', disabled: session.generatingTitle, action: () => generateTitle(session) },
          { label: '重命名', disabled: () => state.busy || session.running, action: () => beginRename(session, title) },
        ]),
        { label: archived ? '恢复' : '归档', disabled: () => session.running || (session.id === state.sessionId && state.busy), action: () => void setSessionArchived(session.id, !archived) },
        { label: '删除', disabled: () => state.busy || session.running, action: () => void deleteSession(session.id) },
      ]);
      item.append(button, menu);
      return item;
    }),
  );
  const projects = new Map();
  for (const w of state.workspaces) {
    const key=w.projectRoot ?? w.path;
    if (!projects.has(key)) projects.set(key, []);
    projects.get(key).push(w);
  }
  for (const members of projects.values()) {
    const workspace = members.find(w=>w.id===state.workspaceId && !w.unavailable) ?? members.find(w=>w.path===w.projectRoot && !w.unavailable) ?? members[0];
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
    summary.title = `${workspace.path}\n${rows.length} 个会话`;
    const list = document.createElement('ul');
    list.className = 'session-list';
    list.append(...rows);
    if (rows.length === 0 && !query) {
      const empty = document.createElement('li');
      empty.className = 'project-empty';
      empty.textContent = '暂无会话';
      list.append(empty);
    }
    const running = (state.sessionGroups.get(workspace.id) ?? []).some((session) => session.running);
    const menu = rowMenu(`项目 ${workspace.name}`, [
      { label: '新会话', disabled: state.creatingSession, action: () => void startNewSession(workspace.id) },
      ...(workspace.projectRoot && !workspace.unavailable ? [{label:'Git 工作区…', disabled:state.creatingSession, action:()=>void manageWorktrees(workspace)}] : []),
      { label: '移除', title: workspace.unavailable ? '历史工作区只读' : '仅从侧栏移除，不删除文件', disabled: workspace.unavailable || running || state.creatingSession || isLastAvailableWorkspace(), action: () => void removeWorkspace(workspace.id) },
    ]);
    menu.classList.add('project-menu');
    details.append(summary, list);
    group.append(details, menu);
    dom.sessionList.append(group);
  }
  if (sessions.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'session-empty';
    empty.textContent = query ? '没有找到匹配的会话' : archived ? '暂无已归档会话' : '还没有会话，开始一个新任务吧';
    dom.sessionList.append(empty);
  }
}

function rowMenu(label, actions) {
  const menu = document.createElement('details');
  menu.className = 'row-menu';
  const summary = document.createElement('summary');
  summary.className = 'icon-button';
  summary.textContent = '⋯';
  summary.setAttribute('aria-label', `${label}操作`);
  summary.title = `${label}操作`;
  const panel = document.createElement('div');
  panel.className = 'row-menu-panel';
  for (const action of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button ghost';
    button.textContent = action.label;
    if (action.title) button.title = action.title;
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
      showStatus(unchanged ? '模型生成的标题与原名相同。' : '标题已更新。');
    }
  } catch (error) {
    showStatus(`生成标题失败：${error.message}`, true);
  } finally {
    session.generatingTitle = false;
    await refreshSessions();
  }
}

function beginRename(session, titleElement) {
  if (state.busy || !titleElement.isConnected) return;
  const input = document.createElement('input');
  input.className = 'session-main session-rename';
  input.setAttribute('aria-label', '会话名称');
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
          showStatus(`重命名失败：${error.message}`, true);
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
  input.addEventListener('blur', () => {
    void finish(true);
  });
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = Date.now();
  const diff = now - date.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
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
  dom.contextBudget?.addEventListener('click', () => {
    dom.sessionOverview.hidden = !dom.sessionOverview.hidden;
    dom.contextBudget.setAttribute('aria-expanded', String(!dom.sessionOverview.hidden));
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
    dom.send.disabled = dom.input.readOnly || state.loadingSession || readingImages || (!dom.input.value.trim() && !pendingImages.length);
  });

  dom.stop.addEventListener('click', () => {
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
        if (request === state.sessionRequest) showStatus('正在停止，等待执行清理…');
      } catch (error) {
        if (request === state.sessionRequest) showStatus(`停止失败：${error.message}`, true);
      }
    })();
  });

  dom.thinkingSelect.addEventListener('change', async () => {
    if (!state.sessionId) return;
    try {
      const { session } = await api(`/api/sessions/${encodeURIComponent(state.sessionId)}`, { method: 'PATCH', body: JSON.stringify({ thinking: dom.thinkingSelect.value }) });
      const index = state.sessions.findIndex((s) => s.id === session.id);
      if (index !== -1) state.sessions[index] = session;
      showStatus('推理强度已保存（接口必须支持 reasoning_effort）');
    } catch (error) {
      dom.thinkingSelect.value = state.sessions.find((s) => s.id === state.sessionId)?.thinking ?? 'default';
      showStatus(error.message, true);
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
  dom.send.disabled = dom.input.readOnly || state.loadingSession || readingImages || (!dom.input.value.trim() && !pendingImages.length);
  dom.send.textContent = busy ? '补充 ↑' : '发送 ↑';
  dom.send.title = busy ? '补充消息' : '发送消息';
  dom.send.setAttribute('aria-label', dom.send.title);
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
  dom.status.textContent = busy ? '生成中…' : '就绪';
}

function showStatus(text, isError) {
  dom.status.textContent = text;
  dom.status.classList.toggle('error', isError === true);
}

/* ------------------------------------------------------------------ */
/* conversation                                                        */
/* ------------------------------------------------------------------ */

function clearAttachments() {
  attachmentGeneration++;
  pendingImages = [];
  renderImagePreviews();
}

function workspaceHistoryMessage(workspace) {
  switch (workspace?.unavailableReason) {
    case 'missing-directory': return '原工作目录已不存在。历史消息已保留，请选择可用工作目录。';
    case 'retired': return workspace.canRecoverLegacy ? '历史工作区尚未确认。若原目录未被删除或替换，可确认并恢复原会话。' : `历史工作区暂不能恢复：${workspace.recoveryError ?? '无法确认原身份'}。历史消息已保留。`;
    case 'identity-mismatch': return '工作树身份已变化。为避免在错误的代码目录执行，当前会话只读。';
    case 'identity-unreadable': return '无法读取工作树身份，请检查 Git 元数据及目录权限。历史消息已保留。';
    case 'unregistered': return '此会话的工作区注册记录缺失，无法确认执行目录。历史消息可查看，但不能发送；不会自动绑定到当前项目。';
    default: return '无法确认此会话的工作目录。历史消息已保留。';
  }
}

let workspaceRecoveryPending = false;
async function recoverHistoryWorkspace(workspace) {
  if (state.busy || state.creatingSession || workspaceRecoveryPending || !workspace.canRecoverLegacy) return;
  if (!confirm(`确认 ${workspace.path} 是此会话原来的目录，且未被删除后重建或替换？恢复后会继续在该目录执行。`)) return;
  workspaceRecoveryPending = true;
  ++workspaceContextRequest;
  const view = state.sessionRequest;
  renderImagePreviews();
  try {
    const response = await fetch('/api/workspaces');
    if (!response.ok) throw new Error('无法获取恢复凭证。');
    const token = response.headers.get('x-long-settings-token');
    if (!token) throw new Error('服务版本不支持恢复，请重启服务。');
    await api(`/api/workspaces/${encodeURIComponent(workspace.id)}/recover`, {
      method:'POST', headers:{'x-long-settings-token':token}, body:JSON.stringify({confirmExistingDirectory:true}),
    });
    ++workspaceContextRequest;
    const {workspaces} = await api('/api/workspaces');
    ++workspaceContextRequest;
    state.workspaces = workspaces;
    if (state.workspaceId === workspace.id && view === state.sessionRequest) {
      const recovered = workspaces.find(w => w.id === workspace.id);
      if (recovered && !recovered.unavailable) state.unavailableSessionId = null;
      renderWorkspaceContext(recovered);
    }
    renderSessionList(); renderImagePreviews();
    if (view === state.sessionRequest) showStatus('原工作区已恢复，历史会话可以继续。');
  } catch (error) { if (view === state.sessionRequest) showStatus(error.message,true); }
  finally { workspaceRecoveryPending = false; renderImagePreviews(); }
}

function renderImagePreviews() {
  const container = document.getElementById('image-previews');
  container.replaceChildren();
  dom.input.readOnly = (!!state.sessionId && state.sessionId === state.unavailableSessionId) || !!state.workspaces.find(w => w.id === state.workspaceId)?.unavailable;
  const notice = document.getElementById('workspace-history-notice');
  const workspace = state.workspaces.find(w => w.id === state.workspaceId);
  notice.hidden = !dom.input.readOnly;
  notice.textContent = workspaceHistoryMessage(workspace);
  if (dom.input.readOnly && workspace?.canRecoverLegacy) {
    const recover = document.createElement('button');
    recover.type = 'button'; recover.className = 'button'; recover.textContent = '确认原目录并恢复';
    recover.disabled = state.busy || state.creatingSession || workspaceRecoveryPending;
    recover.onclick = () => void recoverHistoryWorkspace(workspace);
    notice.append(' ', recover);
  }
  dom.send.disabled = dom.input.readOnly || state.loadingSession || readingImages || (!dom.input.value.trim() && !pendingImages.length);
  document.getElementById('attach-image').disabled = dom.input.readOnly || state.busy || readingImages || pendingImages.length >= 4;
  pendingImages.forEach((url, index) => {
    const tile = document.createElement('div');
    tile.className = 'attachment-tile';
    const button = document.createElement('button');
    button.className = 'attachment-remove';
    button.type = 'button';
    button.textContent = '×';
    button.disabled = state.busy || readingImages;
    button.title = '移除图片';
    button.setAttribute('aria-label', '移除图片');
    const image = document.createElement('img');
    image.src = url;
    image.alt = '待发送截图';
    const preview = document.createElement('button');
    preview.type = 'button';
    preview.className = 'message-image-button';
    preview.setAttribute('aria-label', '放大查看待发送图片');
    preview.append(image);
    tile.append(preview, button);
    button.onclick = () => { if (!state.busy && !readingImages) { pendingImages.splice(index, 1); renderImagePreviews(); } };
    container.append(tile);
  });
  dom.send.disabled = dom.input.readOnly || state.loadingSession || readingImages || (!dom.input.value.trim() && !pendingImages.length);
}

async function addFiles(files) {
  if (dom.input.readOnly || state.busy || readingImages || !state.workspaceId) return;
  if (files.length > 4) { showStatus('一次最多选择 4 个文件。', true); return; }
  const generation = attachmentGeneration;
  const workspaceId = state.workspaceId;
  for (const file of files) {
    if (generation !== attachmentGeneration || state.workspaceId !== workspaceId) break;
    if (/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { await addImages([file]); continue; }
    readingImages = true;
    renderImagePreviews();
    try {
      if (!file.size || file.size > 20 * 1024 * 1024) throw new Error('文件必须在 20 MiB 以内且不能为空。');
      showStatus(`上传中：${file.name}`);
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('文件读取失败。'));
        reader.readAsDataURL(file);
      });
      const uploaded = await api('/api/uploads', { method: 'POST', body: JSON.stringify({ workspaceId, name: file.name, data }) });
      if (generation === attachmentGeneration && state.workspaceId === workspaceId) {
        dom.input.value += `${dom.input.value ? '\n' : ''}附件：${uploaded.path}`;
        dom.input.dispatchEvent(new Event('input'));
        showStatus(`已上传：${file.name}`);
      }
    } catch (error) { showStatus(error.message, true); }
    finally { readingImages = false; renderImagePreviews(); }
  }
}

async function addImages(files) {
  if (dom.input.readOnly || state.busy || readingImages) return;
  const generation = attachmentGeneration;
  readingImages = true;
  renderImagePreviews();
  try {
    const added = [];
    if (pendingImages.length + files.length > 4) throw new Error('最多发送 4 张图片。');
    for (const file of files) {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || !file.size || file.size > 5 * 1024 * 1024) {
        throw new Error('请选择不超过 5 MiB 的 PNG/JPEG/WebP/GIF 图片。');
      }
      added.push(await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('图片读取失败。'));
        reader.readAsDataURL(file);
      }));
    }
    if (generation === attachmentGeneration && !state.busy) pendingImages.push(...added);
  } catch (error) { showStatus(error.message, true); }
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
  heading.textContent = `Queued · ${steeringQueue.length}`;
  panel.append(heading);
  for (const item of steeringQueue) {
    const row = document.createElement('div');
    row.className = 'steering-item';
    const badge = document.createElement('span');
    badge.className = 'steering-badge';
    badge.textContent = 'steer';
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
    if (!runId) throw new Error('正在连接任务，请稍后补充。');
    steeringQueue.push(item);
    renderSteeringQueue();
    await api('/api/runs/steer', { method: 'POST', body: JSON.stringify({ sessionId, runId, content }) });
    if (request !== state.sessionRequest) return;
    if (dom.input.value.trim() === content) dom.input.value = '';
    resizeInput();
    showStatus('补充已排队，下一步生效。');
  } catch (error) {
    if (request === state.sessionRequest) {
      steeringQueue = steeringQueue.filter(entry => entry !== item);
      renderSteeringQueue();
      showStatus(error.message, true);
    }
  } finally { steeringRequest = false; }
}

async function send(text) {
  if (state.loadingSession) return;
  if (state.archived || dom.input.readOnly) return;
  const message = text.trim();
  if (state.busy) { await sendSteering(message); return; }
  if ((message === '' && !pendingImages.length) || state.busy || readingImages) return;
  const images = [...pendingImages];
  if (state.workspaceId === null) return;
  const request = ++state.sessionRequest;
  const isCurrent = () => request === state.sessionRequest;
  const creatingSession = state.sessionId === null;
  state.creatingSession = creatingSession;

  setBusy(true);
  hideEmpty();
  const userMessage = appendUserMessage(message, images);
  chatScroll?.beginTurn(userMessage);
  pendingImages = [];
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
      showNotice(view, `创建会话失败：${error.message}`, true);
      finalizeView(view);
      dom.input.value = message;
      pendingImages = images;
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

  view.progress.phase = '正在连接';
  view.lastActivity = performance.now();
  paintProgress(view);
  if (creatingSession) {
    dom.sessionTitle.textContent = message.length > 40 ? `${message.slice(0, 40)}…` : (message || '图片消息');
  }

  state.controller = new AbortController();
  let receivedDone = false;
  let accepted = false;
  let rejected = false;

  try {
    for await (const event of streamChat(message, state.controller.signal, images, sessionId)) {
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
      showNotice(view, `请求失败：${error instanceof Error ? error.message : String(error)}`, true);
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
      resizeInput();
      renderImagePreviews();
    }
    finalizeView(view);
    state.controller = null;
    setBusy(false);
    dom.status.classList.remove('error');
    dom.status.textContent = view.aborted ? '已停止' : '就绪';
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
        if (!accepted && !receivedDone && !rejected && !view.aborted) showStatus('无法确认请求是否被接收。内容已保留，请核查会话后再发送，避免重复操作。', true);
      }
    } catch (error) {
      if (isCurrent()) showStatus(`无法同步会话状态：${error.message}`, true);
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
    for (const session of sessions) state.sessionGroups.get(session.workspaceId)?.push(session);
    state.sessions = state.sessionGroups.get(state.workspaceId) ?? [];
    const current = state.sessions.find((session) => session.id === state.sessionId);
    if (current !== undefined && !state.busy) {
      dom.sessionTitle.textContent = current.title;
      if (Boolean(current.archivedAt) !== Boolean(state.archived)) setArchivedView(Boolean(current.archivedAt));
    }
    renderSessionList();
    if (unreadable.length) showStatus(`有 ${unreadable.length} 个会话文件无法读取，原文件已保留。请检查 sessions/${unreadable[0]}.json。`, true);
  } catch (error) {
    if (request === state.sessionsRequest) showStatus(`无法读取会话列表：${error.message}`, true);
  }
}

async function* streamChat(message, signal, images, sessionId) {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, message, images }),
    signal,
  });

  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const payload = await response.json();
      if (payload?.error) detail = payload.error;
    } catch {
      /* keep the status text */
    }
    const error = new Error(detail);
    error.rejected = true;
    throw error;
  }
  if (!response.body) throw new Error('响应没有可读的流。');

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
  dom.sessionTitle.textContent = '新会话';
  dom.jumpBottom.hidden = true;
  dom.status.textContent = '就绪';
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
  button.title = '复制正文';
  button.setAttribute('aria-label', '复制正文');
  let timer;
  button.addEventListener('click', async () => {
    const text = getText();
    if (!text.trim()) return;
    clearTimeout(timer);
    button.disabled = true;
    try {
      await navigator.clipboard.writeText(text);
      label.textContent = '已复制';
    } catch {
      label.textContent = '复制失败';
    } finally {
      button.disabled = false;
      timer = setTimeout(() => { label.textContent = ''; }, 1500);
    }
  });
  return button;
}

function appendUserMessage(text, images = []) {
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
    image.alt = '用户发送的图片';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'message-image-button';
    button.setAttribute('aria-label', '放大查看图片');
    button.append(image);
    bubble.append(button);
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
    '<img class="avatar" src="/dragon.svg" alt="" /><span class="who">Long</span><span class="meta"></span>';

  const throughput = document.createElement('span');
  throughput.className = 'throughput';
  throughput.hidden = true;
  head.append(throughput);

  const reasoning = document.createElement('details');
  reasoning.className = 'reasoning';
  reasoning.hidden = true;
  const reasoningSummary = document.createElement('summary');
  reasoningSummary.textContent = '思考过程';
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
  stats.title = '此次回复：↑ 输入 Token · ↓ 输出 Token · R 缓存读取 Token（已包含在输入中）；多次模型调用合计。';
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
  quiet.textContent = '等待响应…';
  activity.append(phase, quiet);
  const changes = document.createElement('details');
  changes.className = 'file-changes';
  changes.hidden = true;
  const changesSummary = document.createElement('summary');
  const changesList = document.createElement('ul');
  const changesNote = document.createElement('small');
  changesNote.textContent = '仅展示文件工具操作，不含命令或脚本产生的变更。';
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
      appendUserMessage(message.content, message.images);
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
    ? '输出量按流式文本估算；速度为整轮平均，含工具等待'
    : '输出量来自模型用量统计；速度为整轮平均，含工具等待';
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
  time.title = `回复时间：${date.toLocaleString('zh-CN', { hour12: false })}`;
  const today = date.toDateString() === new Date().toDateString();
  time.textContent = date.toLocaleString('zh-CN', {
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
  if (typeof stats.error === 'string' && stats.error) showNotice(view, `运行出错：${stats.error}`, true);
  paintToolTrace(view, stats.durationMs);
}

function compactTokens(count) {
  if (!Number.isFinite(count) || count < 0) return '—';
  return Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(count);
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
  const abnormal = FINISH_LABELS[stats.finishReason];
  if (abnormal !== undefined) parts.push(abnormal);
  return parts;
}

const FINISH_LABELS = {
  length: '达到输出上限',
  'max-steps': '达到步数上限',
  'content-filter': '内容被过滤',
  aborted: '已中止',
  error: '出错',
};

function handleEvent(event, view) {
  if (event.type === 'run-start') { state.activeRunId = event.runId; return; }
  if (event.type === 'steer') {
    const index = steeringQueue.findIndex(item => item.content === event.content);
    if (index !== -1) steeringQueue.splice(index, 1);
    renderSteeringQueue();
    const note = document.createElement('div');
    note.className = 'notice';
    note.textContent = `${event.applied ? '补充已接收' : '补充未执行，已保留到历史'}：${event.content}`;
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
      dom.status.textContent = `生成中… 第 ${event.step} 步`;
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
        if (view.toolCards.size === 0) view.traceSummary.textContent = '准备工具调用';
      }
      if (event.name) entry.name = event.name;
      const label = `${entry.name || '工具'} 正在生成参数…`;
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
      showNotice(view, `运行出错：${event.detail ?? '未知错误'}`, true);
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
  view.traceSummary.textContent = [
    view.steps ? `${view.steps} 轮调用` : '',
    view.toolCards.size ? `${view.toolCards.size} 次工具调用` : '',
    failed ? `${failed} 次失败` : '',
    typeof durationMs === 'number' ? `耗时 ${formatDuration(durationMs)}` : '',
  ].filter(Boolean).join(' · ');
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
  status.title = '计时从本页面收到工具调用起算；等待时间不代表执行进度，可用停止按钮请求取消';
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
  entry.status.textContent = result.isError
    ? `失败${result.durationMs ? ` · ${formatDuration(result.durationMs)}` : ''}`
    : `完成${result.durationMs ? ` · ${formatDuration(result.durationMs)}` : ''}`;
  entry.output.hidden = false;
  const content = String(result.content ?? '');
  const diff = !result.isError && entry.call.name === 'edit' ? renderEditDiff(content) : null;
  entry.args.hidden = Boolean(diff);
  if (diff) entry.output.replaceChildren(diff);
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
  const operation = { write: '写入', edit: '编辑', delete: '删除', move: '移动' }[call.name];
  if (!operation) return;
  const path = call.name === 'move' ? args.from : args.path;
  if (typeof path !== 'string' || !path || (call.name === 'move' && typeof args.to !== 'string')) return;
  view.changedFiles.set(path, `${operation}  ${path}${call.name === 'move' ? ` → ${args.to}` : ''}`);
  view.changesList.replaceChildren(...[...view.changedFiles.values()].map((text) => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));
  view.changesSummary.textContent = `文件修改 · ${view.changedFiles.size} 项`;
  view.changes.hidden = false;
}

function settleToolCards(view) {
  // Finishing must not collapse a trace the user is still reading.
  for (const { status } of view.toolCards.values()) {
    if (status.dataset.state === 'pending') {
      status.removeAttribute('title');
      status.dataset.state = 'missing';
      status.textContent = '未收到结果';
    }
  }
  paintToolTrace(view);
}

function applyResult(view, result) {
  paintToolTrace(view, result.durationMs);
  if (result.aborted) view.aborted = true;
  if (typeof result.error === 'string' && result.error !== '') {
    showNotice(view, `运行出错：${result.error}`, true);
  }
  if (result.usage) renderStats(view, result);
  if (result.finishReason === 'max-steps') {
    showNotice(view, `已达到本次运行上限（${result.steps} 轮），任务可能尚未完成。可以保留上下文继续。`, false);
    const sessionId = state.sessionId;
    const resume = document.createElement('button');
    resume.type = 'button';
    resume.className = 'button ghost';
    resume.style.alignSelf = 'flex-start';
    resume.textContent = '继续任务 →';
    resume.addEventListener('click', () => {
      if (state.busy || state.sessionId !== sessionId) return;
      resume.disabled = true;
      void send('继续完成上一个任务。先根据已有工具结果确认进度，从尚未完成的步骤继续，不要重复已完成的操作；完成修改后运行相关测试并报告结果。');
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
      view.body.textContent = '（已停止）';
    } else if (!view.article.querySelector('.notice')) {
      view.body.textContent = '（没有返回内容）';
    }
  } else {
    updateMarkdown(view.body, view.text);
    decorateCodeBlocks(view.body);
  }

  if (view.aborted && view.text.trim() !== '') {
    const notice = document.createElement('div');
    notice.className = 'notice';
    notice.textContent = '已停止生成';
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
  const className = isError ? 'notice error' : 'notice';
  if ([...view.article.querySelectorAll('.notice')].some(notice => notice.className === className && notice.textContent === text)) return;
  const notice = document.createElement('div');
  notice.className = className;
  notice.textContent = text;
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
    button.textContent = '复制';
    button.addEventListener('click', async () => {
      const code = pre.querySelector('code')?.textContent ?? '';
      try {
        await navigator.clipboard.writeText(code);
        button.textContent = '已复制';
      } catch {
        button.textContent = '复制失败';
      }
      setTimeout(() => {
        button.textContent = '复制';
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
