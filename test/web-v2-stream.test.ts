import test from 'node:test';
import assert from 'node:assert/strict';
import { readEvents } from '../apps/web/src/stream.ts';
import { channelFor } from '../apps/web/src/runs.ts';

test('cancelling manual compaction clears progress and preserves the draft', async t => {
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    const signal = init.signal!;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const animationFrame = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame');
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: () => {}, configurable: true });
  try {
    const channel = channelFor('cancel-compaction');
    channel.edit('/compact keep this');
    const pending = channel.compact(channel.draft);
    assert.ok(channel.notice());
    channel.cancelCompact();
    await pending;
    assert.equal(channel.notice(), '');
    assert.equal(channel.busy(), false);
    assert.equal(channel.draft, '/compact keep this');
  } finally {
    if (animationFrame) Object.defineProperty(globalThis, 'cancelAnimationFrame', animationFrame);
    else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
  }
});

test('malformed SSE cancels the unfinished transport',async()=>{
  let cancelled=false;
  const body=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: {bad}\n'));},cancel(){cancelled=true;}});
  await assert.rejects(readEvents(body,()=>{}),SyntaxError);
  assert.ok(cancelled);
  assert.equal(body.locked,false);
});

test('stream accepts split UTF-8 and refuses to infer success on a lost terminal event', async () => {
  const bytes = new TextEncoder().encode('data: {"type":"text-delta","text":"你好"}\n\ndata: {"type":"done","result":{}}\n\n');
  const body = new ReadableStream({start(c) { for (const b of bytes) c.enqueue(Uint8Array.of(b)); c.close(); }});
  const seen: string[] = [];
  await readEvents(body,e => seen.push(e.text ?? e.type));
  assert.deepEqual(seen,['你好','done']);
  await assert.rejects(readEvents(new Response('data: {"type":"run-start"}\n\n').body!,()=>{}));
});
