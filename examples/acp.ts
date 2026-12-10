import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';

interface Turn { sessionId: string; runId?: string; cancelled: boolean }
const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code });

export async function runAcp() {
  const port = Number(process.env['PORT'] ?? 3210);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  const post = async (route: string, body: object) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => { throw new Error(`Long chat service unavailable on port ${port}; start npm run chat first`); });
    // A stale cancel does not decide the outcome; the original chat stream does.
    if (route === 'runs/cancel' && response.status === 409) await response.body?.cancel();
    else if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
    return response;
  };
  let closing = false, initialized = false;
  const send = (message: object) => { if (!closing) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); };
  const sessions = new Set<string>(), turns = new Map<string, Turn>();
  const cancel = async (turn: Turn) => {
    turn.cancelled = true;
    if (turn.runId) await post('runs/cancel', { sessionId: turn.sessionId, runId: turn.runId });
  };
  async function dispatch(method: string, params: Record<string, unknown>) {
    if (method === 'initialize') {
      initialized = true;
      return { protocolVersion: 1, agentInfo: { name: 'long', version: '0.1.0' }, agentCapabilities: {}, authMethods: [] };
    }
    if (!initialized) throw rpcError(-32600, 'Initialize first');
    if (method === 'session/new') {
      const cwd = params['cwd'];
      if (typeof cwd !== 'string' || !isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory()) throw rpcError(-32602, 'Expected an absolute workspace directory');
      if (Array.isArray(params['mcpServers']) && params['mcpServers'].length) console.error('Client MCP servers are not forwarded. Configure tools on the Long chat service.');
      const { workspace } = await (await post('workspaces', { path: cwd })).json();
      const { session } = await (await post('sessions', { workspaceId: workspace.id, title: 'ACP' })).json();
      sessions.add(session.id);
      return { sessionId: session.id };
    }
    if (method !== 'session/cancel' && method !== 'session/prompt') throw rpcError(-32601, 'Unknown method');
    const sessionId = params['sessionId'];
    if (typeof sessionId !== 'string' || !sessions.has(sessionId)) throw rpcError(-32602, 'Unknown session');
    const active = turns.get(sessionId);
    if (method === 'session/cancel') { if (active) await cancel(active); return {}; }
    if (active) throw rpcError(-32600, 'Session is busy');
    const prompt = params['prompt'];
    if (!Array.isArray(prompt) || !prompt.length) throw rpcError(-32602, 'Expected non-empty prompt');
    const message = prompt.map(block => {
      if (block?.type === 'text' && typeof block.text === 'string') return block.text;
      if (block?.type === 'resource_link' && typeof block.name === 'string' && typeof block.uri === 'string' && URL.canParse(block.uri)) return `${block.name}: ${block.uri}`;
      throw rpcError(-32602, 'Expected text or a named resource link with a URI');
    }).join('\n');
    const turn: Turn = { sessionId, cancelled: false };
    turns.set(sessionId, turn);
    const update = (value: object) => send({ method: 'session/update', params: { sessionId, update: value } });
    try {
      const { body } = await post('chat', { sessionId, cancelOnDisconnect: true, message });
      const announced = new Set<string>();
      if (!body) throw new Error('Missing run stream');
      const lines = createInterface({ input: Readable.fromWeb(body as ReadableStream<Uint8Array>), crlfDelay: Infinity });
      let stopReason: string | undefined, error: string | undefined;
      for await (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const e = JSON.parse(line.slice(6));
        switch (e.type) {
          case 'run-start': turn.runId = e.runId; if (turn.cancelled) await cancel(turn); break;
          case 'text-delta': update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: e.text } }); break;
          case 'tool-call':
            announced.add(e.call.id);
            update({ sessionUpdate: 'tool_call', toolCallId: e.call.id, title: e.call.name, status: 'in_progress' });
            break;
          case 'tool-result': {
            const { call, isError, content } = e.result;
            update({ sessionUpdate: announced.delete(call.id) ? 'tool_call_update' : 'tool_call', toolCallId: call.id,
              title: call.name, status: isError ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text: content } }] });
            break;
          }
          case 'error': error = e.detail; break;
          case 'done':
            if (e.result.aborted) stopReason = 'cancelled';
            else {
              switch (e.result.finishReason) {
                case 'length': stopReason = 'max_tokens'; break;
                case 'max-steps': stopReason = 'max_turn_requests'; break;
                case 'content-filter': stopReason = 'refusal'; break;
                default: stopReason = 'end_turn';
              }
              if (e.result.error) error = e.result.error;
            }
            break;
        }
      }
      if (error || !stopReason) throw new Error(error ?? 'Run stream ended without completion');
      return { stopReason };
    } finally { turns.delete(sessionId); }
  }
  async function handle(line: string) {
    let req;
    try { req = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: 'Invalid JSON' } }); return; }
    const id = req?.id;
    if (req?.jsonrpc !== '2.0' || typeof req.method !== 'string' ||
        (id != null && typeof id !== 'string' && !Number.isFinite(id))) {
      send({ id: null, error: { code: -32600, message: 'Invalid request' } }); return;
    }
    if (req.id === undefined && req.method !== 'session/cancel') return;
    try { const result = await dispatch(req.method, req.params ?? {}); if (req.id !== undefined) send({ id: req.id, result }); }
    catch (err) { const message = err instanceof Error ? err.message : String(err); if (req.id !== undefined) send({ id: req.id, error: { code: (err as {code?: number}).code ?? -32603, message } }); else console.error(message); }
  }
  const pending = new Set<Promise<void>>();
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const work = handle(line); pending.add(work); void work.then(() => pending.delete(work));
  }
  closing = true;
  await Promise.allSettled([...turns.values()].map(cancel));
  await Promise.allSettled(pending);
}
