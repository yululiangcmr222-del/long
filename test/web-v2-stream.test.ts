import test from 'node:test';
import assert from 'node:assert/strict';
import { readEvents } from '../apps/web/src/stream.ts';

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
