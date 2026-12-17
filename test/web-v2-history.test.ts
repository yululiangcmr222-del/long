import test from 'node:test';
import assert from 'node:assert/strict';
import { pageStarts, recentStart } from '../apps/web/src/history.ts';
import { latestOnly, pollSession, type Snapshot } from '../apps/web/src/api.ts';

test('idle preview keeps the snapshot until text or cancellation changes', async t=>{
  const previous:Snapshot={session:{id:'test',title:'',workspaceId:'w'},messages:[],historyRevision:'r',page:0,pages:1,offset:0,
    activeRun:{runId:'r',cancelling:false,preview:{input:{role:'user',content:'hi'},truncated:false,events:[{type:'reasoning-delta',text:'🔎'}]}}};
  let cancelling=false,text='';
  t.mock.method(globalThis,'fetch',async (url:string)=>{
    assert.match(url,/textOffset=2/);
    return Response.json({runId:'r',cursor:0,textOffset:2,truncated:false,cancelling,events:[{type:'reasoning-delta',text}]});
  });
  const poll=()=>pollSession(previous,new AbortController().signal);
  assert.equal(await poll(),previous);
  cancelling=true;
  const updated=await poll();
  assert.ok(updated.activeRun?.cancelling);
  assert.equal(updated.activeRun.preview,previous.activeRun?.preview);
  text='ok';
  assert.equal((await poll()).activeRun?.preview?.events[0]?.text,'🔎ok');
});

test('recent window counts visible prompts and retains original indexes', () => {
  const turns = Array.from({length:21}, () => ({ role: 'user', content:'x' }));
  assert.equal(recentStart(turns), 1);
  assert.equal(recentStart([turns[0]!, {role:'tool',content:'done'}, ...turns.slice(1), {role:'user', internal:true,content:''}]), 2);
  assert.equal(recentStart([]), 0);
  assert.equal(recentStart([{role:'assistant',content:'a'}]), 0);
});

test('pages preserve prefix and trailing tool without counting internal prompts', () => {
  const user = {role:'user',content:'prompt'};
  const tool = {role:'tool',content:'result'};
  assert.deepEqual(pageStarts([tool,...Array(81).fill(user), {...user,internal:true}, tool]), [0,2,22,42,62]);
  assert.deepEqual(pageStarts([tool,...Array(20).fill(user)]), [0]);
  assert.deepEqual(pageStarts([]), [0]);
});

test('background previews never supersede a full read',async()=>{
  const seen:string[]=[];
  const request=latestOnly<string>(value=>seen.push(value),()=>seen.push('failed'));
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const full=request.run(async()=>{await gate;return 'full';});
  await request.run(async()=>'obsolete preview',true);
  release();await full;
  await request.run(async()=>'next preview',true);
  assert.deepEqual(seen,['full','next preview']);
});

test('superseded completions and failures never replace the current view', async () => {
  const seen: string[] = [];
  const request = latestOnly<string>(v => seen.push(v), () => seen.push('error'));
  let finish!: (v: string) => void;
  const first = request.run(() => new Promise<string>(resolve => { finish = resolve; }));
  const second = request.run(async () => { throw Error('late'); });
  await request.run(async () => 'current');
  finish('late');
  await Promise.all([first,second]);
  assert.deepEqual(seen, ['current']);
});
