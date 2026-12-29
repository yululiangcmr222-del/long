import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MockProvider, textTurn, type Message, type LLMProvider, type ProviderEvent } from '@long/ai';
import { estimateContextBudget } from '../packages/host/src/context-budget.ts';
import { compactingProvider, limitTrailingTools, projectContext, type CompactionRecord } from '../packages/host/src/context-compaction.ts';

const history = (): Message[] => [
  { role: 'user', content: 'old request' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'read', arguments: {}, rawArguments: '{}' }] },
  { role: 'tool', toolCallId: 'a', toolName: 'read', content: 'x'.repeat(22000), isError: false },
  { role: 'user', content: 'y'.repeat(10000) },
];
async function run(provider: LLMProvider, messages: Message[]) {
  const events: ProviderEvent[] = [];
  for await (const event of provider.stream({ model: 'test', messages })) events.push(event);
  return events;
}
const forbidden = async () => assert.fail('unexpected commit');

test('disabled automatic compaction still allows explicit summaries with an independent limit', async () => {
  const provider = new MockProvider([textTurn('normal'), textTurn('summary')]);
  const options = { autoCompact: false, contextWindow: 8192, reserveTokens: 4096, keepRecentTokens: 300, maxSummaryTokens: 512 };
  const messages: Message[] = [{role:'user', content:'old'.repeat(4500)}, {role:'user', content:'latest'}];
  await run(compactingProvider(provider, { ...options, commit: forbidden }), messages);
  assert.equal(provider.requests[0]?.messages[0]?.content, messages[0]?.content);
  const records: string[] = [];
  await run(compactingProvider(provider, { ...options, manual: {instructions:'keep dates'}, commit: async r => { records.push(r.summary); } }), messages);
  assert.deepEqual(records, ['summary']);
  assert.equal(provider.callCount, 2);
  assert.equal(provider.requests[1]?.maxOutputTokens, 512);
});

test('manual compaction still fits at the original 1024-token summary boundary', async () => {
  const provider = new MockProvider([textTurn('summary')]);
  const records: string[] = [];
  await run(compactingProvider(provider, { contextWindow: 8192, manual: { instructions: '' },
    commit: async record => { records.push(record.summary); } }), [
    { role: 'user', content: 'a'.repeat(18516) }, { role: 'user', content: 'next' },
  ]);
  assert.deepEqual(records, ['summary']);
});

test('temporary budget notices never become the first kept message', async () => {
  const messages: Message[] = [
    { role: 'user', content: 'archive '.repeat(150) }, { role: 'user', content: 'keep' },
    { role: 'user', internal: true, content: 'temporary' },
  ];
  let saved: CompactionRecord | undefined;
  await run(compactingProvider(new MockProvider([textTurn('summary')]), { keepRecentTokens: 1,
    manual: { instructions: '' }, commit: async next => { saved = next; } }), messages);
  assert.equal(saved?.firstKept, 1);
  assert.equal(projectContext(messages.slice(0, -1), saved).at(-1)?.content, 'keep');
});

test('recovery rearchives the missing span, not the corrupt summary; no valid backup stops before generation', async () => {
  const messages: Message[] = [{ role: 'user', content: 'first '.repeat(120) }];
  const provider = new MockProvider([textTurn('summary A'), textTurn('summary B'), textTurn('summary C')]);
  const records: CompactionRecord[] = [];
  const compact = () => run(compactingProvider(provider, { record: records.at(-1), manual: { instructions: '' },
    commit: async next => { records.push(next); } }), messages);
  messages.push({role:'user', content:'middle '.repeat(120)});
  await compact();
  messages.push({role:'user', content:'last'});
  await compact();
  records[1]!.summary = 'corrupted';
  await compact();
  const source = provider.requests[2]!.messages.at(-1)!.content;
  assert.match(source, /summary A/);
  assert.match(source, /middle/);
  assert.doesNotMatch(source, /corrupted/);
  assert.equal(records[2]!.backups?.length, 1);
  assert.deepEqual(records[2]!.history?.map(item => item.firstKept), [1, 2]);
  messages[0]!.content = 'changed';
  await assert.rejects(compact());
  assert.equal(provider.callCount, 3);
  assert.equal(records.length, 3);
});

test('runtime zero input budget fails before generation', async () => {
  const provider = new MockProvider([]);
  await assert.rejects(run(compactingProvider(provider,{contextWindow:4096,reserveTokens:4096,commit:forbidden}),history()));
  assert.equal(provider.callCount,0);
});

test('twenty oversized tool groups share bounded previews without breaking pairing', async () => {
  const provider = new MockProvider(Array.from({length:40},()=>textTurn('short')));
  let commits=0;
  const wrapped=compactingProvider(provider,{contextWindow:8192,commit:async()=>{commits++;}});
  const messages:Message[]=[{role:'user',content:'check files'}];
  for(let i=0;i<20;i++) {
    const id=String(i);
    messages.push({role:'assistant',content:'',toolCalls:[{id,name:'read',arguments:{},rawArguments:'{}'}]},
      {role:'tool',toolCallId:id,toolName:'read',content:'a'.repeat(50000),isError:i%2===0});
    await run(wrapped,messages);
    const projected=provider.requests.at(-1)!.messages;
    for(const [index,message] of projected.entries()) if(message.role==='tool') {
      const previous=projected[index-1]!;
      assert.ok(previous.role==='assistant' && previous.toolCalls[0]?.id===message.toolCallId);
      assert.match(message.content,/abbreviated/);
      assert.equal(message.isError,Number(message.toolCallId)%2===0);
    }
    assert.equal(messages.at(-1)!.content.length,50000);
  }
  assert.equal(commits,4);
});

function parallelGroups(counts:number[]): Message[] {
  const messages:Message[]=[{role:'user',content:'read files'}];
  counts.forEach((count,i)=>{
    const toolCalls=Array.from({length:count},(_,j)=>({id:`${i}-${j}`,name:'read',arguments:{},rawArguments:'{}'}));
    messages.push({role:'assistant',content:'',toolCalls});
    for(const call of toolCalls) messages.push({role:'tool',toolCallId:call.id,toolName:'read',content:'文'.repeat(12000),isError:i===3});
  });
  return messages;
}

test('parallel tool previews reserve space for each result and preserve original groups', async ()=>{
  const messages=parallelGroups([1,1,1,16]);
  const original=structuredClone(messages);
  const preview=limitTrailingTools(messages,6144);
  const tools=preview.filter(m=>m.role==='tool');
  assert.equal(tools.length,19);
  assert.ok(estimateContextBudget(tools,[]).estimatedInputTokens<=3072);
  assert.ok(tools.slice(-16).every(m=>m.isError && m.content.includes('failed')));
  await run(compactingProvider(new MockProvider([textTurn('ok')]),{contextWindow:8192,commit:forbidden}),messages);
  const records:CompactionRecord[]=[];
  await run(compactingProvider(new MockProvider([textTurn('summary')]),{contextWindow:8192,manual:{instructions:''},commit:async r=>{records.push(r);}}),messages);
  assert.equal(records[0]?.firstKept,messages.length-17);
  assert.deepEqual(messages,original);
});

test('older parallel groups stay available for archival when the preview is full',async ()=>{
  const messages=parallelGroups([16,16,16,16]);
  const preview=limitTrailingTools(messages,6144);
  assert.equal(preview.length,messages.length);
  assert.deepEqual(preview.slice(0,35),messages.slice(0,35));
  const recent=preview.slice(35).filter(m=>m.role==='tool');
  assert.equal(recent.length,32);
  assert.ok(recent.every(m=>m.content.includes('abbreviated')));
  assert.ok(estimateContextBudget(recent,[]).estimatedInputTokens<=3072);
  for (const manual of [undefined,{instructions:''}]) {
    const provider=new MockProvider([textTurn('archived'),textTurn('done')]);
    const records:CompactionRecord[]=[];
    await run(compactingProvider(provider,{contextWindow:8192,manual,commit:async r=>{records.push(r);}}),messages);
    assert.equal(records[0]?.firstKept,52);
    assert.equal(provider.callCount,manual?1:2);
    const input=provider.requests[0]!.messages.at(-1)!.content;
    assert.equal(input.match(/characters omitted/g)?.length,48);
    assert.match(input,/read files/);
    assert.match(input,/read 2-15 returned/);
  }
});

test('large latest tool results shrink only in the model view', async () => {
  const messages = history().slice(0, 3);
  const provider = new MockProvider([textTurn('ok'), textTurn('continued')]);
  const wrapped = compactingProvider(provider, { contextWindow: 8192, commit: forbidden });
  await run(wrapped, messages);
  const result = provider.requests[0]!.messages.at(-1)!;
  assert.equal(result.role, 'tool');
  assert.match(result.content, /abbreviated/);
  messages.push({ role: 'assistant', content: 'ok', toolCalls: [] }, { role: 'user', content: 'continue' });
  await run(wrapped, messages);
  assert.equal(provider.requests[1]!.messages[2]!.content, result.content);
  assert.equal(messages[2]!.content.length, 22000);
});

test('concurrent streams are blocked and stale nested mutations invalidate the checkpoint', async () => {
  const messages = history();
  const provider = new MockProvider([textTurn('summary'), textTurn('ok')]);
  const wrapped = compactingProvider(provider, { contextWindow: 8192, commit: forbidden });
  const iterator = wrapped.stream({ model: 'test', messages })[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).value.type, 'context-status');
  await assert.rejects(run(wrapped, messages));
  messages[0]!.content = 'changed';
  await assert.rejects(iterator.next());
  await run(wrapped, [{ role: 'user', content: 'ok' }]);
  assert.equal(provider.callCount, 2);
});

test('one shorter quality retry uses the original source and commits only the safe summary', async () => {
  const provider = new MockProvider([textTurn('z'.repeat(10000)), textTurn('short'), textTurn('ok')]);
  const committed: string[] = [];
  const wrapped = compactingProvider(provider, { contextWindow: 8192, commit: async r => { committed.push(r.summary); } });
  const events = await run(wrapped, history());
  assert.deepEqual(committed, ['short']);
  assert.equal(provider.requests[0]!.messages[1]!.content, provider.requests[1]!.messages[1]!.content);
  assert.ok(events.some(e => e.type === 'context-status' && e.retry === 1));
});

test('repeated low gain is blocked before generation', async () => {
  const provider = new MockProvider([]);
  const wrapped = compactingProvider(provider, { contextWindow: 8192, commit: forbidden,
    record: { firstKept: 1, summary: 'prior', tokensBefore: 6180, tokensAfter: 6100 } });
  await assert.rejects(run(wrapped, [{ role: 'user', content: 'archived' }, { role: 'user', content: 'x'.repeat(400) },
    { role: 'user', content: 'y'.repeat(18090) }]), /连续压缩/);
  assert.equal(provider.callCount, 0);
});

test('empty length near the context limit retries once and counts both input bills', async () => {
  const provider = new MockProvider([[
    { type: 'finish', reason: 'length' }, { type: 'usage', usage: { inputTokens: 12288, outputTokens: 0, totalTokens: 12288 } },
  ], textTurn('summary'), textTurn('ok', { usage: { inputTokens: 3500, outputTokens: 1 } })]);
  const wrapped = compactingProvider(provider, { contextWindow: 16384, commit: async () => {} });
  const messages = history();
  messages[2]!.content = 'x'.repeat(12000);
  messages[3]!.content = 'y'.repeat(19000);
  const events = await run(wrapped, messages);
  assert.equal(provider.callCount, 3);
  assert.deepEqual(events.filter(e => e.type === 'finish').map(e => e.reason), ['stop']);
  assert.equal(events.find(e => e.type === 'usage')?.usage.inputTokens, 15788);
});

test('partial output length is never replayed', async () => {
  const provider = new MockProvider([[
    { type: 'text-delta', text: 'partial' }, { type: 'finish', reason: 'length' },
    { type: 'usage', usage: { inputTokens: 12288, outputTokens: 0, totalTokens: 12288 } },
  ]]);
  await run(compactingProvider(provider, { contextWindow: 16384, commit: forbidden }), history());
  assert.equal(provider.callCount, 1);
});
