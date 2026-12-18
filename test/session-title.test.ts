import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateSessionTitle } from '../packages/host/src/session-title.ts';

test('title generation excludes tool outputs and bounds conversation input', async () => {
  const title = await generateSessionTitle({ name: 'test', async *stream(request) {
    assert.equal(request.model, 'test-model');
    assert.deepEqual(request.extra, { reasoning_effort: 'low' });
    assert.ok(!JSON.stringify(request.messages).includes('secret-tool-output'));
    assert.ok(request.messages[1]!.content.length < 1300);
    yield { type: 'text-delta', text: '“录音功能优化”' };
    yield { type: 'finish', reason: 'stop' };
  } }, 'test-model', [
    { role: 'user', content: 'a'.repeat(5000) },
    { role: 'tool', content: 'secret-tool-output', toolCallId: '1', toolName: 'read', isError: false },
  ], { reasoning_effort: 'low' });
  assert.equal(title, '录音功能优化');
});

test('empty or incomplete title fails instead of overwriting the name', async () => {
  await assert.rejects(generateSessionTitle({ name: 'test', async *stream() {
    yield { type: 'text-delta', text: 'partial' };
  } }, 'test', [{ role: 'user', content: 'hi' }]), /有效标题/);
});
