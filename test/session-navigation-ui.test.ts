import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext as evaluate } from 'node:vm';
import { t } from '../examples/web/i18n.js';
import { bindTranslatedText, bindTranslatedAttribute, bindRenderedAttribute } from '../examples/web/tool-locale.js';
const runInNewContext = (code: string, context: object) => evaluate(code, Object.assign(context, { t, bindTranslatedText, bindTranslatedAttribute, bindRenderedAttribute, bindRenderedText(node: {textContent: string}, render: () => string) { node.textContent = render(); }, setStatusKey() {} }));

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
function functionSource(name: string): string {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0);
  const end = source.indexOf('\n}', start) + 2;
  const dependencies = name === 'newSession' || name === 'renderSessionList' ? functionSource('renderWorkspaceContext') + '\n' : '';
  return dependencies + source.slice(start, end);
}

test('a worktree draft keeps text and images and cannot target retired history', () => {
  const state = {workspaceId:'old',sessionId:null,workspaces:[{id:'next'},{id:'gone',unavailable:true}],sessionGroups:new Map(),collapsedWorkspaces:new Set()};
  const input = {value:'draft',focus() {}};
  const context = {state,dom:{input,currentProject:{}},readingImages:false,pendingImages:['image'],composerKey:'new:old',composerDrafts:new Map(), showStatus(){}, leaveCurrentView(){},clearAttachments(){throw Error('lost images');},restoreComposerDraft(){},storage:{set(){}},clearConversation(){},renderSessionList(){},setSidebarOpen(){}};
  runInNewContext(`${functionSource('newSession')}\nnewSession('gone',true);`,context);
  assert.equal(state.workspaceId,'old');
  context.composerDrafts.set('new:next','another draft');
  Object.assign(context,{confirm:()=>false});
  runInNewContext(`${functionSource('newSession')}\nnewSession('next',true);`,context);
  assert.equal(state.workspaceId,'old'); assert.equal(context.composerDrafts.get('new:next'),'another draft');
  Object.assign(context,{confirm:()=>true});
  runInNewContext(`${functionSource('newSession')}\nnewSession('next',true);`,context);
  assert.equal(state.workspaceId,'next'); assert.equal(context.composerKey,'new:next'); assert.equal(input.value,'draft');
});

test('worktree selection is draft-only and management does not navigate', () => {
  const body = functionSource('manageWorktrees');
  assert.match(body,/selecting && state.sessionId/);
  assert.match(body,/selecting && result.workspace/);
  assert.match(body,/worktree-search/);
  assert.match(body,/bindRenderedText\(errorBox, \(\) => errorMessage\(error\)\)/);
  const home = functionSource('renderHomeWorkspace');
  assert.match(home,/menu.hidden = !!state.sessionId/);
  assert.match(home,/newSession\(workspace.id,true\)/);
});

test('sidebar keeps one primary new-chat entry and project actions in menus', () => {
  const html = readFileSync(new URL('../examples/web/index.html', import.meta.url), 'utf8');
  assert.equal((html.match(/id="new-session"/g) ?? []).length, 1);
  assert.ok(source.includes("document.getElementById('new-session').addEventListener('click', () => void startNewSession(state.workspaceId))"));
  const render = functionSource('renderSessionList');
  assert.ok(render.includes("{ label: 'nav.new', disabled: state.creatingSession, action: () => void startNewSession(workspace.id) }"));
  assert.ok(!render.includes('project-new'));
});

test('unavailable project permits removal while the last available project stays protected', () => {
  for (const unavailable of [true, false]) {
    const node = (): any => ({ children: [], dataset: {}, classList: { add() {} },
      append(...children: any[]) { this.children.push(...children); },
      replaceChildren(...children: any[]) { this.children = children; }, addEventListener() {}, setAttribute() {}, getAttribute() { return 'false'; } });
    const workspace = { id: 'history', path: '/history', name: 'History', unavailable };
    const menus: any[][] = [];
    runInNewContext(`${functionSource('remainingWorkspacesAfterRemoval')}\n${functionSource('isLastAvailableWorkspace')}\n${functionSource('renderSessionList')}\nrenderSessionList();`, {
      state: { workspaces: [workspace, { id: 'live', path: '/live', name: 'Live' }], workspaceId: 'live', sessions: [], sessionGroups: new Map(), collapsedWorkspaces: new Set(), creatingSession: false },
      dom: { sessionSearch: { value: '' }, sessionCount: node(), sessionList: node() },
      document: { getElementById: node, createElement: node }, renderHomeWorkspace() {},
      rowMenu(_label: string, actions: any[]) { menus.push(actions); return node(); },
    });
    const [historyRemove, liveRemove] = menus.map(actions => actions.find(action => action.label === 'settings.remove'));
    assert.ok(historyRemove && liveRemove, 'both workspace menus must contain a remove action');
    assert.equal(Boolean(historyRemove.disabled), false);
    assert.equal(historyRemove.title, 'settings.sidebarOnly');
    assert.equal(Boolean(liveRemove.disabled), unavailable);
  }
});

test('removal excludes all hidden project rows and selects a remaining available directory', async () => {
  const state = { workspaceId: 'checkout', workspaces: [
    {id:'root', path:'/root', projectRoot:'/root'}, {id:'checkout', path:'/checkout', projectRoot:'/root'},
    {id:'missing', path:'/missing', unavailable:true},
  ], sessionGroups: new Map([['root', []], ['checkout', []]]) };
  let switched: string | undefined;
  let deletes = 0;
  const context = {state, workspaceContextRequest:0, window:{confirm:()=>true}, showStatus(){}, renderSessionList(){},
    async switchWorkspace(id:string) { switched = id; },
    async api(_url:string, options?:{method:string}) { if (options?.method==='DELETE') deletes++; },
  };
  const remove = runInNewContext(`${functionSource('remainingWorkspacesAfterRemoval')}\n${functionSource('isLastAvailableWorkspace')}\n${functionSource('removeWorkspace')}\nremoveWorkspace;`, context);
  await remove('root');
  assert.equal(deletes, 0);
  state.workspaces.push({id:'live',path:'/live',projectRoot:'/live'});
  await remove('root');
  assert.equal(deletes, 1);
  assert.deepEqual(Array.from(state.workspaces, w => w.id), ['missing','live']);
  assert.equal(state.sessionGroups.has('checkout'), false);
  assert.equal(switched, 'live');
});

test('busy changes update existing sidebar selection without rebuilding the list', () => {
  const body = functionSource('setBusy');
  assert.doesNotMatch(body, /renderSessionList\(/);
  assert.match(body, /row.classList.toggle\('active', active\)/);
  assert.match(body, /state.loadingSession/);
});

test('row menu checks current busy state when opened and clicked', () => {
  let busy = false;
  let actions = 0;
  const elements: any[] = [];
  const context = {
    document: { createElement: () => {
      const element = { dataset: {}, disabled: false, handlers: {} as Record<string, () => void>,
        setAttribute() {}, append() {}, addEventListener(name: string, handler: () => void) { this.handlers[name] = handler; } };
      elements.push(element);
      return element;
    } },
    actions: [{ label: 'delete', disabled: () => busy, action: () => actions++ }],
  };
  runInNewContext(`${functionSource('rowMenu')}\nrowMenu(() => 'session', actions);`, context);
  const menu = elements[0];
  const button = elements[3];
  busy = true;
  menu.handlers.toggle();
  assert.equal(button.disabled, true);
  button.handlers.click();
  assert.equal(actions, 0);
  busy = false;
  menu.handlers.toggle();
  assert.equal(button.disabled, false);
  button.handlers.click();
  assert.equal(actions, 1);
});

test('leaving a running view disconnects its stream without cancelling the server task', () => {
  let aborted = 0;
  const state = { sessionRequest: 4, controller: { abort: () => aborted++ }, busy: true };
  runInNewContext(`${functionSource('leaveCurrentView')}\nleaveCurrentView();`, {
    state, setBusy: (busy: boolean) => { state.busy = busy; },
  });
  assert.equal(aborted, 1);
  assert.equal(state.sessionRequest, 5);
  assert.equal(state.controller, null);
  assert.equal(state.busy, false);
});

test('a stale running-session poll cannot render or unlock the new view', async () => {
  let resolve!: (value: unknown) => void;
  const pending = new Promise((done) => { resolve = done; });
  const state = { sessionRequest: 1, sessionId: 'a' };
  const busy: boolean[] = [];
  const unexpected = () => assert.fail('stale poll changed the view');
  const polling = runInNewContext(`${functionSource('observeRunningSession')}\nobserveRunningSession('a');`, {
    state, api: () => pending, setBusy: (value: boolean) => busy.push(value),
    refreshSessions: () => {}, renderHistory: unexpected, renderSessionOverview: unexpected,
    showNotice: unexpected, appendSystemNotice: unexpected, showStatus: unexpected,
  });
  state.sessionRequest++;
  state.sessionId = 'b';
  resolve({ activeRun: null });
  await polling;
  assert.deepEqual(busy, [true]);
});

test('failed run polling allows reopening the selected session', async () => {
  const state = { sessionRequest: 1, sessionId: 'a', sessionSyncFailed: false };
  await runInNewContext(`${functionSource('observeRunningSession')}\nobserveRunningSession('a');`, {
    state, api: async () => { throw new Error('offline'); },
    setBusy() {}, refreshSessions() {}, showNotice() {}, appendSystemNotice() {},
  });
  assert.equal(state.sessionSyncFailed, true);
});

test('switching restores the initial preview before polling again', async () => {
  const state = { sessionRequest: 1, sessionId: 'a', defaultModel: 'test' };
  let renders = 0;
  let polls = 0;
  const initialData = { session: { model: 'test' }, activeRun: { runId: 'run-a', preview: { bytes: 1, input: { content: 'hello' }, events: [] } } };
  await runInNewContext(`${functionSource('observeRunningSession')}\nobserveRunningSession('a', initialData);`, {
    state, initialData,
    api: () => { polls++; assert.fail('unnecessary initial poll'); },
    setBusy() {}, refreshSessions() {}, renderHistory: () => renders++,
    hideEmpty() {}, appendUserMessage() {}, createAssistantView: () => ({}), createRunProgress: () => ({}),
    startElapsed() {}, stopElapsed() {}, showStatus() {},
    setTimeout: (callback: () => void) => { state.sessionRequest++; callback(); },
  });
  assert.equal(renders, 1);
  assert.equal(polls, 0);
});

test('reconnecting restores generated text without submitting another task', async () => {
  const state = { sessionRequest: 1, sessionId: 'a', defaultModel: 'test' };
  const events: unknown[] = [];
  const inputs: string[] = [];
  let calls = 0;
  let notices = 0;
  await runInNewContext(`${functionSource('observeRunningSession')}\nobserveRunningSession('a');`, {
    state, api: async () => {
      calls++;
      return { session: { title: 'test' }, activeRun: calls <= 4 ? {
        preview: { bytes: Math.min(calls, 2) * 10, truncated: calls >= 3, input: { content: 'hello' }, events: [{ type: 'text-delta', text: calls === 1 ? 'partial answer' : 'partial answer continued' }] },
      } : null };
    },
    setBusy() {}, refreshSessions() {}, renderHistory() {}, renderSessionOverview() {},
    showBlockedRun() {}, showStatus() {}, showNotice: () => notices++, dom: { sessionTitle: {} },
    appendUserMessage: (text: string) => inputs.push(text),
    createAssistantView: () => ({}), createRunProgress: () => ({}),
    hideEmpty() {}, startElapsed() {}, stopElapsed() {},
    handleEvent: (event: unknown) => events.push(event),
    setTimeout: (callback: () => void) => callback(),
  });
  assert.deepEqual(inputs, ['hello']);
  assert.equal(JSON.stringify(events), JSON.stringify([{ type: 'text-delta', text: 'partial answer' }, { type: 'text-delta', text: ' continued' }]));
  assert.equal(calls, 5);
  assert.equal(notices, 1, 'truncation with unchanged bytes must be reported exactly once');
});

test('new chat belongs to its project and clears the previous view without cancelling execution', () => {
  const state = {
    creatingSession: false, workspaces: [{ id: 'b', name: 'Beta', path: '/b' }],
    workspaceId: 'a', sessionId: 'old', sessions: [],
    sessionGroups: new Map([['b', []]]), collapsedWorkspaces: new Set(['b']),
  };
  const saved = new Map();
  let left = 0;
  let cleared = 0;
  const dom = { currentProject: { textContent: '', title: '' }, input: { focus() {} } };
  runInNewContext(`${functionSource('newSession')}\nnewSession('b');`, {
    state, dom, storage: { set: (key: string, value: string) => saved.set(key, value) },
    leaveCurrentView: () => left++, clearConversation: () => cleared++,
    clearAttachments() {}, restoreComposerDraft() {}, renderSessionList() {}, setSidebarOpen() {}, showStatus() {},
  });
  assert.equal(left, 1);
  assert.equal(cleared, 1);
  assert.equal(state.workspaceId, 'b');
  assert.equal(state.sessionId, null);
  assert.equal(saved.get('harness-workspace'), 'b');
  assert.equal(dom.currentProject.textContent, 'Beta · /b');
  assert.equal(state.collapsedWorkspaces.has('b'), false);
});

test('archive and restore keep the selected history open and toggle the composer', async () => {
  const session = { id: 's', workspaceId: 'w', title: 'History' };
  const sessions = [session] as (typeof session & { archivedAt?: string })[];
  const state = { sessionId: session.id, sessionsRequest: 0, sessionGroups: new Map([['w', sessions]]) };
  const composer = { hidden: false };
  const restore = { hidden: true };
  await runInNewContext(`${functionSource('setArchivedView')}\n${functionSource('setSessionArchived')}\n(async () => {
    await setSessionArchived('s', true);
    check(true);
    await setSessionArchived('s', false);
    check(false);
  })();`, {
    state, document: { getElementById: (id: string) => id === 'composer-inner' ? composer : restore },
    api: async (_path: string, options: { body: string }) => ({
      session: { ...session, ...(JSON.parse(options.body).archived ? { archivedAt: '2026-01-01T00:00:00.000Z' } : {}) },
    }),
    check: (archived: boolean) => {
      assert.equal(state.sessionId, session.id);
      assert.equal(Boolean(sessions[0]?.archivedAt), archived);
      assert.equal(composer.hidden, archived);
      assert.equal(restore.hidden, !archived);
    },
    renderSessionList() {}, showStatus() {}, refreshSessions() {},
  });
});

test('empty successful stream restores text and images without replacing history', async () => {
  const state = { workspaceId: 'w', sessionId: 's', sessionRequest: 0, sessions: [{ id: 's' }] };
  const dom = { input: { value: 'keep this', focus() {} }, modelSelect: {}, sessionTitle: {}, status: { classList: { remove() {} } } };
  const images = [{ url: '/image.png' }];
  const context = {
    state, dom, compactController: undefined, pendingImages: images, readingImages: false, AbortController, performance,
    setBusy() {}, hideEmpty() {}, appendUserMessage() {}, renderImagePreviews() {}, resizeInput() {},
    createAssistantView: () => ({}), createRunProgress: () => ({}), startElapsed() {}, paintProgress() {},
    chatScroll: { beginTurn() {} },
    async *streamChat() {}, handleEvent() {}, finalizeView() {}, refreshSessions() {},
    api: async () => ({ session: { title: 'Original title' }, activeRun: null }),
    renderSessionOverview() {}, showBlockedRun() {},
    renderHistory() { assert.fail('unconfirmed request must not replace history'); },
    showStatus(message: string | (() => string)) { assert.match(typeof message === 'function' ? message() : message, /无法确认请求/); },
  };
  await runInNewContext(`${functionSource('send')}\nsend('keep this');`, context);
  assert.equal(dom.input.value, 'keep this');
  assert.equal(JSON.stringify(context.pendingImages), JSON.stringify(images));
});

test('sending in the last active session does not replace its title', async () => {
  const state = { workspaceId: 'w', sessionId: 's', sessionRequest: 0, sessions: [{ id: 's' }] };
  const dom = { input: { value: 'follow up', focus() {} }, modelSelect: {}, sessionTitle: { textContent: 'Original title' }, status: { classList: { remove() {} } } };
  await runInNewContext(`${functionSource('send')}\nsend('follow up');`, {
    state, dom, compactController: undefined, pendingImages: [], readingImages: false, AbortController, performance,
    setBusy() {}, hideEmpty() {}, appendUserMessage() {}, renderImagePreviews() {}, resizeInput() {},
    createAssistantView: () => ({}), createRunProgress: () => ({}), startElapsed() {}, paintProgress() {},
    chatScroll: { beginTurn() {} },
    async *streamChat() { yield { type: 'done' }; }, handleEvent() {}, finalizeView() {}, refreshSessions() {},
    api: async () => ({ session: { title: 'Original title' }, activeRun: null }),
    renderSessionOverview() {}, showBlockedRun() {},
    observeRunningSession() { assert.fail('finished stream must not restart observation'); },
    renderHistory() { assert.fail('finished stream must not rebuild history'); },
    showStatus(message: string) { assert.fail(message); },
  });
  assert.equal(dom.sessionTitle.textContent, 'Original title');
});

test('send observes a subsequent active run without rebuilding the completed view first', async () => {
  const state = { workspaceId: 'w', sessionId: 's', sessionRequest: 0, sessions: [{ id: 's' }] };
  const dom = { input: { value: '', focus() {} }, modelSelect: {}, status: { classList: { remove() {} } } };
  const data = { activeRun: { runId: 'next' }, session: { title: 'Title' } };
  let observed = false;
  await runInNewContext(`${functionSource('send')}\nsend('hello');`, {
    state, dom, compactController: undefined, pendingImages: [], readingImages: false, AbortController, performance,
    setBusy() {}, hideEmpty() {}, appendUserMessage() {}, renderImagePreviews() {}, resizeInput() {},
    createAssistantView: () => ({}), createRunProgress: () => ({}), startElapsed() {}, paintProgress() {},
    chatScroll: { beginTurn() {} },
    async *streamChat() {}, finalizeView() {}, refreshSessions() {}, api: async () => data,
    observeRunningSession: async (id: string, initial: unknown) => {
      assert.equal(id, 's'); assert.equal(initial, data); observed = true;
    },
    showStatus(message: string) { assert.fail(message); },
  });
  assert.ok(observed);
});

test('sidebar refresh loads every directory and preserves the selected directory', async () => {
  const state = {
    sessionsRequest: 0, workspaces: [{ id: 'a' }, { id: 'b' }], workspaceId: 'b',
    sessionId: 'b1', sessions: [] as { id: string }[], sessionGroups: new Map(),
  };
  const dom = { sessionTitle: { textContent: '' } };
  let renders = 0;
  await runInNewContext(`${functionSource('refreshSessions')}\nrefreshSessions();`, {
    state, dom, refreshWorkspaceContext() {}, renderSessionList: () => renders++,
    api: async (url: string) => {
      assert.equal(url, '/api/sessions?scope=registered&includeArchived=true');
      return { sessions: ['a', 'b'].map(id => ({ id: `${id}1`, workspaceId: id, title: id })) };
    },
  });
  assert.equal(state.sessionGroups.size, 2);
  assert.equal(state.sessions[0]?.id, 'b1');
  assert.equal(dom.sessionTitle.textContent, 'b');
  assert.equal(renders, 1);
});
