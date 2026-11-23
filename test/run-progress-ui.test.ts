import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRunProgress, describeRunProgress, describeToolTarget, updateRunProgress } from '../examples/web/run-progress.js';

test('run progress reflects received model events, not an estimated percentage', () => {
  const progress = createRunProgress(true);
  assert.equal(describeRunProgress(progress), '正在创建会话');
  assert.equal(describeRunProgress(createRunProgress()), '正在连接');
  updateRunProgress(progress, { type: 'step-start', step: 1 });
  assert.equal(describeRunProgress(progress), '第 1 轮 · 等待模型响应');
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
  assert.match(describeRunProgress(progress), /等待工具返回：read src\/main\.ts、list \./);
  for (const call of [read, read, list]) {
    updateRunProgress(progress, { type: 'tool-result', result: { call } });
  }
  assert.equal(describeRunProgress(progress), '第 1 轮 · 工具已返回，等待下一步 · 2 个工具调用已返回');
  updateRunProgress(progress, { type: 'step-start', step: 2 });
  assert.equal(describeRunProgress(progress), '第 2 轮 · 等待模型继续 · 2 个工具调用已返回');
});

test('tool rows show the main target without dumping contents or request headers', () => {
  assert.equal(describeToolTarget({ name: 'shell', arguments: { command: 'npm test\nsecond line', cwd: 'packages/app' } }), 'npm test … · packages/app');
  assert.equal(describeToolTarget({ name: 'read', arguments: { path: 'src/app.ts', offset: 42 } }), 'src/app.ts:42');
  assert.equal(describeToolTarget({ name: 'search', arguments: { pattern: 'TODO', glob: '*.ts' } }), 'TODO · . · *.ts');
  assert.equal(describeToolTarget({ name: 'write', arguments: { path: 'app.ts', content: 'file contents' } }), 'app.ts');
  assert.equal(describeToolTarget({ name: 'http_request', arguments: { headers: { authorization: 'secret' } } }), '');
  assert.equal(describeToolTarget({ name: 'shell', arguments: { command: 'x'.repeat(500) } }), `${'x'.repeat(160)}…`);
});
