import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentRuntime } from '@long/agent-runtime';
import { Agent, defineTool } from '@long/agent-core';
import { MockProvider, textTurn, toolCallTurn } from '@long/ai';

for (const tools of [false, true]) test(`steer continues after ${tools ? 'settled tools' : 'text response'}`, async () => {
  const agent = new Agent({ model: 'mock', provider: new MockProvider([
    tools ? toolCallTurn([{ id: 'a', name: 'work', arguments: {} }]) : textTurn('original'), textTurn('corrected'),
  ]), tools: [defineTool({ name: 'work', description: 'work', parameters: { type: 'object' }, execute: () => 'done' })] });
  let queued = false;
  let applied = false;
  for await (const event of agent.run('start')) {
    if (event.type === 'text-delta' || event.type === 'tool-call') {
      if (!queued) { assert.equal(agent.steer('change direction'), true); queued = true; }
    }
    if (event.type === 'steer') applied = event.applied;
    if (event.type === 'done') assert.equal(event.result.steps, 2);
  }
  assert.equal(applied, true);
  const index = agent.history.findIndex(m => m.content === 'change direction');
  assert.ok(index > 0);
  if (tools) assert.equal(agent.history[index - 1]!.role, 'tool');
  assert.equal(agent.steer('too late'), false);
});

test('runtime rejects stale, cancelling and persistence-stage steering', async () => {
  const runtime = new AgentRuntime();
  const agent = new Agent({ model: 'mock', provider: new MockProvider([textTurn('answer')]) });
  const handle = runtime.start({ sessionId: 's', agent, input: 'hi', persist: async () => {
    assert.equal(runtime.steer('s', handle.runId, 'too late'), false);
  } });
  handle.subscribe(event => {
    if (event.type !== 'text-delta') return;
    assert.equal(runtime.steer('s', 'stale', 'wrong run'), false);
    assert.equal(runtime.steer('other', handle.runId, 'wrong session'), false);
    assert.equal(runtime.steer('s', handle.runId, 'keep this'), true);
    runtime.cancel('s', handle.runId);
    assert.equal(runtime.steer('s', handle.runId, 'after cancel'), false);
  });
  const result = await handle.completion;
  assert.ok(result.messages.some(m => m.content === 'keep this'));
});

test('withdraw only removes the identified pending instruction',async()=>{
  const runtime=new AgentRuntime();
  const agent=new Agent({model:'mock',provider:new MockProvider([textTurn('answer'),textTurn('next')])});
  const handle=runtime.start({sessionId:'s',agent,input:'hi',persist:async()=>{}});
  handle.subscribe(event=>{
    if(event.type==='steer')assert.equal(runtime.withdrawSteer('s',handle.runId,'two'),undefined,'already consumed instructions cannot be withdrawn');
    if(event.type!=='text-delta' || event.text!=='answer')return;
    assert.ok(runtime.steer('s',handle.runId,'same','one'));
    assert.ok(runtime.steer('s',handle.runId,'same','two'));
    assert.equal(runtime.withdrawSteer('s','stale','one'),undefined);
    assert.equal(runtime.withdrawSteer('s',handle.runId,'one'),'same');
    assert.equal(runtime.withdrawSteer('s',handle.runId,'one'),undefined);
    assert.deepEqual(runtime.pendingSteering('s',handle.runId),[{id:'two',content:'same'}]);
  });
  await handle.completion;
  assert.equal(runtime.withdrawSteer('s',handle.runId,'two'),undefined);
  assert.equal(agent.history.filter(m=>m.content==='same').length,1);
  const saved=agent.history.find(m=>m.role==='user'&&m.content==='same');
  assert.deepEqual(saved?.role==='user'&&saved.steering,{id:'two',applied:true});
});

test('step limit retains unconsumed steering instead of losing it', async () => {
  const agent = new Agent({ model: 'mock', maxSteps: 1, provider: new MockProvider([textTurn('answer')]) });
  let retained = false;
  for await (const event of agent.run('start')) {
    if (event.type === 'text-delta') agent.steer('next task');
    if (event.type === 'steer') retained = !event.applied;
  }
  assert.equal(retained, true);
  assert.equal(agent.history.at(-1)!.content, 'next task');
});
