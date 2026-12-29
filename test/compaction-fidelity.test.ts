import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../packages/host/src/chat-store.ts';
import { OpenAICompatibleProvider, TurnAssembler, type LLMProvider, type Message } from '@long/ai';
import { compactingProvider, projectContext, type CompactionRecord } from '../packages/host/src/context-compaction.ts';

test('ten offline compactions reload from disk without replaying archived tasks or losing tool pairs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'long-compaction-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { id } = await new SessionStore(directory).create('fixture');
  const original: Message[] = [{ role: 'user', content: 'Constraint: keep API stable.' }];
  for (let round = 1; round <= 10; round++) {
    const store = new SessionStore(directory);
    const session = (await store.get(id))!;
    assert.deepEqual(session.messages, round === 1 ? [] : original);
    const path = `src/module-${round}.ts`;
    const call = `call-${round}`;
    original.push(
      { role: 'assistant', content: '', toolCalls: [{ id: call, name: 'edit', arguments: { path }, rawArguments: JSON.stringify({ path }) }] },
      { role: 'tool', toolName: 'edit', toolCallId: call, isError: false, content: `raw-log-${round}: ` + 'progress '.repeat(400) },
      { role: 'user', content: `Next task ${round}` },
    );
    session.messages = structuredClone(original);
    await store.save(session);
    let calls = 0;
    const provider: LLMProvider = { name: 'fixture', async *stream(request) {
      calls++;
      assert.equal(request.messages[0]!.role, 'system');
      assert.equal(request.messages[0]!.content.includes('prior summary'), round > 1);
      const input = request.messages.at(-1)!.content;
      assert.match(input, /keep API stable/);
      assert.ok(input.includes(`raw-log-${round}:`));
      assert.ok(!input.includes(`raw-log-${round - 1}:`));
      assert.ok(!input.includes(`Next task ${round}`));
      if (round > 1) assert.ok(input.includes(`through ${round - 1}.`));
      yield { type: 'text-delta', text: `Constraint: keep API stable through ${round}.` };
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } };
      yield { type: 'finish', reason: 'stop' };
    } };
    const wrapped = compactingProvider(provider, { manual: { instructions: '' }, record: session.compaction,
      commit: async compaction => store.save({ ...session, compaction }),
    });
    for await (const event of wrapped.stream({ model: round % 2 ? 'a' : 'b', messages: session.messages })) assert.equal(event.type, 'context-status');
    assert.equal(calls, 1);
    const saved = (await new SessionStore(directory).get(id))!;
    assert.deepEqual(saved.messages, original);
    assert.equal(saved.compaction?.firstKept, original.length - 1);
    assert.equal(saved.compaction?.details?.modifiedFiles.length, round);
    assert.equal(saved.compaction?.usage?.inputTokens, 100 * round);
    assert.equal(saved.compaction?.lastUsage?.outputTokens, 10);
    assert.equal(saved.compaction?.history?.length, round - 1);
    assert.equal(saved.compaction?.boundary?.version, 2);
    assert.equal(saved.compaction?.backups?.length, Math.min(round - 1, 4));
    assert.ok(saved.compaction?.backups?.every(item => !('backups' in item) && !('history' in item)));
    if (round === 10) {
      const current = saved.compaction!;
      const damaged = { ...current, summary: 'non-empty but corrupted' };
      const restored = projectContext([{role:'system', content:'changed'}, ...saved.messages], damaged);
      assert.match(restored[1]!.content, /through 9/);
      assert.deepEqual(restored.slice(2), saved.messages.slice(current.backups![0]!.firstKept));
      const shifted = structuredClone(saved.messages);
      shifted[0]!.content = 'changed constraint';
      assert.throws(() => projectContext(shifted, current));
      assert.throws(() => projectContext(saved.messages, { ...current, firstKept: 1, backups: [] }));
      const edited = structuredClone(saved.messages);
      edited.at(-1)!.content = 'revised';
      assert.match(projectContext(edited, current)[0]!.content, /through 9/);
      assert.throws(() => projectContext(edited, { ...current, backups: [] }));
    }
    assert.deepEqual(saved.compaction?.history?.map(item => item.firstKept), Array.from({length: round - 1}, (_, i) => 3 * (i + 1)));
    assert.doesNotMatch(JSON.stringify(saved.compaction?.history), /summary|details|history|keep API stable/);
  }
});

// Only synthetic logs; live runs require an explicit opt-in and may incur provider charges.
for (const live of [false, true]) test(`two compactions retain the error, target and pending verification (${live ? 'live' : 'offline'})`, {
  skip: live && process.env['LONG_LIVE_COMPACTION_EVAL'] !== '1',
}, async () => {
  const facts = ['ERR_Q17', 'src/widget.ts', 'verify-widget'];
  if (!live) facts.push('1 image attachment(s); contents not inspected');
  const provider: LLMProvider = live ? OpenAICompatibleProvider.fromEnv() : { name: 'fixture', async *stream(request) {
    const input = request.messages.map(message => message.content).join('\n');
    for (const fact of facts) assert.ok(input.includes(fact), `missing ${fact}`);
    yield { type: 'text-delta', text: facts.join(' ') };
    yield { type: 'finish', reason: 'stop' };
  } };
  const model = live ? process.env['HARNESS_MODEL'] : 'fixture';
  assert.ok(model, 'set HARNESS_MODEL for live evaluation');
  const messages: Message[] = [{ role: 'user', content: 'Diagnose the failing test. Do not change code yet.' }];
  if (!live) messages.push({ role: 'user', content: '', images: ['data:image/png;base64,AA=='] });
  let record: CompactionRecord | undefined;
  for (let i = 0; i < 2; i++) {
    messages.push({ role: 'assistant', content: '', toolCalls: [{ id: `t${i}`, name: 'bash', arguments: {}, rawArguments: '{}' }] },
      { role: 'tool', toolName: 'bash', toolCallId: `t${i}`, isError: false, content: (i ? 'unrelated output' : 'File: src/widget.ts\n').concat('progress\n'.repeat(6000), i ? 'done' : '\nFailure: ERR_Q17. Pending verification: verify-widget.') },
      { role: 'user', content: 'Context padding: ' + 'ok '.repeat(3400) },
      { role: 'user', content: 'Report the exact failure code, affected path and pending verification command.' });
    const previous = record?.firstKept ?? 0;
    const wrapped = compactingProvider(provider, { contextWindow: 8192, record, commit: async next => { record = next; } });
    const response = new TurnAssembler();
    for await (const event of wrapped.stream({ model, messages, signal: AbortSignal.timeout(120000) })) response.push(event);
    assert.ok(record && record.firstKept > previous);
    const answer = response.finish().text;
    for (const fact of facts) {
      assert.ok(record.summary.includes(fact), `summary ${i + 1} lost ${fact}`);
      assert.ok(answer.includes(fact), `answer ${i + 1} lost ${fact}`);
    }
    // Do not reintroduce the answer into history: round two must get its facts from the saved summary.
  }
});
