import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { readDaemonInfo } from './daemon.ts';
import { serverText, withRequestLocale } from './server-locale.ts';

interface Turn { sessionId: string; runId?: string; cancelled: boolean }
const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code });

export async function runAcp() {
  const locale = /^en(?:$|[-_.])/i.test(process.env['LONG_LOCALE'] ?? process.env['LC_ALL'] ?? process.env['LANG'] ?? '') ? 'en' : 'zh-CN';
  const t = (key: string) => withRequestLocale(locale, () => serverText(key));
  const port = Number(process.env['PORT'] ?? 3210);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  const authHeaders = async (): Promise<Record<string, string>> => {
    const info = await readDaemonInfo();
    return info?.port === port ? { 'x-long-client': info.token } : {};
  };
  const post = async (route: string, body: object) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', ...await authHeaders() }, body: JSON.stringify(body) }).catch(() => { throw new Error(`Long chat service unavailable on port ${port}; start npm run chat first`); });
    // A stale cancel does not decide the outcome; the original chat stream does.
    if (route === 'runs/cancel' && response.status === 409) await response.body?.cancel();
    else if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
    return response;
  };
  let closing = false, initialized = false;
  const send = (message: object) => { if (!closing) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); };
  const sessions = new Set<string>(), turns = new Map<string, Turn>();
  // MCP servers belong to the ACP session that supplied them. The Long server
  // keeps their tool connections process-local and never persists credentials.
  const sessionMcp = new Map<string, unknown[]>();
  const mcpServers = (value: unknown): unknown[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw rpcError(-32602, 'Expected an mcpServers array');
    return value;
  };
  const modelsFor = async (selected?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/info`, { redirect: 'error', headers: await authHeaders() }).catch(() => {
      throw new Error(`Long chat service unavailable on port ${port}; start npm run chat first`);
    });
    if (!response.ok) throw new Error(`Cannot load Long model catalog: HTTP ${response.status}`);
    const info = await response.json() as { model?: unknown; models?: unknown };
    const ids = Array.isArray(info.models) ? info.models.filter((value): value is string => typeof value === 'string' && value !== '') : [];
    const currentModelId = typeof selected === 'string' && selected ? selected : typeof info.model === 'string' && info.model ? info.model : undefined;
    if (currentModelId && !ids.includes(currentModelId)) ids.unshift(currentModelId);
    return { availableModels: ids.map(modelId => ({ modelId, name: modelId })), currentModelId };
  };
  const modelConfigOptions = ({ availableModels, currentModelId }: Awaited<ReturnType<typeof modelsFor>>) => currentModelId ? [{
    id: 'model', name: t('server.acpModel'), category: 'model', type: 'select', currentValue: currentModelId,
    options: availableModels.map(({ modelId, name }) => ({ value: modelId, name })),
  }] : [];
  const modelSetup = async (selected?: unknown) => {
    const models = await modelsFor(selected);
    // Legacy ACP model state requires a currentModelId; omit it when no model is configured.
    return { ...(models.currentModelId ? { models } : {}), configOptions: modelConfigOptions(models) };
  };
  const samePath = async (left: string, right: string) => {
    const canonical = async (value: string) => {
      const path = await realpath(value).catch(() => resolve(value));
      return process.platform === 'win32' ? path.toLowerCase() : path;
    };
    return await canonical(left) === await canonical(right);
  };
  const restore = async (params: Record<string, unknown>) => {
    const sessionId = params['sessionId'], cwd = params['cwd'];
    if (typeof sessionId !== 'string' || !sessionId) throw rpcError(-32602, 'Expected a session id');
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw rpcError(-32602, 'Expected an absolute workspace directory');
    const suppliedMcp = mcpServers(params['mcpServers']);
    const response = await fetch(`http://127.0.0.1:${port}/api/sessions/${encodeURIComponent(sessionId)}`, { redirect: 'error', headers: await authHeaders() }).catch(() => {
      throw new Error(`Long chat service unavailable on port ${port}; start npm run chat first`);
    });
    if (response.status === 404) {
      await response.body?.cancel();
      throw rpcError(-32002, 'Unknown session');
    }
    if (!response.ok) throw rpcError(response.status === 400 || response.status === 422 ? -32602 : -32603, (await response.json().catch(() => ({}))).error ?? `HTTP ${response.status}`);
    const snapshot = await response.json() as { workspace?: { path?: unknown }; session?: { model?: unknown } };
    if (typeof snapshot.workspace?.path !== 'string' || !(await samePath(snapshot.workspace.path, cwd))) {
      throw rpcError(-32602, 'Session workspace does not match cwd');
    }
    sessions.add(sessionId);
    sessionMcp.set(sessionId, suppliedMcp);
    return await modelSetup(snapshot.session?.model);
  };
  const selectModel = async (sessionId: string, modelId: unknown) => {
    if (typeof modelId !== 'string' || !modelId.trim()) throw rpcError(-32602, 'Expected a model id');
    const response = await fetch(`http://127.0.0.1:${port}/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH', redirect: 'error', headers: { 'content-type': 'application/json', ...await authHeaders() }, body: JSON.stringify({ model: modelId }),
    }).catch(() => { throw new Error(`Long chat service unavailable on port ${port}; start npm run chat first`); });
    if (response.status === 400 || response.status === 404) {
      await response.body?.cancel();
      throw rpcError(-32602, 'Unknown Long model');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw rpcError(response.status === 409 ? -32600 : -32603, response.status === 409 ? 'Session is busy' : `HTTP ${response.status}`);
    }
    await response.body?.cancel();
    return {};
  };
  const cancel = async (turn: Turn) => {
    turn.cancelled = true;
    if (turn.runId) await post('runs/cancel', { sessionId: turn.sessionId, runId: turn.runId });
  };
  async function dispatch(method: string, params: Record<string, unknown>) {
    if (method === 'initialize') {
      initialized = true;
      return {
        protocolVersion: 1, agentInfo: { name: 'long', version: '0.1.0' },
        agentCapabilities: { sessionCapabilities: { resume: {} } }, authMethods: [],
      };
    }
    if (!initialized) throw rpcError(-32600, 'Initialize first');
    if (method === 'session/new') {
      const cwd = params['cwd'];
      if (typeof cwd !== 'string' || !isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory()) throw rpcError(-32602, 'Expected an absolute workspace directory');
      const suppliedMcp = mcpServers(params['mcpServers']);
      const { workspace } = await (await post('workspaces', { path: cwd })).json();
      const { session } = await (await post('sessions', { workspaceId: workspace.id, title: 'ACP' })).json();
      sessions.add(session.id);
      sessionMcp.set(session.id, suppliedMcp);
      return { sessionId: session.id, ...await modelSetup(session.model) };
    }
    if (method === 'session/resume') return await restore(params);
    if (method !== 'session/cancel' && method !== 'session/prompt' && method !== 'session/set_model' && method !== 'session/set_config_option') throw rpcError(-32601, 'Unknown method');
    const sessionId = params['sessionId'];
    if (typeof sessionId !== 'string' || !sessions.has(sessionId)) throw rpcError(-32602, 'Unknown session');
    if (method === 'session/set_model') return await selectModel(sessionId, params['modelId']);
    if (method === 'session/set_config_option') {
      if (params['configId'] !== 'model') throw rpcError(-32602, t('server.acpUnknownConfig'));
      const value = params['value'];
      if (typeof value !== 'string' || !value.trim() || params['type'] === 'boolean') throw rpcError(-32602, t('server.acpExpectedModel'));
      const modelId = value.trim();
      // Fetch the catalog before writing, so a failed catalog lookup cannot report a successful write as failed.
      const models = await modelsFor(modelId);
      await selectModel(sessionId, modelId);
      return { configOptions: modelConfigOptions(models) };
    }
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
    const startedAt = Date.now();
    let lastReceivedAt = startedAt;
    let compactionId: string | undefined;
    let compactions = 0;
    const finishCompaction = (status: 'completed' | 'failed') => {
      if (!compactionId) return;
      update({ sessionUpdate: 'tool_call_update', toolCallId: compactionId, status });
      compactionId = undefined;
    };
    try {
      const { body } = await post('chat', { sessionId, cancelOnDisconnect: true, message, mcpServers: sessionMcp.get(sessionId) ?? [] });
      const announced = new Set<string>();
      if (!body) throw new Error('Missing run stream');
      const lines = createInterface({ input: Readable.fromWeb(body as ReadableStream<Uint8Array>), crlfDelay: Infinity });
      let stopReason: string | undefined, error: string | undefined;
      for await (const line of lines) {
        lastReceivedAt = Date.now();
        if (!line.startsWith('data: ')) continue;
        const e = JSON.parse(line.slice(6));
        switch (e.type) {
          case 'run-start': turn.runId = e.runId; if (turn.cancelled) await cancel(turn); break;
          case 'context-status':
            if (e.status === 'start') {
              const existing = compactionId;
              compactionId ??= `long-compaction:${turn.runId ?? sessionId}:${++compactions}`;
              update({ sessionUpdate: existing ? 'tool_call_update' : 'tool_call', toolCallId: compactionId,
                title: t(e.phase === 'prefix' ? 'activity.compactPrefix' : 'activity.compactHistory'),
                kind: 'think', status: 'in_progress' });
            } else if (e.status === 'complete') finishCompaction('completed');
            break;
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
    } catch (error) {
      // stderr only: preserve the bounded transport cause without leaking request bodies or headers.
      const cause = error instanceof Error ? error.cause as { code?: unknown } | undefined : undefined;
      if (cause && typeof cause.code === 'string') console.error('[acp] stream failure', JSON.stringify({
        code: cause.code.slice(0, 80), sessionId: sessionId.slice(0, 100), runId: turn.runId?.slice(0, 100),
        elapsedMs: Date.now() - startedAt, idleMs: Date.now() - lastReceivedAt, cancelled: turn.cancelled,
      }));
      throw error;
    } finally {
      finishCompaction('failed');
      turns.delete(sessionId);
    }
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
