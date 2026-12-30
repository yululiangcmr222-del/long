import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable, Writable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  agent, methods, ndJsonStream, PROTOCOL_VERSION, RequestError,
  type AgentRequestContext, type PromptRequest, type SessionConfigOption, type SessionUpdate,
  type SetSessionConfigOptionRequest, type StopReason, type ToolCall as AcpToolCall, type ToolCallLocation, type ToolKind,
} from '@agentclientprotocol/sdk';
import type { ToolCall } from '@long/ai';
import type { ToolResult } from '@long/agent-core';
import { resolveSafePath } from '@long/coding-agent';
import { readDaemonInfo } from './daemon.ts';
import { serverText, withRequestLocale } from './server-locale.ts';

interface Turn { sessionId: string; admissionId?: string; runId?: string; cancelled: boolean; finishing?: boolean }
interface RecoveryState {
  blockedRun?: { runId: string; reason: 'save-failed'; recoveryAction: 'retry-save' | null } | null;
  recoveryPending?: boolean;
  recoveryWarning?: string;
}

const toolKinds = new Map<string, ToolKind>([
  ['read', 'read'], ['list', 'read'], ['stat', 'read'], ['load_skill', 'read'], ['read_attachment', 'read'],
  ['write', 'edit'], ['edit', 'edit'], ['move', 'move'], ['delete', 'delete'], ['search', 'search'],
  ['bash', 'execute'], ['run_js', 'execute'], ['http_request', 'fetch'],
]);

async function toolLocations(cwd: string, { name, arguments: args }: ToolCall) {
  if (!args || !['read', 'write', 'edit', 'stat', 'delete', 'move'].includes(name)) return;
  const paths = name === 'move' ? [args.from, args.to] : [args.path];
  const locations: ToolCallLocation[] = [];
  for (const input of paths) {
    if (typeof input !== 'string') continue;
    // Client follow-along must not open an out-of-workspace path, even on a rejected call.
    const path = await resolveSafePath(cwd, () => realpath(cwd), input).catch(() => undefined);
    if (!path) continue;
    const line = args.offset;
    locations.push(name === 'read' && typeof line === 'number' && Number.isInteger(line) && line > 0 && line <= 0xffffffff
      ? { path, line } : { path });
  }
  return locations.length ? locations : undefined;
}

// Keep original IDs where possible. After resume, or once the bounded cache fills,
// the client may have seen any provider ID, so use the agent's own namespace.
function toolId(id: string, seen?: Set<string>) {
  if (!seen || seen.size >= 1024 || !id || id.length > 256 || id.startsWith('long-') || seen.has(id)) {
    return `long-tool:${randomUUID()}`;
  }
  seen.add(id);
  return id;
}

function objectParams(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw RequestError.invalidParams();
  return value as Record<string, unknown>;
}

export async function runAcp() {
  const locale = /^en(?:$|[-_.])/i.test(process.env['LONG_LOCALE'] ?? process.env['LC_ALL'] ?? process.env['LANG'] ?? '') ? 'en' : 'zh-CN';
  const t = (key: string, options?: Record<string, unknown>) => withRequestLocale(locale, () => serverText(key, options));
  const port = Number(process.env['PORT'] ?? 3210);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(t('server.acpPort'));
  const shutdown = new AbortController();
  const request = async (route: string, method = 'GET', body?: object) => {
    const info = await readDaemonInfo();
    const headers: Record<string, string> = { 'x-long-locale': locale };
    if (info?.port === port) headers['x-long-client'] = info.token;
    if (body) headers['content-type'] = 'application/json';
    return fetch(`http://127.0.0.1:${port}/api/${route}`, {
      method, redirect: 'error', headers, body: JSON.stringify(body), signal: shutdown.signal,
    }).catch(() => { throw new Error(t('server.acpUnavailable', { port })); });
  };
  let mcpLease: Promise<string | undefined> | undefined;
  const openMcpLease = async () => {
    const response = await request('acp/mcp-lease', 'POST', {});
    const id = response.headers.get('x-long-acp-mcp-lease');
    if (response.ok && id && response.body) {
      // Keep this stream open until stdio closes; losing it also releases MCP after a hard exit.
      void (async () => {
        try { for await (const _ of Readable.fromWeb(response.body! as NodeReadableStream<Uint8Array>)) { /* drain heartbeats */ } }
        catch { /* daemon or ACP connection closed */ }
        finally { mcpLease = undefined; }
      })();
      return id;
    }
    await response.body?.cancel();
    if (response.status !== 404 && response.status !== 405) throw new Error(`HTTP ${response.status}`);
    return undefined; // Older daemons keep their existing session-scoped MCP behavior.
  };
  const post = async (route: string, body: object) => {
    const response = await request(route, 'POST', body);
    if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
    return response;
  };
  const turns = new Map<string, Turn>();
  let nativeCompaction = false;
  let nativeNotices = false;
  const sessions = new Map<string, { sessionId: string; cwd: string; mcpServers: unknown[]; toolIds?: Set<string> }>();
  const unknownSession = (sessionId: string) => new RequestError(-32002, t('server.acpUnknownSession'), { sessionId });
  const sessionFor = (id: unknown) => {
    if (typeof id !== 'string' || !id) throw new RequestError(-32602, t('server.invalidSessionId'));
    const session = sessions.get(id);
    if (!session) throw unknownSession(id);
    return session;
  };
  const missingSession = (sessionId: string) => {
    sessions.delete(sessionId);
    return unknownSession(sessionId);
  };
  const recoveryState = ({ blockedRun, recoveryWarning, recoveryPending }: RecoveryState) => {
    if (!blockedRun && !recoveryWarning && !recoveryPending) return;
    const message = recoveryPending ? t('server.runtimeRetrying')
      : blockedRun?.recoveryAction === 'retry-save' ? t('server.acpRetrySave')
      : blockedRun ? t('server.runtimeBlocked') : recoveryWarning;
    return { blockedRun, recoveryWarning, recoveryPending, message };
  };
  const chatError = (sessionId: string, status: number, payload: RecoveryState & { error?: string }) => {
    if (status === 404) return missingSession(sessionId);
    const recovery = recoveryState(payload);
    return new RequestError(-32603, recovery?.message ?? payload.error ?? `HTTP ${status}`, recovery && { sessionId, ...recovery });
  };
  // Keep Long's optional MCP list and map-style env/headers intact for connectAcpMcp validation.
  const setupParams = (value: unknown) => {
    const { cwd, mcpServers = [], sessionId, systemPrompt } = objectParams(value);
    if (systemPrompt != null) throw new RequestError(-32602, t('server.acpSystemPrompt'));
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw new RequestError(-32602, t('server.acpWorkspace'));
    if (!Array.isArray(mcpServers)) throw new RequestError(-32602, t('server.acpMcp'));
    return { cwd, mcpServers, sessionId };
  };
  const readCatalog = async () => {
    const response = await request('info');
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(t('server.acpCatalog', { status: response.status }));
    }
    return await response.json() as { model?: unknown; models?: unknown };
  };
  const modelsFor = (info: Awaited<ReturnType<typeof readCatalog>>, selected?: unknown) => {
    const ids = Array.isArray(info.models) ? info.models.filter((value): value is string => typeof value === 'string' && value !== '') : [];
    const currentModelId = typeof selected === 'string' && selected ? selected : typeof info.model === 'string' && info.model ? info.model : undefined;
    if (currentModelId && !ids.includes(currentModelId)) ids.unshift(currentModelId);
    return { availableModels: ids.map(modelId => ({ modelId, name: modelId })), currentModelId };
  };
  const modelConfigOptions = ({ availableModels, currentModelId }: ReturnType<typeof modelsFor>): SessionConfigOption[] => currentModelId ? [{
    id: 'model', name: t('server.acpModel'), category: 'model', type: 'select', currentValue: currentModelId,
    options: availableModels.map(({ modelId, name }) => ({ value: modelId, name })),
  }] : [];
  const modelSetup = (catalog: Awaited<ReturnType<typeof readCatalog>>, selected?: unknown) => {
    const models = modelsFor(catalog, selected);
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
  const createSession = async ({ cwd, mcpServers }: ReturnType<typeof setupParams>) => {
    if (!(await stat(cwd).catch(() => null))?.isDirectory()) throw new RequestError(-32602, t('server.acpWorkspace'));
    const catalog = await readCatalog();
    const { workspace } = await (await post('workspaces', { path: cwd })).json();
    const { session } = await (await post('sessions', { workspaceId: workspace.id, title: 'ACP' })).json();
    const setup = modelSetup(catalog, session.model);
    sessions.set(session.id, { sessionId: session.id, cwd: workspace.path, mcpServers, toolIds: new Set() });
    return { sessionId: session.id, ...setup };
  };
  const restore = async ({ sessionId, cwd, mcpServers }: ReturnType<typeof setupParams>, client: AgentRequestContext<PromptRequest>['client']) => {
    if (typeof sessionId !== 'string' || !sessionId) throw new RequestError(-32602, t('server.invalidSessionId'));
    const response = await request(`sessions/${encodeURIComponent(sessionId)}`);
    if (response.status === 404) {
      await response.body?.cancel();
      throw missingSession(sessionId);
    }
    if (!response.ok) throw new RequestError(response.status === 400 || response.status === 422 ? -32602 : -32603, (await response.json().catch(() => ({}))).error ?? `HTTP ${response.status}`);
    const snapshot = await response.json() as RecoveryState & { workspace?: { path?: unknown }; session?: { model?: unknown } };
    if (typeof snapshot.workspace?.path !== 'string' || !(await samePath(snapshot.workspace.path, cwd))) {
      throw new RequestError(-32602, t('server.acpMismatch'));
    }
    const setup = modelSetup(await readCatalog(), snapshot.session?.model);
    const recovery = recoveryState(snapshot);
    if (recovery?.message) {
      const update: SessionUpdate = nativeNotices
        ? { sessionUpdate: 'notice', severity: 'warning', title: recovery.message, _meta: { long: recovery } }
        : { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: recovery.message } };
      await client.notify(methods.client.session.update, { sessionId, update });
    }
    sessions.set(sessionId, { sessionId, cwd: snapshot.workspace.path, mcpServers });
    return recovery ? { ...setup, _meta: { long: recovery } } : setup;
  };
  const selectModel = async (sessionId: string, modelId: unknown) => {
    if (typeof modelId !== 'string' || !modelId.trim()) throw new RequestError(-32602, t('server.acpExpectedModel'));
    const response = await request(`sessions/${encodeURIComponent(sessionId)}`, 'PATCH', { model: modelId });
    if (response.status === 400 || response.status === 404) {
      await response.body?.cancel();
      if (response.status === 404) throw missingSession(sessionId);
      throw new RequestError(-32602, t('server.acpUnknownModel'));
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new RequestError(response.status === 409 ? -32600 : -32603, response.status === 409 ? t('server.acpBusy') : `HTTP ${response.status}`);
    }
    await response.body?.cancel();
    return {};
  };
  const cancel = async (turn: Turn) => {
    if (turn.finishing) return;
    turn.cancelled = true;
    if (turn.runId || turn.admissionId) {
      const response = await request('runs/cancel', 'POST', { sessionId: turn.sessionId, runId: turn.runId, admissionId: turn.admissionId });
      // A stale cancel does not decide the outcome; the original chat stream does.
      if (!response.ok && response.status !== 409) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
      await response.body?.cancel();
    }
  };
  const cancelSession = async (id: unknown, checkIdle = false) => {
    const { sessionId } = sessionFor(id);
    const active = turns.get(sessionId);
    if (active) await cancel(active);
    else if (checkIdle) {
      const response = await request(`sessions/${encodeURIComponent(sessionId)}`);
      await response.body?.cancel();
      if (response.status === 404) throw missingSession(sessionId);
      if (!response.ok) throw new RequestError(-32603, `HTTP ${response.status}`);
    }
  };
  const configure = async ({ sessionId, configId, value }: SetSessionConfigOptionRequest) => {
    sessionFor(sessionId);
    if (configId !== 'model') throw new RequestError(-32602, t('server.acpUnknownConfig'));
    if (typeof value !== 'string' || !value.trim()) throw new RequestError(-32602, t('server.acpExpectedModel'));
    const modelId = value.trim();
    // Fetch the catalog before writing, so a failed catalog lookup cannot report a successful write as failed.
    const models = modelsFor(await readCatalog(), modelId);
    await selectModel(sessionId, modelId);
    return { configOptions: modelConfigOptions(models) };
  };
  async function runPrompt({ params: { sessionId, prompt }, client, signal }: AgentRequestContext<PromptRequest>) {
    const { cwd, mcpServers, toolIds } = sessionFor(sessionId);
    const useCompaction = nativeCompaction;
    if (turns.has(sessionId)) throw new RequestError(-32600, t('server.acpBusy'));
    if (!prompt.length) throw new RequestError(-32602, t('server.acpPrompt'));
    const message = prompt.map(block => {
      if (block.type === 'text') return block.text;
      if (block.type === 'resource_link' && URL.canParse(block.uri)) return `${block.name}: ${block.uri}`;
      throw new RequestError(-32602, t('server.acpBlock'));
    }).join('\n');
    const turn: Turn = { sessionId, cancelled: false };
    turns.set(sessionId, turn);
    const update = async (update: SessionUpdate) => {
      if (!connection.signal.aborted) await client.notify(methods.client.session.update, { sessionId, update });
    };
    const startedAt = Date.now();
    let lastReceivedAt = startedAt;
    let stopReason: StopReason | undefined, error: string | undefined;
    let compactionId: string | undefined;
    const finishCompaction = async (status: 'completed' | 'failed' | 'cancelled') => {
      if (!compactionId) return;
      const id = compactionId;
      compactionId = undefined;
      await update(useCompaction
        ? { sessionUpdate: 'compaction_update', compactionId: id, status, error: status === 'failed' ? error : undefined }
        : { sessionUpdate: 'tool_call_update', toolCallId: id, status: status === 'cancelled' ? 'failed' : status });
    };
    // Long emits a batch's results in call order, even when the provider repeats an ID.
    const announced = new Map<string, string[]>();
    let input: Readable | undefined;
    // Cancellation is best effort here; only the chat stream decides the prompt outcome.
    const cancelPrompt = () => cancel(turn).catch(() => console.error('[acp] Could not forward prompt cancellation.'));
    // The SDK also aborts request signals on EOF. Connection cleanup handles that case.
    const onAbort = () => { if (!connection.signal.aborted) void cancelPrompt(); };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    try {
      if (turn.cancelled) return { stopReason: 'cancelled' as const };
      const lease = mcpServers.length ? await (mcpLease ??= openMcpLease().catch(error => { mcpLease = undefined; throw error; })) : undefined;
      if (turn.cancelled) return { stopReason: 'cancelled' as const };
      const response = await request('chat', 'POST', { sessionId, cancelOnDisconnect: true, cancelBeforeRun: true, message, mcpServers, mcpLease: lease });
      if (!response.ok) throw chatError(sessionId, response.status, await response.json().catch(() => ({})));
      const { body } = response;
      if (!body) throw new Error(t('server.acpMissingStream'));
      input = Readable.fromWeb(body as NodeReadableStream<Uint8Array>);
      const lines = createInterface({ input, crlfDelay: Infinity });
      for await (const line of lines) {
        lastReceivedAt = Date.now();
        if (!line.startsWith('data: ')) continue;
        const e = JSON.parse(line.slice(6));
        switch (e.type) {
          case 'run-rejected': throw chatError(sessionId, e.status, e.payload);
          case 'run-pending':
          case 'run-start': {
            const hadCancelTarget = turn.admissionId !== undefined;
            if (e.type === 'run-pending') turn.admissionId = e.admissionId;
            else turn.runId = e.runId;
            if (turn.cancelled && !hadCancelTarget) {
              const forwarding = cancelPrompt();
              if (connection.signal.aborted) await forwarding;
            }
            break;
          }
          case 'step-start':
            // A new model request cannot continue a previous step's unfinished compaction.
            await finishCompaction('failed');
            break;
          case 'context-status':
            if (e.status === 'start') {
              const existing = compactionId;
              compactionId ??= `long-compaction:${randomUUID()}`;
              if (useCompaction) {
                await update({ sessionUpdate: 'compaction_update', compactionId, status: 'in_progress',
                  _meta: { long: { phase: e.phase, retry: e.retry, delayMs: e.delayMs } } });
              } else {
                const title = e.retry ? t('activity.retry', { retry: e.retry })
                  : t(e.phase === 'prefix' ? 'activity.compactPrefix' : 'activity.compactHistory');
                await update({ sessionUpdate: existing ? 'tool_call_update' : 'tool_call', toolCallId: compactionId,
                  title, kind: 'think', status: 'in_progress' });
              }
            } else if (e.status === 'complete') await finishCompaction('completed');
            break;
          case 'text-delta': await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: e.text } }); break;
          case 'tool-call':
          case 'tool-result': {
            const result: ToolResult | undefined = e.result;
            const call: ToolCall = result?.call ?? e.call;
            const queue = announced.get(call.id) ?? [];
            const previous = result && queue.shift();
            const item: AcpToolCall = { toolCallId: previous ?? toolId(call.id, toolIds), title: call.name };
            if (!previous) {
              item.name = call.name;
              item.kind = toolKinds.get(call.name) ?? 'other';
              item.locations = await toolLocations(cwd, call);
              // URLs, headers and bodies can carry credentials, even in malformed calls.
              if (call.name !== 'http_request') {
                item.rawInput = call.rawArguments?.length > 100_000 ? t('feedback.outputOmitted', { count: call.rawArguments.length })
                  : call.argumentError ? call.rawArguments : call.arguments;
              }
            }
            if (result) {
              if (!queue.length) announced.delete(call.id);
              const { content, durationMs, outcomeUnknown, diagnostic } = result;
              item.status = result.isError || outcomeUnknown ? 'failed' : 'completed';
              item.rawOutput = content;
              item.content = [{ type: 'content', content: { type: 'text', text: content } }];
              item._meta = { long: { durationMs, outcomeUnknown, diagnostic } };
            } else {
              queue.push(item.toolCallId);
              announced.set(call.id, queue);
              item.status = 'in_progress';
            }
            await update(previous ? { sessionUpdate: 'tool_call_update', ...item } : { sessionUpdate: 'tool_call', ...item });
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
      if (error || !stopReason) throw new Error(error ?? t('server.acpIncomplete'));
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
      turn.finishing = true;
      signal.removeEventListener('abort', onAbort);
      input?.destroy();
      try {
        await finishCompaction(stopReason === 'cancelled' && !error ? 'cancelled' : 'failed');
        for (const queue of announced.values()) for (const toolCallId of queue) {
          await update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', _meta: { long: { outcomeUnknown: true } },
            content: [{ type: 'content', content: { type: 'text', text: t('server.acpToolIncomplete') } }] });
        }
      } finally { turns.delete(sessionId); }
    }
  }

  // The SDK closes the transport on EOF, but Long must still drain active HTTP operations.
  const pending = new Set<Promise<unknown>>();
  async function handle<T>(work: Promise<T>) {
    pending.add(work);
    try { return await work; }
    catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError(-32603, error instanceof Error ? error.message : String(error));
    } finally { pending.delete(work); }
  }
  const session = methods.agent.session;
  const app = agent()
    .onRequest(methods.agent.initialize, ({ params }) => {
      nativeCompaction = !!params.clientCapabilities?.session?.compaction;
      nativeNotices = !!params.clientCapabilities?.session?.notices;
      return {
        protocolVersion: PROTOCOL_VERSION, agentInfo: { name: 'long', version: '0.1.0' },
        agentCapabilities: { sessionCapabilities: { resume: {} }, mcpCapabilities: { http: true } }, authMethods: [],
      };
    })
    .onRequest(session.new, setupParams, ({ params }) => handle(createSession(params)))
    .onRequest(session.resume, setupParams, ({ params, client }) => handle(restore(params, client)))
    .onRequest(session.setConfigOption, ({ params }) => handle(configure(params)))
    .onRequest(session.prompt, context => handle(runPrompt(context)))
    .onNotification(session.cancel, ({ params }) => handle(cancelSession(params.sessionId)))
    // Older clients use set_model and sometimes send cancel as a request.
    .onRequest('session/set_model', objectParams, ({ params }) => handle(selectModel(sessionFor(params.sessionId).sessionId, params.modelId)))
    .onRequest(session.cancel, objectParams, async ({ params }) => { await handle(cancelSession(params.sessionId, true)); return {}; });
  const connection = app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>));
  await connection.closed;
  const deadline = setTimeout(() => shutdown.abort(), 3000);
  try {
    await Promise.allSettled([...turns.values()].map(cancel));
    await Promise.allSettled(pending);
  } finally { clearTimeout(deadline); shutdown.abort(); }
}
