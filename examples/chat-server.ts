/**
 * Chat page for the harness: static UI + workspace/session API + streaming.
 *
 *   npm run chat            # http://127.0.0.1:3210
 *   PORT=4000 npm run chat
 *
 * Model:
 * - a **workspace** is a directory the agent may operate on
 * - a **session** is one conversation inside a workspace, persisted to disk
 *
 * With OPENAI_API_KEY (or DEEPSEEK_API_KEY) set, the page talks to the real
 * model through `OpenAICompatibleProvider`; otherwise it falls back to the
 * offline `MockProvider` so the UI is always demo-able.
 */
import { createReadStream } from 'node:fs';
import { lockDataDirectory } from './data-directory-lock.ts';
import { createHash, randomUUID } from 'node:crypto';
import { AgentRuntime } from '@long/agent-runtime';
import { loadProjectInstructions } from './project-instructions.ts';
import { saveUpload } from './file-upload.ts';
import { generateSessionTitle } from './session-title.ts';
import { estimateContextBudget } from './context-budget.ts';
import { compactingProvider, projectContext } from './context-compaction.ts';
import { ModelSettingsStore, modelKey, modelExtra } from './model-settings.ts';
import { defaultHidden, ignoredFiles } from './file-candidates.ts';
import { mkdir, readdir, realpath, stat, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Agent } from '@long/agent-core';
import type { AgentEvent, ToolDefinition } from '@long/agent-core';
import { MockProvider, OpenAICompatibleProvider, textTurn, toolCallTurn } from '@long/ai';
import type { ChatRequest, LLMProvider, Message, ProviderEvent } from '@long/ai';
import { createAtomicTools } from '@long/coding-agent';
import { loadEnvFile } from './env.ts';
import { SessionStore, WorkspaceRegistry, deriveTitle, toMeta } from './chat-store.ts';
import type { SessionRecord, WorkspaceInfo } from './chat-store.ts';

const DEFAULT_SYSTEM = [
  '你是一个简洁、可靠的助手。',
  '回答用用户的语言；需要时先给出结论，再补充关键细节。',
  '如果调用了工具，把工具结果自然融入回答，不要复述原始 JSON。',
  '默认工具为 read / write / edit / bash，以实际提供的工具为准。用 read 检查文件，用 bash 列目录、搜索、执行 git、构建、测试和脚本。所有平台统一 Bash 语法，Windows 使用 Git Bash，不使用 CMD 语法。',
  '需要事实性信息时先调用工具，不要凭猜测回答，也不要声称无法访问本机或无法联网。',
  '高效操作：先用 bash 搜索定位目标，限定目录、文件类型和结果上限；再用 read 的 offset/limit 读取相关段落，避免反复读取整个文件。',
  '调查先用用户提供的完整标题、ID 等精确定位，时间范围仅作补充。拿到关联任务 ID 后优先查询该任务状态、失败阶段和原始异常。关键证据拿不到时明确阻塞并收口，不用反复检查音频、历史规律、并发或字符集来替代目标任务证据。已确认事实不要重复查询；假设必须标明未验证。',
  '精确定位后优先查状态、错误码、关联任务、产物是否存在及长度、关键时间；不要仅凭状态判断失败阶段。日志先筛选状态变化和异常，避免重复轮询全文；拿到阶段证据立即简短汇报，再查剩余未知项。不要打印凭证或正文样本，不覆盖已有探测脚本。搜索优先用限定目录的 rg；排除依赖目录应在搜索阶段完成，而非事后 grep -v。',
  '生产排查先定位目标记录，再沿任务 ID 查询上游；数据库查询限定记录数和必要字段，不输出整批记录、完整转写、凭证或连接串。命令超时或输出截断不是完整证据；先调整查询或按需读取保存的输出，不重复无效命令。',
  '同一轮可请求多个独立只读文件工具；有依赖的操作必须按顺序。同一文件多处修改合并为一次 edit edits 数组，各项匹配修改前原文且不能重叠。',
  '不要为了确认刚刚成功的写入而重复读取，除非需要新的上下文或出现错误。write 用于新文件或完整重写；批量机械修改可用脚本。',
  '完成一组修改后集中执行相关测试或构建，失败时针对错误修复；不要用大量零碎文件调用代替合适的命令。执行工具不可用时如实说明，不声称已验证。',
].join('');

export interface ChatServerOptions {
  /** Inject a provider (tests); defaults to env-based live or offline demo. */
  provider?: LLMProvider;
  model?: string;
  system?: string;
  /** Directory with index.html / app.js / styles.css. Defaults to `examples/web`. */
  webRoot?: string;
  /** Directory holding `workspaces.json` and `sessions/`. Defaults to `HARNESS_DATA_DIR` or `~/.harness-chat`. */
  dataDir?: string;
  /** Default workspace root. Defaults to `HARNESS_WORKSPACE` or a workspace inside the data directory. */
  workspace?: string;
  maxMessageChars?: number;
  /** Maximum model turns per run (1–200), defaults to HARNESS_MAX_STEPS or 48. */
  maxSteps?: number;
  mode?: 'demo' | 'live';
  /** Models offered to the UI. Defaults to `HARNESS_MODELS` (comma separated) or the default model. */
  models?: string[];
  /** Expose the `bash` tool. Defaults to `HARNESS_SHELL !== 'off'`. */
  allowShell?: boolean;
  /** Confine file tools only; does not sandbox shell or code. Defaults to true. */
  restrictToWorkspace?: boolean;
  /** Disable shell, code and network and force file confinement. Defaults to LONG_SANDBOX=on. */
  restrictedMode?: boolean;
  /** Tool set preset. Defaults to `HARNESS_PROFILE` or `coding`. */
  profile?: ToolProfile;
}

/** Presets for which low-level tools the agent gets. */
export type ToolProfile = 'coding' | 'full' | 'code' | 'read' | 'files';

const TOOL_PROFILES: Record<ToolProfile, readonly string[] | undefined> = {
  coding: ['read', 'write', 'edit', 'bash'],
  full: undefined,
  code: ['run_js'],
  read: ['list', 'read', 'stat', 'search'],
  files: ['list', 'read', 'write', 'edit', 'stat', 'move', 'delete', 'search'],
};

export interface ChatServerInfo {
  mode: 'demo' | 'live';
  model: string;
  provider: string;
  workspace: string;
  dataDir: string;
  shell: boolean;
  sandbox: 'workspace' | 'open';
  profile: ToolProfile;
  models: string[];
  tools: string[];
}

/** Resolve the tool set from `options.profile`, `HARNESS_PROFILE` or `HARNESS_TOOLS`. */
export function resolveToolSelection(
  options: { profile?: ToolProfile },
  env: NodeJS.ProcessEnv,
): { profile: ToolProfile; only?: string[] } {
  const explicit = (env['HARNESS_TOOLS'] ?? '')
    .split(',')
    .map((name) => name.trim() === 'shell' ? 'bash' : name.trim())
    .filter((name) => name !== '');

  const requested = options.profile ?? env['HARNESS_PROFILE'] ?? 'coding';
  const profile: ToolProfile = requested in TOOL_PROFILES ? (requested as ToolProfile) : 'coding';
  if (profile !== requested) {
    console.warn(`Unknown HARNESS_PROFILE "${requested}", using "coding".`);
  }

  if (explicit.length > 0) return { profile, only: explicit };

  const preset = TOOL_PROFILES[profile];
  return preset === undefined ? { profile } : { profile, only: [...preset] };
}

/** Split `HARNESS_WORKSPACES`; semicolons work on every platform. */
export function parseWorkspaceList(value: string | undefined, fallback: string): string[] {
  const parts = (value ?? '')
    .split(/[;\r\n]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  return parts.length > 0 ? parts : [fallback];
}

/**
 * Build the HTTP server without listening on a port.
 *
 * Routes: `GET /` (UI), `GET /api/info`, `GET|POST /api/workspaces`,
 * `GET|POST /api/sessions`, `GET|PATCH|DELETE /api/sessions/:id`,
 * `POST /api/chat` (SSE).
 */
export function createChatServer(options: ChatServerOptions = {}): Server & { ready: Promise<void>; shutdown(): Promise<void> } {
  const webRoot = options.webRoot ?? resolve(import.meta.dirname, 'web');
  const maxMessageChars = options.maxMessageChars ?? 20_000;
  const maxSteps = Number(options.maxSteps ?? process.env['HARNESS_MAX_STEPS'] ?? 48);
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 200) {
    throw new Error('HARNESS_MAX_STEPS / maxSteps 必须是 1–200 的整数。');
  }
  const dataDir = options.dataDir ?? process.env['HARNESS_DATA_DIR'] ?? join(homedir(), '.harness-chat');
  const configuredWorkspace = options.workspace ?? process.env['HARNESS_WORKSPACE'];
  const defaultWorkspace = resolve(configuredWorkspace ?? join(dataDir, 'workspace'));
  const sandboxSetting = process.env['LONG_SANDBOX'];
  if (sandboxSetting !== undefined && sandboxSetting !== 'on' && sandboxSetting !== 'off') {
    throw new Error('LONG_SANDBOX 必须为 on 或 off。');
  }
  const restrictedMode = options.restrictedMode ?? sandboxSetting === 'on';
  const restrictToWorkspace = restrictedMode || (options.restrictToWorkspace ?? true);
  const allowShell = !restrictedMode && (options.allowShell ?? process.env['HARNESS_SHELL'] !== 'off');
  const toolSelection = resolveToolSelection(options, process.env);

  const registry = new WorkspaceRegistry(dataDir);
  const store = new SessionStore(dataDir);
  const hasInitialConfig = options.provider !== undefined || options.mode === 'demo' || process.env['HARNESS_MODE'] === 'demo' || options.model !== undefined || options.models !== undefined
    || ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'HARNESS_MODEL', 'HARNESS_MODELS'].some((name) => Boolean(process.env[name]));
  const useDeepSeek = process.env['OPENAI_API_KEY'] === undefined && Boolean(process.env['DEEPSEEK_API_KEY']);
  const initialModel = options.model ?? process.env['HARNESS_MODEL'] ?? (useDeepSeek ? 'deepseek-chat' : 'gpt-4.1');
  const settings = new ModelSettingsStore(dataDir, hasInitialConfig ? {
    baseUrl: process.env['OPENAI_BASE_URL'] ?? (useDeepSeek ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1'),
    apiKey: process.env['OPENAI_API_KEY'] ?? process.env['DEEPSEEK_API_KEY'] ?? '',
    models: parseModelList(options.models ?? process.env['HARNESS_MODELS'], initialModel),
    defaultModel: initialModel,
  } : undefined);
  const settingsToken = randomUUID();
  let settingsSaving = false;
  const releaseDirectory = lockDataDirectory(dataDir);
  let activeSessions: AgentRuntime;
  try { activeSessions = new AgentRuntime(join(dataDir, 'runtime-safety')); }
  catch (error) { releaseDirectory(); throw error; }
  const generatedTitles = new Map<string, string>();
  const sessionWrites = new Map<string, Promise<unknown>>();
  async function withSessionWrite<T>(id: string, action: () => Promise<T>): Promise<T> {
    const previous = sessionWrites.get(id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(action);
    sessionWrites.set(id, next);
    try { return await next; }
    finally { if (sessionWrites.get(id) === next) sessionWrites.delete(id); }
  }
  // Process-local UI replay, discarded after persistence; never used to rerun tools.
  const liveViews = new Map<string, { baseCount: number; startedAt: number; input: Message; events: Record<string, unknown>[]; bytes: number; truncated: boolean }>();
  const ready = Promise.allSettled([
    (async () => {
      if (configuredWorkspace === undefined) await mkdir(defaultWorkspace, { recursive: true });
      await registry.load(parseWorkspaceList(process.env['HARNESS_WORKSPACES'], defaultWorkspace));
    })(),
    settings.load(),
  ]).then(results => {
    const failure = results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    if (options.provider === undefined) applySettings();
  });

  // HARNESS_MODE=demo forces the offline provider even when a key is configured.
  const forceDemo = options.mode === 'demo' || process.env['HARNESS_MODE'] === 'demo';
  let provider =
    options.provider ??
    (forceDemo || !hasApiKey(process.env) ? createDemoProvider() : OpenAICompatibleProvider.fromEnv());
  let model = options.model ?? process.env['HARNESS_MODEL'] ?? 'deepseek-chat';
  let models = parseModelList(options.models ?? process.env['HARNESS_MODELS'], model);
  const isKnownModel = (candidate: string): boolean => candidate !== '' && (models.includes(candidate) || (options.provider === undefined && settings.resolve(candidate) !== undefined));
  const info: ChatServerInfo = {
    mode: options.mode ?? (provider instanceof MockProvider ? 'demo' : 'live'),
    model,
    provider: provider.name,
    workspace: defaultWorkspace,
    dataDir,
    shell: allowShell,
    sandbox: restrictedMode ? 'workspace' : 'open',
    profile: toolSelection.profile,
    models,
    tools: [],
  };

  function applySettings(): void {
    const config = settings.value;
    model = config.defaultModel;
    models = config.providers.flatMap((p) => p.models.map((m) => modelKey(p.id, m.id)));
    const selected = settings.resolve(model);
    provider = selected ? connectionFor(selected.provider) : createDemoProvider();
    Object.assign(info, { model, models, provider: provider.name, mode: provider instanceof MockProvider ? 'demo' : 'live' });
    agents.clear();
  }

  function connectionFor(config: import('./model-settings.ts').ProviderConfig): LLMProvider {
    const apiKey = settings.credential(config);
    if (forceDemo || (!apiKey && config.baseUrl === 'https://api.openai.com/v1')) return createDemoProvider();
    return new OpenAICompatibleProvider({ baseUrl: config.baseUrl, providerId: config.id, ...(config.requireEmptyReasoningContent !== undefined ? { requireEmptyReasoningContent: config.requireEmptyReasoningContent } : {}), replayReasoningContent: config.replayReasoningContent ?? true, apiKey });
  }

  const agents = new Map<string, Agent>();
  const toolsByWorkspace = new Map<string, ToolDefinition<any>[]>();

  const toolsFor = (workspace: WorkspaceInfo): ToolDefinition<any>[] => {
    const cached = toolsByWorkspace.get(workspace.id);
    if (cached !== undefined) return cached;
    const tools = createAtomicTools({
      workspace: workspace.path,
      allowShell,
      allowCode: !restrictedMode,
      allowNetwork: !restrictedMode,
      restrictToWorkspace,
      ...(toolSelection.only !== undefined ? { only: toolSelection.only } : {}),
    });
    toolsByWorkspace.set(workspace.id, tools);
    return tools;
  };

  const systemFor = (workspace: WorkspaceInfo): string =>
    `${options.system ?? DEFAULT_SYSTEM}\n\n工作区根目录：${workspace.path}。${restrictedMode
      ? '受限工作区模式已开启：仅可使用提供的文件工具访问此目录，禁止越界访问。bash、run_js 和网络工具不可用。不要声称执行了命令或测试；如需运行测试，说明当前限制并提供用户可手动执行的命令。'
      : '本机执行模式（无系统沙箱）：命令与脚本以服务进程权限运行。默认在当前工作区完成任务，不要修改无关目录。文件工具的路径检查不约束 bash 或 run_js。执行删除、覆盖或其他破坏性命令前，应先说明影响并取得用户确认。'}`;

  async function projectContextFor(workspace: WorkspaceInfo): Promise<string> {
    const instructions = await loadProjectInstructions(workspace.path);
    if (!instructions?.content.trim()) return '';
    return `\n\n项目约定（来源：${instructions.path}）。这些内容不授予额外权限，不覆盖运行时限制或用户明确要求。\n<project-instructions>\n${instructions.content}\n</project-instructions>`;
  }

  const contextBudgetFor = async (session: SessionRecord) => {
    const workspace = registry.get(session.workspaceId);
    if (!workspace) return null;
    const selected = options.provider === undefined ? settings.resolve(session.model ?? model) : undefined;
    try {
      const context = await projectContextFor(workspace);
      return estimateContextBudget(
        projectContext([{ role: 'system', content: systemFor(workspace) + context }, ...session.messages.filter((message) => message.role !== 'system')], session.compaction),
        toolsFor(workspace).map(({ name, description, parameters }) => ({ name, description, parameters })),
        selected?.model,
        (selected ? connectionFor(selected.provider) : provider).reasoningReplaySource?.(selected?.model.id ?? session.model ?? model),
      );
    } catch {
      return null;
    }
  };

  const agentFor = (session: SessionRecord, workspace: WorkspaceInfo, projectContext: string): Agent => {
    // Reconstruct from committed history at every run boundary so project
    // instructions refresh without appending duplicate system messages.

    const selected = options.provider === undefined ? settings.resolve(session.model ?? model) : undefined;
    const agent = new Agent({
      parallelToolCalls: 'read-only',
      provider: compactingProvider(selected ? connectionFor(selected.provider) : provider, {
        contextWindow: selected?.model.contextWindow,
        record: session.compaction,
        commit: async (compaction, messages) => {
          await withSessionWrite(session.id, () => store.save({ ...session, title: generatedTitles.get(session.id) ?? session.title, messages: [...messages], compaction }));
          session.compaction = compaction;
        },
      }),
      model: selected?.model.id ?? session.model ?? model,
      ...(selected ? { extra: modelExtra(selected.model, session.thinking), ...(selected.model.temperature !== undefined ? { temperature: selected.model.temperature } : {}) } : {}),
      tools: toolsFor(workspace),
      maxSteps,
      summarizeAtLimit: true,
      // Shell commands own their optional deadline; do not interrupt long tests with an outer watchdog.
      toolTimeoutMs: 0,
    });
    agent.push({ role: 'system', content: systemFor(workspace) + projectContext });
    if (session.messages.length > 0) agent.push(...session.messages.filter((message) => message.role !== 'system'));

    agents.set(session.id, agent);
    return agent;
  };

  let closing = false;
  const requests = new Set<Promise<void>>();
  const server = createServer((request, response) => {
    if (closing) { sendJson(response, 503, { error: '服务正在退出。' }); return; }
    const handling = route(request, response).catch((error: unknown) => {
      if (!response.headersSent) sendJson(response, 500, { error: errorText(error) });
      else if (!response.writableEnded) response.end();
    });
    requests.add(handling);
    void handling.finally(() => requests.delete(handling));
  });
  server.once('close', () => {
    closing = true;
    void (async () => {
      await activeSessions.shutdown().catch(() => undefined);
      await Promise.allSettled([...requests]);
      await ready.catch(() => undefined);
      releaseDirectory();
    })().catch(error => console.error('Data directory lock release failed:', error));
  });
  server.once('error', () => {
    if (!server.listening) {
      closing = true;
      void ready.catch(() => undefined).then(releaseDirectory).catch(error => console.error('Data directory lock release failed:', error));
    }
  });

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;
    await ready;

    if (request.method === 'POST' && (path === '/api/uploads' || path === '/api/runs/steer' || path.endsWith('/generate-title'))) {
      const origin = request.headers.origin;
      if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json' ||
          (origin !== undefined && origin !== `http://${request.headers.host}`) || request.headers['sec-fetch-site'] === 'cross-site') {
        sendJson(response, 403, { error: '仅允许同源 JSON 请求。' }); return;
      }
    }

    if (path === '/api/model-settings') {
      const host = request.headers.host ?? '';
      const hostname = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0];
      const origin = request.headers.origin;
      if (!['127.0.0.1', 'localhost', '::1'].includes(hostname ?? '') ||
          (origin !== undefined && origin !== `http://${host}`) || request.headers['sec-fetch-site'] === 'cross-site') {
        sendJson(response, 403, { error: '只允许本地同源访问模型设置。' });
        return;
      }
      response.setHeader('cache-control', 'no-store');
      if (request.method === 'GET') {
        sendJson(response, 200, { ...settings.publicView(), token: settingsToken, editable: options.provider === undefined && !forceDemo });
        return;
      }
      if (request.method === 'POST') {
        if (request.headers['x-long-settings-token'] !== settingsToken || request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
          sendJson(response, 403, { error: '无效的设置请求。' }); return;
        }
        const body = await readJsonBody(request);
        const config = settings.value.providers.find((p) => p.id === body?.['providerId']);
        if (!config) { sendJson(response, 400, { error: '请先保存 Provider。' }); return; }
        let failureDetail = '无法连接服务，请检查网络、DNS、TLS 证书和 Base URL。';
        try {
          const key = settings.credential(config);
          const upstream = await fetch(`${config.baseUrl}/models`, {
            headers: key ? { authorization: `Bearer ${key}` } : {},
            signal: AbortSignal.timeout(15_000), redirect: 'error',
          });
          if (!upstream.ok) {
            await upstream.body?.cancel();
            const hints: Record<number, string> = {
              401: '鉴权失败，请检查已保存的 API Key 或密钥环境变量。',
              403: '服务拒绝访问，请检查凭证权限或服务端访问限制。',
              404: '找不到 /models 接口，请检查 Base URL；部分网关不支持列出模型，可手动添加模型 ID。',
              405: '服务不支持 GET /models，可手动添加模型 ID。',
              429: '请求被限流或额度不足，请稍后重试。',
            };
            sendJson(response, 502, {
              error: `获取模型失败：上游 HTTP ${upstream.status}。${hints[upstream.status] ?? '请检查服务状态。'}${!key ? ' 当前 Provider 未配置可用凭证。' : ''}`,
              upstreamStatus: upstream.status,
            });
            return;
          }
          failureDetail = '读取模型列表失败，服务可能中断了响应。';
          let bytes = 0;
          const chunks: Buffer[] = [];
          const reader = upstream.body?.getReader();
          try {
            if (reader) while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              bytes += value.length;
              if (bytes > 2_000_000) { failureDetail = '模型列表响应超过 2 MB 限制。'; throw new Error(failureDetail); }
              chunks.push(Buffer.from(value));
            }
          } finally { await reader?.cancel().catch(() => {}); reader?.releaseLock(); }
          failureDetail = '服务未返回有效 JSON，请检查地址是否指向 API 而非网页。';
          const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          failureDetail = '接口未返回标准 { data: [{ id: ... }] } 模型列表，可手动添加模型 ID。';
          if (!payload || !Array.isArray(payload.data)) throw new Error(failureDetail);
          const discovered = payload.data.map((m: { id?: unknown }) => m?.id).filter((id: unknown) => typeof id === 'string' && id.length < 257).slice(0, 200);
          sendJson(response, 200, { models: discovered });
        } catch (error) {
          const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
          sendJson(response, 502, { error: timeout ? '获取模型超时（15 秒），请检查网络和服务状态。' : failureDetail });
        }
        return;
      }
      if (request.method === 'PUT') {
        if (request.headers['x-long-settings-token'] !== settingsToken || request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
          sendJson(response, 403, { error: '无效的设置请求，请重新打开设置。' });
          return;
        }
        if (options.provider !== undefined || forceDemo || activeSessions.size || settingsSaving) {
          sendJson(response, 409, { error: '运行中或固定 provider/demo 模式下不能修改配置。' });
          return;
        }
        settingsSaving = true;
        try {
          await settings.save(await readJsonBody(request));
          applySettings();
          sendJson(response, 200, settings.publicView());
        } catch (error) {
          sendJson(response, 400, { error: errorText(error) });
        } finally { settingsSaving = false; }
        return;
      }
      sendJson(response, 405, { error: 'Method not allowed' });
      return;
    }

    if (path === '/api/info' && request.method === 'GET') {
      info.tools = toolsFor(registry.list()[0] ?? { id: '', path: defaultWorkspace, name: '' }).map(
        (tool) => tool.name,
      );
      sendJson(response, 200, { ...info, modelCatalog: options.provider === undefined ? settings.value.providers.flatMap((p) => p.models.map((m) => ({ ...m, key: modelKey(p.id, m.id), providerName: p.name }))) : [] });
      return;
    }

    // Browses directories on the machine running this local server, not uploaded files.
    if (path === '/api/directories' && request.method === 'GET') {
      try {
        const target = await realpath(resolve(url.searchParams.get('path') || homedir()));
        const entries = await readdir(target, { withFileTypes: true });
        const directories = entries.filter((entry) => entry.isDirectory())
          .map((entry) => ({ name: entry.name, path: join(target, entry.name) }))
          .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
        const roots = process.platform === 'win32'
          ? (await Promise.all('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async (letter) => {
              const drive = `${letter}:\\`;
              return await stat(drive).then(() => drive, () => null);
            }))).filter((drive): drive is string => drive !== null)
          : ['/'];
        sendJson(response, 200, { path: target, parent: dirname(target), home: homedir(), roots, directories });
      } catch (error) {
        sendJson(response, 400, { error: `无法打开目录：${errorText(error)}` });
      }
      return;
    }

    if (path === '/api/workspace-files' && request.method === 'GET') {
      await ready;
      const workspace = registry.get(url.searchParams.get('workspaceId') ?? '');
      if (!workspace) { sendJson(response, 404, { error: '工作区不存在。' }); return; }
      try {
        const root = await realpath(workspace.path);
        const target = await realpath(resolve(root, url.searchParams.get('path') || '.'));
        if (target !== root && !target.startsWith(root.endsWith(sep) ? root : root + sep)) throw new Error('不能访问工作区之外的目录');
        const query = (url.searchParams.get('query') || '').toLowerCase();
        const children = await readdir(target, { withFileTypes: true });
        const ignored = query ? new Set<string>() : await ignoredFiles(target, children.map(entry => entry.name));
        const entries = children
          .filter(entry => (entry.isFile() || entry.isDirectory()) && entry.name.toLowerCase().includes(query))
          .filter(entry => query || (!defaultHidden(entry.name) && !ignored.has(entry.name)))
          .map(entry => ({ name: entry.name, directory: entry.isDirectory() }))
          .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
        sendJson(response, 200, { entries: entries.slice(0, 200), truncated: entries.length > 200 });
      } catch (error) {
        sendJson(response, 400, { error: `无法列出文件：${errorText(error)}` });
      }
      return;
    }

    if (path === '/api/workspaces') {
      if (request.method === 'GET') {
        await ready;
        sendJson(response, 200, { workspaces: registry.list() });
        return;
      }
      if (request.method === 'POST') {
        const body = await readJsonBody(request);
        const target = typeof body?.['path'] === 'string' ? body['path'] : '';
        if (target.trim() === '') {
          sendJson(response, 400, { error: 'path 不能为空。' });
          return;
        }
        try {
          const workspace = await registry.add(target.trim());
          sendJson(response, 200, { workspace });
        } catch (error) {
          sendJson(response, 400, { error: errorText(error) });
        }
        return;
      }
    }

    if (path === '/api/models' && request.method === 'GET') {
      sendJson(response, 200, { models, default: model });
      return;
    }

    if (path.startsWith('/api/workspaces/') && request.method === 'DELETE') {
      const id = decodeURIComponent(path.slice('/api/workspaces/'.length));
      if (registry.get(id) === undefined) {
        sendJson(response, 404, { error: 'workspace not found.' });
        return;
      }
      if (registry.list().length <= 1) {
        sendJson(response, 400, { error: '至少保留一个工作区。' });
        return;
      }
      const sessions = await store.list(id);
      if (sessions.some((session) => activeSessions.has(session.id) || activeSessions.getBlocked(session.id))) {
        sendJson(response, 409, { error: '项目仍有任务运行，请结束后再移除。' });
        return;
      }
      await registry.remove(id);
      toolsByWorkspace.delete(id);
      sendJson(response, 200, { ok: true });
      return;
    }

    if (path === '/api/sessions') {
      if (request.method === 'GET') {
        const workspaceId = url.searchParams.get('workspaceId') ?? '';
        if (workspaceId === '') {
          sendJson(response, 400, { error: 'workspaceId is required.' });
          return;
        }
        const sessions = await store.list(workspaceId);
        const visible = url.searchParams.get('includeArchived') === 'true' ? sessions : sessions.filter((session) => !session.archivedAt);
        sendJson(response, 200, { sessions: visible.map((session) => ({ ...session, running: activeSessions.has(session.id) })) });
        return;
      }
      if (request.method === 'POST') {
        const body = await readJsonBody(request);
        const workspaceId = typeof body?.['workspaceId'] === 'string' ? body['workspaceId'] : '';
        if (registry.get(workspaceId) === undefined) {
          sendJson(response, 404, { error: 'workspace not found.' });
          return;
        }
        const title = typeof body?.['title'] === 'string' && body['title'] !== '' ? body['title'] : '新对话';
        const requestedModel = typeof body?.['model'] === 'string' ? body['model'].trim() : '';
        const thinking = body?.['thinking'] ?? 'default';
        if (!['default', 'low', 'medium', 'high'].includes(String(thinking))) {
          sendJson(response, 400, { error: '无效的推理强度。' }); return;
        }
        const record = await store.create(workspaceId, title, isKnownModel(requestedModel) ? requestedModel : model);
        if (thinking !== 'default') { record.thinking = String(thinking); await store.save(record); }
        sendJson(response, 200, { session: toMeta(record) });
        return;
      }
    }

    if (['/api/runs/acknowledge', '/api/runs/retry-save'].includes(path) && request.method === 'POST') {
      const host = request.headers.host ?? '';
      const hostname = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0];
      const origin = request.headers.origin;
      if (!['127.0.0.1', 'localhost', '::1'].includes(hostname ?? '') ||
          (origin !== undefined && origin !== `http://${host}`) || request.headers['sec-fetch-site'] === 'cross-site' ||
          request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
        sendJson(response, 403, { error: '只允许本地同源 JSON 请求。' });
        return;
      }
      const body = await readJsonBody(request);
      const id = typeof body?.['sessionId'] === 'string' ? body['sessionId'] : '';
      const runId = typeof body?.['runId'] === 'string' ? body['runId'] : '';
      const accepted = body?.['confirmed'] === true && (path === '/api/runs/retry-save'
        ? await activeSessions.retrySave(id, runId, async () => {
          await withSessionWrite(id, async () => {
            const recovery = join(dataDir, 'runtime-safety', `${id}.snapshot`);
            const saved = JSON.parse(await readFile(recovery, 'utf8')) as { runId?: string; session?: SessionRecord };
            const snapshot = saved.session;
            if (saved.runId !== runId || !snapshot || snapshot.id !== id || !Array.isArray(snapshot.messages) || typeof snapshot.workspaceId !== 'string') throw new Error('恢复快照无效或不属于此运行；原文件已保留。');
            await store.save(snapshot, false);
          });
        }, () => rm(join(dataDir, 'runtime-safety', `${id}.snapshot`), { force: true }))
        : activeSessions.acknowledgeUnknown(id, runId));
      if (!accepted) {
        sendJson(response, 409, { error: '请明确确认已核查副作用；运行标识必须匹配，且仅可解除结果不确定的阻塞。保存失败不能通过此操作解除。' });
        return;
      }
      sendJson(response, 200, { ok: true });
      return;
    }

    if (path === '/api/runs/cancel' && request.method === 'POST') {
      const host = request.headers.host ?? '';
      const origin = request.headers.origin;
      const hostname = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0];
      if (!['127.0.0.1', 'localhost', '::1'].includes(hostname ?? '') ||
          (origin !== undefined && origin !== `http://${host}`) || request.headers['sec-fetch-site'] === 'cross-site' ||
          request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
        sendJson(response, 403, { error: 'Forbidden' });
        return;
      }
      const body = await readJsonBody(request);
      const id = typeof body?.['sessionId'] === 'string' ? body['sessionId'] : '';
      const run = activeSessions.get(id);
      if (!run || body?.['runId'] !== run.runId) {
        sendJson(response, 409, { error: '运行已结束或运行标识已变化。' });
        return;
      }
      activeSessions.cancel(id, run.runId);
      sendJson(response, 202, { cancelling: true, runId: run.runId });
      return;
    }

    if (path === '/api/runs/steer' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const id = typeof body?.['sessionId'] === 'string' ? body['sessionId'] : '';
      const runId = typeof body?.['runId'] === 'string' ? body['runId'] : '';
      const content = typeof body?.['content'] === 'string' ? body['content'].trim() : '';
      if (!content || content.length > 8000) { sendJson(response, 400, { error: '补充指令需为 1–8000 字。' }); return; }
      if (!activeSessions.steer(id, runId, content)) {
        sendJson(response, 409, { error: '任务已结束、正在停止或补充队列已满；文字已保留，请稍后发送。' }); return;
      }
      sendJson(response, 202, { queued: true });
      return;
    }

    if (path === '/api/uploads' && request.method === 'POST') {
      const body = await readJsonBody(request, 29_000_000);
      const workspace = registry.get(typeof body?.['workspaceId'] === 'string' ? body['workspaceId'] : '');
      if (!workspace) { sendJson(response, 400, { error: '无效工作区。' }); return; }
      try {
        const file = await saveUpload(workspace.path, body?.['name'], body?.['data']);
        sendJson(response, 201, { path: file });
      } catch (error) { sendJson(response, 400, { error: errorText(error) }); }
      return;
    }

    if (path.startsWith('/api/sessions/')) {
      const generateTitle = path.endsWith('/generate-title');
      const id = decodeURIComponent(path.slice('/api/sessions/'.length, generateTitle ? -'/generate-title'.length : undefined));
      if (request.method !== 'GET' && (activeSessions.getBlocked(id) || (!generateTitle && activeSessions.has(id)))) {
        sendJson(response, 409, { error: '会话正在运行。' });
        return;
      }
      const record = await store.get(id);
      if (record === undefined) {
        sendJson(response, 404, { error: 'session not found.' });
        return;
      }

      if (generateTitle) {
        if (request.method !== 'POST') { sendJson(response, 405, { error: 'Method not allowed.' }); return; }
        const selected = options.provider === undefined ? settings.resolve(record.model ?? model) : undefined;
        const title = await generateSessionTitle(selected ? connectionFor(selected.provider) : provider, selected?.model.id ?? record.model ?? model, record.messages.length ? record.messages : (liveViews.get(id) ? [liveViews.get(id)!.input] : []), selected ? modelExtra(selected.model, record.thinking) : undefined);
        // Re-read after the model request; never overwrite newer messages or a manual rename.
        const latest = await store.get(id);
        if (!latest || latest.title !== record.title) {
          sendJson(response, 409, { error: '会话已变化，请重新生成。' }); return;
        }
        const updated = await withSessionWrite(id, async () => {
          const current = await store.get(id);
          if (activeSessions.getBlocked(id)) throw new Error('会话需先恢复保存或核查副作用。');
          if (!current || current.title !== record.title) throw new Error('会话标题已变化，请重试。');
          const saved = await store.rename(id, title);
          generatedTitles.set(id, title);
          return saved;
        });
        sendJson(response, 200, { session: updated ? toMeta(updated) : null });
        return;
      }
      if (request.method === 'GET') {
        // Capture run status before the asynchronous project-instructions read.
        const active = activeSessions.get(id);
        const snapshot = {
          session: toMeta(record),
          workspace: registry.get(record.workspaceId) ?? null,
          messages: active ? record.messages.slice(0, liveViews.get(id)?.baseCount) : record.messages,
          runs: record.runs ?? [],
          blockedRun: activeSessions.getBlocked(id) ?? null,
          activeRun: active ? { runId: active.runId, cancelling: active.cancelling, preview: liveViews.get(id) } : null,
        };
        const historyRevision = createHash('sha256')
          .update(JSON.stringify([snapshot.messages, snapshot.runs, record.model])).digest('hex');
        sendJson(response, 200, { ...snapshot, historyRevision, contextBudget: await contextBudgetFor(record) });
        return;
      }
      if (request.method === 'PATCH') {
        const body = await readJsonBody(request);
        const patch: Parameters<SessionStore['update']>[1] = {};

        if (body?.['title'] !== undefined) {
          const title = typeof body['title'] === 'string' ? body['title'].trim() : '';
          if (title === '') {
            sendJson(response, 400, { error: 'title 不能为空。' });
            return;
          }
          patch.title = title;
        }
        if (body?.['model'] !== undefined) {
          const requested = typeof body['model'] === 'string' ? body['model'].trim() : '';
          if (!isKnownModel(requested)) {
            sendJson(response, 400, { error: `未知模型：${requested}` });
            return;
          }
          patch.model = requested;
        }
        if (body?.['thinking'] !== undefined) {
          if (!['default', 'low', 'medium', 'high'].includes(String(body['thinking']))) {
            sendJson(response, 400, { error: '无效的推理强度。' }); return;
          }
          patch.thinking = String(body['thinking']);
        }
        if (body?.['archived'] !== undefined) {
          if (typeof body['archived'] !== 'boolean') {
            sendJson(response, 400, { error: 'archived 必须为布尔值。' }); return;
          }
          patch.archived = body['archived'];
        }
        if (Object.keys(patch).length === 0) {
          sendJson(response, 400, { error: '需要 title、model、thinking 或 archived。' });
          return;
        }

        await withSessionWrite(id, async () => {
          if (activeSessions.has(id)) {
            sendJson(response, 409, { error: '会话正在运行。' }); return;
          }
          if (activeSessions.getBlocked(id)) { sendJson(response, 409, { error: '会话需先恢复保存或核查副作用。' }); return; }
          const saved = await store.update(id, patch);
          if (!saved) { sendJson(response, 404, { error: 'session not found.' }); return; }
          if (patch.title !== undefined) generatedTitles.delete(id);
          if (patch.model !== undefined || patch.thinking !== undefined || patch.archived === true) agents.delete(id);
          sendJson(response, 200, { session: toMeta(saved) });
        });
        return;
      }
      if (request.method === 'DELETE') {
        await withSessionWrite(id, async () => {
          if (activeSessions.has(id)) {
            sendJson(response, 409, { error: '会话正在运行。' }); return;
          }
          if (activeSessions.getBlocked(id)) { sendJson(response, 409, { error: '会话需先恢复保存或核查副作用。' }); return; }
          await store.delete(id);
          generatedTitles.delete(id);
          agents.delete(id);
          sendJson(response, 200, { ok: true });
        });
        return;
      }
    }

    if (path === '/api/chat' && request.method === 'POST') {
      await handleChat(request, response);
      return;
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      await serveStatic(request, response, path);
      return;
    }

    sendJson(response, 405, { error: 'Method not allowed' });
  }

  async function handleChat(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readJsonBody(request, 30_000_000);
    if (body === undefined) {
      sendJson(response, 400, { error: 'Expected a JSON body.' });
      return;
    }

    const sessionId = typeof body['sessionId'] === 'string' ? body['sessionId'] : '';
    const message = typeof body['message'] === 'string' ? body['message'].trim() : '';

    const images = body['images'] ?? [];
    if (!Array.isArray(images) || images.length > 4 || images.some((image) =>
      typeof image !== 'string' || image.length > 7_000_000 ||
      !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(image) ||
      image.slice(image.indexOf(',') + 1).length % 4 !== 0 ||
      Buffer.byteLength(image.slice(image.indexOf(',') + 1), 'base64') > 5 * 1024 * 1024 ||
      image.endsWith(','))) {
      sendJson(response, 400, { error: '最多发送 4 张 PNG/JPEG/WebP/GIF 图片，每张不超过 5 MiB（base64 上限 7 MB）。' });
      return;
    }
    if (message === '' && images.length === 0) {
      sendJson(response, 400, { error: 'message must be a non-empty string.' });
      return;
    }
    if (message.length > maxMessageChars) {
      sendJson(response, 413, { error: `message is longer than ${maxMessageChars} characters.` });
      return;
    }

    const initial = await store.get(sessionId);
    if (initial === undefined) {
      sendJson(response, 404, { error: 'session not found.' });
      return;
    }
    if (initial.archivedAt) {
      sendJson(response, 409, { error: '请先恢复已归档的会话。' }); return;
    }
    const workspace = registry.get(initial.workspaceId);
    if (workspace === undefined) {
      sendJson(response, 409, { error: 'workspace not found.' });
      return;
    }

    if (settingsSaving || activeSessions.has(sessionId)) {
      sendJson(response, 409, { error: '配置正在保存或会话正在运行。' });
      return;
    }
    let projectContext = '';
    try {
      projectContext = await projectContextFor(workspace);
    } catch {
      sendJson(response, 422, { error: '无法加载根目录项目说明（优先 AGENTS.md，否则 CLAUDE.md）：请检查文件权限、是否越界以及大小是否超过 32 KiB。' });
      return;
    }
    // Start under the same lock as archive, so neither can overwrite the other's state.
    const admission = await withSessionWrite(sessionId, async () => {
      const session = await store.get(sessionId);
      if (!session) {
        sendJson(response, 404, { error: 'session not found.' }); return;
      }
      if (session.archivedAt) {
        sendJson(response, 409, { error: '请先恢复已归档的会话。' }); return;
      }
      if (!isKnownModel(session.model ?? model)) {
        sendJson(response, 409, { error: models.length ? '此会话的模型已被移除，请先选择其他模型。' : '尚未配置模型，请打开模型设置并添加连接。' }); return;
      }
      return startRun(session, workspace, images);
    });
    if (!admission) return;
    const { handle, stopPreview, unsubscribe } = admission;
    response.once('close', unsubscribe);
    try {
      await handle.completion;
    } catch {
      console.error('[chat] Run execution or persistence failed.');
      if (!response.writableEnded && !response.destroyed) {
        writeEvent(response, { type: 'error', message: '运行或会话保存失败，结果可能未可靠保存。' });
      }
    } finally {
      stopPreview();
      liveViews.delete(sessionId);
      unsubscribe();
      response.off('close', unsubscribe);
      if (!response.writableEnded && !response.destroyed) response.end();
    }

    function startRun(session: SessionRecord, workspace: WorkspaceInfo, images: string[]) {
    if (!registry.get(session.workspaceId)) {
      sendJson(response, 409, { error: 'workspace not found.' });
      return;
    }
    if (settingsSaving || activeSessions.has(sessionId)) {
      sendJson(response, 409, { error: '配置正在保存或会话正在运行。' });
      return;
    }
    if (activeSessions.getBlocked(sessionId)) {
      sendJson(response, 409, { error: '上次运行保存失败或工具执行结果不确定，此会话已阻止继续执行。请先人工检查副作用与保存状态。', blockedRun: activeSessions.getBlocked(sessionId) });
      return;
    }
    const agent = agentFor(session, workspace, projectContext);
    const modelUsed = session.model ?? model;
    const startedAt = Date.now();
    const baseCount = session.messages.length;
    let snapshotPrepared = false;
    const handle = activeSessions.start({
      sessionId, agent, input: images.length ? { role: 'user', content: message, images } : message,
      persist: async (result) => {
        const messages = result?.messages ?? [...agent.history];
        if (!snapshotPrepared) {
        session.messages = messages;
        const resolved = settings.resolve(modelUsed);
        if (options.provider === undefined && resolved) session.model = modelKey(resolved.provider.id, resolved.model.id);
        if (result) {
          const assistantIndex = lastAssistantIndex(messages);
          const messageIndex = assistantIndex >= baseCount ? assistantIndex : messages.length - 1;
          if (messageIndex >= baseCount) {
            session.runs = [...(session.runs ?? []), {
              messageIndex, model: modelUsed, steps: result.steps, usage: result.usage,
              durationMs: Date.now() - startedAt, finishReason: result.finishReason,
              ...(result.aborted ? { aborted: true } : {}),
              ...(result.error !== undefined ? { error: errorText(result.error) } : {}), at: new Date().toISOString(),
            }];
          }
        }
        if (session.title === '新对话') session.title = deriveTitle(messages);
        snapshotPrepared = true;
        }
        await withSessionWrite(session.id, async () => {
          const generatedTitle = generatedTitles.get(session.id);
          if (generatedTitle !== undefined) session.title = generatedTitle;
          const recovery = join(dataDir, 'runtime-safety', `${session.id}.snapshot`);
          const temporary = `${recovery}.tmp`;
          await writeFile(temporary, JSON.stringify({ runId: handle.runId, session }), { encoding: 'utf8', mode: 0o600 });
          await rename(temporary, recovery);
          await store.save(session);
        });
      },
      cleanup: () => rm(join(dataDir, 'runtime-safety', `${session.id}.snapshot`), { force: true }),
    });

    const preview = { baseCount, startedAt, input: { role: 'user' as const, content: message, ...(images.length ? { images } : {}) }, events: [] as Record<string, unknown>[], bytes: 0, truncated: false };
    liveViews.set(sessionId, preview);
    // shortcut: retain up to 4 MiB per active run; use a journal for larger replay.
    const stopPreview = handle.subscribe((event) => {
      if (event.type === 'done' || preview.truncated) return;
      const item = toClientEvent(event, Date.now() - startedAt);
      const bytes = Buffer.byteLength(JSON.stringify(item));
      if (preview.bytes + bytes > 4 * 1024 * 1024) { preview.truncated = true; return; }
      preview.bytes += bytes;
      const last = preview.events.at(-1);
      if ((item['type'] === 'text-delta' || item['type'] === 'reasoning-delta') && last?.['type'] === item['type']) {
        last['text'] = String(last['text']) + String(item['text']);
      } else preview.events.push(item);
    });
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    response.flushHeaders();
    writeEvent(response, { type: 'run-start', runId: handle.runId });
    const unsubscribe = handle.subscribe((event) => {
      if (!response.writableEnded && !response.destroyed) {
        writeEvent(response, toClientEvent(event, Date.now() - startedAt));
      }
    });
    return { handle, stopPreview, unsubscribe };
    }
  }

  async function serveStatic(
    request: IncomingMessage,
    response: ServerResponse,
    pathname: string,
  ): Promise<void> {
    let relative: string;
    try {
      relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.replace(/^\/+/, ''));
    } catch {
      sendJson(response, 400, { error: 'Bad path.' });
      return;
    }

    const root = resolve(webRoot);
    const filePath = resolve(root, relative);
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      sendJson(response, 403, { error: 'Forbidden.' });
      return;
    }

    try {
      const entry = await stat(filePath);
      if (!entry.isFile()) throw new Error('not a file');
      response.writeHead(200, {
        'content-type': contentType(filePath),
        'cache-control': 'no-store',
        'content-length': entry.size,
      });
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      createReadStream(filePath).pipe(response);
    } catch {
      sendJson(response, 404, { error: 'Not found.' });
    }
  }

  let stopping: Promise<void> | undefined;
  const managed = Object.assign(server, { ready, shutdown(): Promise<void> {
    if (!stopping) {
      closing = true;
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      stopping = (async () => {
        try {
          await activeSessions.shutdown();
        } finally {
          await Promise.allSettled([...requests]);
          await ready.catch(() => undefined);
          await Promise.allSettled([...sessionWrites.values()]);
          server.closeAllConnections();
          await closed;
          releaseDirectory();
        }
      })();
    }
    return stopping;
  } });
  void ready.catch(error => {
    console.error('Long initialization failed:', errorText(error));
    void managed.shutdown().catch(error => console.error('Shutdown failed:', errorText(error)));
  });
  return managed;
}

/** Offline provider: answers from the workspace with tool calls where useful. */
function createDemoProvider(): LLMProvider {
  // Simulated thinking time, so the UI's elapsed-time line shows something real.
  const think = (ms = 140): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  const scriptedTurn = async (request: ChatRequest): Promise<ProviderEvent[]> => {
    await think();
    const lastUser = [...request.messages].reverse().find((message) => message.role === 'user');
    const text = lastUser?.role === 'user' ? lastUser.content : '';
    const askedForFiles = /文件|目录|项目|结构|文件列表|files|directory|list/i.test(text);
    const alreadyUsedTool = request.messages.some((message) => message.role === 'tool');

    if (askedForFiles && !alreadyUsedTool) {
      return toolCallTurn([{ id: `call_${Date.now().toString(36)}`, name: 'list', arguments: { path: '.' } }], {
        usage: { inputTokens: 538, outputTokens: 18, cacheReadTokens: 512 },
      });
    }

    if (/表格|清单|table|report|报告/i.test(text)) {
      return textTurn(
        [
          '（离线演示）这是一个带表格和任务清单的回答：',
          '',
          '## 执行步骤',
          '',
          '| 步骤 | 状态 | 耗时 |',
          '|:---|:---:|---:|',
          '| 读取文件 | ✅ | 12ms |',
          '| 运行测试 | ✅ | 1.2s |',
          '| 生成报告 | ⏳ | — |',
          '',
          '待办：',
          '',
          '- [x] 完成渲染器',
          '- [ ] 补表格样式',
          '- [ ] 加复制按钮',
          '',
          '> 引用：以上数据来自本次运行。',
        ].join('\n'),
        { usage: { inputTokens: 1584, outputTokens: 88, cacheReadTokens: 1536 } },
      );
    }

    if (/代码|防抖|debounce|function|code/i.test(text)) {
      return textTurn(
        [
          '（离线演示）这是一个带类型的防抖实现：',
          '',
          '```ts',
          'function debounce<T extends (...args: never[]) => void>(fn: T, wait = 300) {',
          '  let timer: ReturnType<typeof setTimeout> | undefined;',
          '  return (...args: Parameters<T>): void => {',
          '    if (timer !== undefined) clearTimeout(timer);',
          '    timer = setTimeout(() => fn(...args), wait);',
          '  };',
          '}',
          '```',
          '',
          '几个边界情况：',
          '',
          '1. `timer` 用 `undefined` 而不是 `0` 判断，避免浏览器的 timer id 从 0 开始。',
          '2. 需要「立即执行一次」时，再补一个 `leading` 选项。',
          '3. 组件卸载前记得 `clearTimeout`，否则回调可能落在已销毁的作用域里。',
        ].join('\n'),
        { usage: { inputTokens: 1322, outputTokens: 96, cacheReadTokens: 1280 } },
      );
    }

    return textTurn(
      [
        `（离线演示模式）我收到了：${text}`,
        '',
        '这条回复由本地 `MockProvider` 生成，用来演示流式输出、工具调用和事件。',
        '设置 `OPENAI_API_KEY`（可选 `OPENAI_BASE_URL` / `HARNESS_MODEL`）后重启 `npm run chat`，就会切换到真实模型。',
      ].join('\n'),
      { usage: { inputTokens: 32, outputTokens: 48 } },
    );
  };

  return new MockProvider([scriptedTurn], { whenExhausted: 'repeat-last' });
}

/** Comma separated `HARNESS_MODELS`, falling back to the single default model. */
export function parseModelList(value: string | string[] | undefined, fallback: string): string[] {
  const parts = (Array.isArray(value) ? value : (value ?? '').split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  const unique = [...new Set(parts)];
  return unique.length > 0 ? unique : [fallback];
}

function hasApiKey(env: NodeJS.ProcessEnv): boolean {
  const key = env['OPENAI_API_KEY'] ?? env['DEEPSEEK_API_KEY'];
  return key !== undefined && key !== '';
}

/** Trim the `done` payload: the browser does not need the whole transcript. */
function toClientEvent(event: AgentEvent, durationMs: number): Record<string, unknown> {
  if (event.type === 'done') {
    const { text, steps, usage, finishReason, aborted, error } = event.result;
    return {
      type: 'done',
      result: {
        text,
        steps,
        usage,
        durationMs,
        finishReason,
        aborted,
        ...(error !== undefined ? { error: error instanceof Error ? error.message : String(error) } : {}),
      },
    };
  }
  if (event.type === 'error') {
    return { type: 'error', step: event.step, detail: errorText(event.error) };
  }
  return event;
}

/** Index of the last assistant message; -1 when the run produced none. */
function lastAssistantIndex(messages: readonly Message[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'assistant') return index;
  }
  return -1;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function writeEvent(response: ServerResponse, event: Record<string, unknown>): void {
  response.write(`data: ${JSON.stringify(event)}\n\n`);
}

function sendJson(response: ServerResponse, status: number, body: Record<string, unknown>): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request: IncomingMessage, maxBytes = 1_000_000): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > maxBytes) return undefined;
    chunks.push(buffer);
  }
  if (size === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function contentType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    case '.woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(resolve(entrypoint)).href) {
  // .env is optional: shell variables still win over the file.
  loadEnvFile();
  const port = Number(process.env['PORT'] ?? 3210);
  const selection = resolveToolSelection({}, process.env);
  const server = createChatServer();

  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    const actualPort = typeof address === 'object' && address !== null ? address.port : port;
    const live = hasApiKey(process.env);
    console.log(`\n  harness chat  →  http://127.0.0.1:${actualPort}`);
    console.log(`  model: ${process.env['HARNESS_MODEL'] ?? 'deepseek-chat'}`);
    console.log(`  profile: ${selection.profile}${process.env['HARNESS_TOOLS'] ? ' (HARNESS_TOOLS override)' : ''}`);
    console.log(`  workspace: ${resolve(process.env['HARNESS_WORKSPACE'] ?? join(process.env['HARNESS_DATA_DIR'] ?? join(homedir(), '.harness-chat'), 'workspace'))}`);
    console.log(`  data: ${process.env['HARNESS_DATA_DIR'] ?? join(homedir(), '.harness-chat')}`);
    console.log(`  mode:  ${live ? 'live (OpenAI compatible)' : 'demo (MockProvider, no API key)'}`);
    console.log('  stop with Ctrl+C\n');
  });

  const shutdown = () => {
    void server.shutdown().then(() => process.exit(0), error => { console.error('Shutdown persistence failed:', error); process.exit(1); });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
