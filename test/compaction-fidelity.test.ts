import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenAICompatibleProvider, TurnAssembler, type LLMProvider, type Message } from '@long/ai';
import { compactingProvider, type CompactionRecord } from '../examples/context-compaction.ts';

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
