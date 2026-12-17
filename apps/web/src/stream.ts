export interface ToolCall {id:string;name:string;arguments?:unknown}
export interface ChatEvent {
  type: string;
  runId?: string;
  text?: string;
  detail?: string;
  call?: ToolCall;
  applied?:boolean;
  instructionId?:string;
  content?:string;
  result?: {text?:string; aborted?:boolean; error?:string;call?:ToolCall;content?:string;isError?:boolean;durationMs?:number};
}

// The chat endpoint writes one JSON data line per event. EOF alone isn't success.
export async function readEvents(body: ReadableStream<Uint8Array>, accept:(event:ChatEvent)=>void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let terminal = false;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value,{stream:true});
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const event: ChatEvent = JSON.parse(line.slice(5));
        if (event.type === 'done') terminal = true;
        accept(event);
      }
    }
    if (!terminal || buffer.trim()) throw Error('Incomplete SSE');
  } catch(error) {
    void reader.cancel().catch(()=>{});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
