import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { bindTranslatedText } from '../examples/web/tool-locale.js';
import { runInNewContext as evaluate } from 'node:vm';
const runInNewContext = (code: string, context: object) => evaluate(code, { ...context, bindTranslatedText });
import { createRunProgress, describeRunProgress, describeToolTarget, describeToolWait, updateRunProgress } from '../examples/web/run-progress.js';

test('run progress reflects received model events, not an estimated percentage', () => {
  const progress = createRunProgress(true);
  assert.equal(describeRunProgress(progress), '正在创建会话');
  assert.equal(describeRunProgress(createRunProgress()), '等待模型响应 · 0s');
  updateRunProgress(progress, { type: 'step-start', step: 1 });
  assert.equal(describeRunProgress(progress), '等待模型响应 · 0s');
  updateRunProgress(progress, { type: 'reasoning-delta' });
  assert.match(describeRunProgress(progress), /模型正在思考/);
  updateRunProgress(progress, { type: 'text-delta' });
  assert.match(describeRunProgress(progress), /正在生成回复/);
});

test('run progress tracks distinct pending and returned calls across rounds', () => {
  const progress = createRunProgress();
  const read = { id: '1', name: 'read', arguments: { path: 'src/main.ts' } };
  const list = { id: '2', name: 'list' };
  updateRunProgress(progress, { type: 'step-start', step: 1 });
  for (const call of [read, list]) updateRunProgress(progress, { type: 'tool-call', call });
  assert.match(describeRunProgress(progress), /读取文件：src\/main\.ts；查看目录：\./);
  for (const call of [read, read, list]) {
    updateRunProgress(progress, { type: 'tool-result', result: { call } });
  }
  assert.equal(describeRunProgress(progress), '等待模型响应 · 0s');
  assert.equal(describeRunProgress(progress, progress.phaseStartedAt + 8000), '等待模型响应 · 8s');
  updateRunProgress(progress, { type: 'step-start', step: 2 });
  assert.equal(describeRunProgress(progress), '等待模型响应 · 0s');
  updateRunProgress(progress,{type:'tool-call',call:read});
  assert.equal(progress.pending.size,1);
});

test('progress consumes duplicate IDs one occurrence at a time',()=>{
  const progress=createRunProgress();
  const call={id:'same',name:'read'};
  updateRunProgress(progress,{type:'tool-call',call});
  updateRunProgress(progress,{type:'tool-call',call});
  updateRunProgress(progress,{type:'tool-result',result:{call}});
  assert.equal(progress.pending.size,1);
  updateRunProgress(progress,{type:'tool-result',result:{call}});
  assert.equal(progress.pending.size,0);
  updateRunProgress(progress,{type:'tool-call',call});
  assert.equal(progress.pending.size,1);
});

test('individual tool results do not collapse the trace', () => {
  const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const start = source.indexOf("    case 'tool-result':", source.indexOf('function handleEvent('));
  const end = source.indexOf("    case 'error':", start);
  assert.ok(!source.slice(start, end).includes('trace.open'));
});

test('finished tool traces preserve expansion and result rows', () => {
  const source = readFileSync(new URL('../examples/web/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function settleToolCards(');
  const end = source.indexOf('\n}', start) + 2;
  const pending = { dataset: { state: 'pending' }, textContent: '', removeAttribute() {} };
  const done = { dataset: { state: 'ok' }, textContent: '完成' };
  const view = { trace: { open: true }, toolCards: new Map([['a', { status: pending }], ['b', { status: done }]]) };
  runInNewContext(`${source.slice(start, end)}\nsettleToolCards(view);`, { view, paintToolTrace() {} });
  assert.equal(view.trace.open, true);
  assert.equal(pending.dataset.state, 'missing');
  assert.equal(done.textContent, '完成');
  assert.equal(view.toolCards.size, 2);
  done.dataset.state = 'error';
  view.trace.open = false;
  runInNewContext(`${source.slice(start, end)}\nsettleToolCards(view);`, { view, paintToolTrace() {} });
  assert.equal(view.trace.open, false, 'finishing also respects a manually collapsed trace');
});

test('compaction progress distinguishes initial and retry attempts', () => {
  const progress = createRunProgress();
  updateRunProgress(progress, { type: 'context-status', status: 'start' });
  assert.equal(describeRunProgress(progress, progress.phaseStartedAt + 12000), '压缩中 · 12s');
  updateRunProgress(progress, { type: 'context-status', status: 'start', retry: 2 });
  assert.equal(describeRunProgress(progress, progress.phaseStartedAt), '压缩重试 2/2 · 0s');
});

test('tool argument deltas replace the model-wait phase', () => {
  const progress = createRunProgress();
  updateRunProgress(progress, { type: 'tool-call-delta', index: 0, name: 'write', argumentsDelta: '{' });
  assert.equal(describeRunProgress(progress), '正在生成工具参数');
});

test('tool wait labels show elapsed time without inventing progress', () => {
  assert.equal(describeToolWait(0), '执行中 · 0s');
  assert.equal(describeToolWait(29999), '执行中 · 29s');
  assert.equal(describeToolWait(30000), '执行中 · 30s');
  assert.equal(describeToolWait(120000), '执行中 · 120s');
});

test('tool rows show the main target without dumping contents or request headers', () => {
  assert.equal(describeToolTarget({ name: 'run_js', arguments: { description: '查询上海天气', code: 'secret code' } }), '查询上海天气');
  assert.equal(describeToolTarget({ name: 'run_js', arguments: { code: 'secret code' } }), 'JavaScript 脚本');
  assert.equal(describeToolTarget({ name: 'shell', arguments: { command: 'npm test\nsecond line', cwd: 'packages/app' } }), 'npm test … · packages/app');
  assert.equal(describeToolTarget({ name: 'read', arguments: { path: 'src/app.ts', offset: 42 } }), 'src/app.ts:42');
  assert.equal(describeToolTarget({ name: 'search', arguments: { pattern: 'TODO', glob: '*.ts' } }), 'TODO · . · *.ts');
  assert.equal(describeToolTarget({ name: 'write', arguments: { path: 'app.ts', content: 'file contents' } }), 'app.ts');
  assert.equal(describeToolTarget({ name: 'load_skill', arguments: { name: 'systematic-debugging' } }), 'systematic-debugging');
  assert.equal(describeToolTarget({ name: 'http_request', arguments: { headers: { authorization: 'secret' } } }), '');
  assert.equal(describeToolTarget({ name: 'shell', arguments: { command: 'x'.repeat(500) } }), `${'x'.repeat(160)}…`);
});
