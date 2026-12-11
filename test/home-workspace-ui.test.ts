import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
test('directory search cannot submit a draft and polling leaves the open picker alone', () => {
  const start = source.indexOf("  dom.composer.addEventListener('submit'");
  const end = source.indexOf('\n  });', start) + 6;
  let handler!: (event: { preventDefault(): void }) => void;
  let inMenu = true;
  let sends = 0;
  runInNewContext(source.slice(start, end), {
    dom: { composer: { addEventListener(_name: string, fn: typeof handler) { handler = fn; } }, input: { value: 'draft' } },
    homeMenu: { contains: () => inMenu }, document: { activeElement: {} }, send: () => sends++,
  });
  handler({ preventDefault() {} });
  assert.equal(sends, 0);
  inMenu = false;
  handler({ preventDefault() {} });
  assert.equal(sends, 1);
  assert.ok(source.includes("!document.getElementById('home-workspace-menu').open && !dom.sessionList.contains(document.activeElement)"));
});

test('workspace context displays actual checkout path separately from project and branch', () => {
  const start = source.indexOf('function renderWorkspaceContext(');
  assert.ok(start >= 0);
  const end = source.indexOf('\n}', start) + 2;
  const currentProject = { textContent: '', title: '' };
  const workspace = { name: 'feature', projectName: 'repo', projectRoot: '/repo', path: '/repo-worktrees/feature', branch: 'feat/demo' };
  runInNewContext(source.slice(start, end) + '\nrenderWorkspaceContext(workspace);', { dom: { currentProject }, workspace });
  assert.equal(currentProject.textContent, 'repo / feat/demo · /repo-worktrees/feature');
  assert.equal(currentProject.title, '/repo-worktrees/feature');
});

test('history notice distinguishes retired identity from a missing directory', () => {
  const start = source.indexOf('function workspaceHistoryMessage(');
  assert.ok(start >= 0);
  const end = source.indexOf('\n}', start) + 2;
  const message = (reason: string) => runInNewContext(source.slice(start, end) + '\nworkspaceHistoryMessage({unavailableReason:reason,canRecoverLegacy:true});', { reason });
  assert.match(message('retired'), /确认.*恢复/);
  assert.doesNotMatch(message('retired'), /目录已不存在/);
  assert.match(message('missing-directory'), /目录已不存在/);
  assert.match(message('identity-mismatch'), /身份已变化/);
});

test('checkout selector is visible for empty Git chats but never rebinds an existing session', () => {
  const start = source.indexOf('function renderCheckoutSelector(');
  assert.ok(start >= 0);
  const end = source.indexOf('\n}', start) + 2;
  const button = { hidden: true, textContent: '', title: '', disabled: false, onclick: null as null | (() => void) };
  const state = { sessionId: null as string | null, busy: false, creatingSession: false };
  const workspace = { projectRoot:'/repo',path:'/repo-worktrees/topic',branch:'topic' };
  let selections = 0;
  const context = { state, workspace, document:{getElementById:()=>button}, manageWorktrees:()=>{ selections++; } };
  const render = () => runInNewContext(source.slice(start,end)+'\nrenderCheckoutSelector(workspace);',context);
  render();
  assert.equal(button.hidden,false);
  assert.match(button.textContent,/topic/);
  assert.equal(button.title,workspace.path);
  button.onclick!(); assert.equal(selections,1);
  state.sessionId='existing'; render();
  assert.equal(button.hidden,true);
  button.onclick!(); assert.equal(selections,1);
});

test('directory trigger overrides the shared 26px icon-menu width', () => {
  const css = readFileSync(new URL('../examples/web/styles.css', import.meta.url), 'utf8');
  const start = css.indexOf('.home-workspace > summary {');
  assert.ok(start > css.indexOf('.row-menu > summary { width: 26px;'));
  const rule = css.slice(start, css.indexOf('}', start));
  assert.match(rule, /width: auto;/);
  assert.match(rule, /height: auto;/);
  assert.ok(css.includes('.home-workspace > summary > svg, .home-workspace > summary > span:last-child { flex: none; }'));
});
test('homepage directory picker filters paths, marks selection and guards busy navigation', () => {
  const start = source.indexOf('function renderHomeWorkspace()');
  const end = source.indexOf('\n}', start) + 2;
  let options: any[] = [];
  const summary = { title: '' };
  const menu = { open: true, querySelector: () => summary };
  const search = { value: '' };
  const name = { textContent: '' };
  const list = { textContent: '', replaceChildren(...items: any[]) { options = items; } };
  const nodes: Record<string, unknown> = { 'home-workspace-menu': menu, 'home-workspace-search': search, 'home-workspace-name': name, 'home-workspace-list': list };
  const state = { workspaceId: 'b', busy: false, creatingSession: false, workspaces: [
    { id: 'a', name: 'project', path: '/a/project' },
    { id: 'b', name: 'project', path: '/b/project' },
  ] };
  let selected = '';
  const context = { state, renderCheckoutSelector: () => {}, newSession: (id: string) => { selected = id; }, document: {
    getElementById: (id: string) => nodes[id],
    createElement: () => ({ attributes: {} as Record<string, string>, setAttribute(key: string, value: string) { this.attributes[key] = value; }, addEventListener(_name: string, fn: () => void) { Object.assign(this, { click: fn }); } }),
  } };
  const render = () => runInNewContext(source.slice(start, end) + '\nrenderHomeWorkspace();', context);
  render();
  assert.equal(name.textContent, '/b/project');
  assert.equal(summary.title, '/b/project');
  assert.equal(options[1].attributes['aria-pressed'], 'true');
  state.busy = true;
  options[0].click();
  assert.equal(selected, '');
  render();
  assert.equal(options[0].disabled, true);
  state.busy = false;
  search.value = '/A/';
  render();
  assert.equal(options.length, 1);
  options[0].click();
  assert.equal(selected, 'a');
  assert.equal(menu.open, false);
  search.value = 'missing';
  render();
  assert.equal(options.length, 0);
  assert.equal(list.textContent, '没有匹配的目录');
});
