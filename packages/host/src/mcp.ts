import { localizedError } from './server-locale.ts';
import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpError, ErrorCode, CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDefinition } from '@long/agent-core';
import type { JsonObject } from '@long/ai';

interface ServerConfig {
  command?: string; args?: string[]; url?: string;
  env?: Record<string, string>; headers?: Record<string, string>;
  disabled?: boolean; timeoutMs?: number;
}
function strings(value: unknown): value is Record<string, string> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(item => typeof item === 'string');
}
function expand(values: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
    const result = process.env[name];
    if (result === undefined) throw localizedError('server.mcpEnvironment', { name });
    return result;
  })]));
}

// The SDK request signal does not cover transport startup or the initialized notification.
async function duringMcpSetup<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  let onAbort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([work, cancelled]); }
  finally { signal.removeEventListener('abort', onAbort); }
}

async function connectServers(entries: readonly (readonly [string, ServerConfig])[], expandValues = true, signal?: AbortSignal) {
  const disconnects: (() => Promise<void>)[] = [];
  const tools: ToolDefinition<any>[] = [];
  let connected = true;
  const close = async () => {
    connected = false;
    await Promise.allSettled(disconnects.map(disconnect => disconnect()));
  };
  try {
    for (const [name, item] of entries) {
      signal?.throwIfAborted();
      if (!/^[a-zA-Z0-9_-]{1,24}$/.test(name) || !item || typeof item !== 'object' || Array.isArray(item)) throw localizedError('server.mcpServer', { name });
      if (item.disabled !== undefined && typeof item.disabled !== 'boolean') throw localizedError('server.mcpDisabled', { name });
      if (item.disabled) continue;
      if ((typeof item.command === 'string') === (typeof item.url === 'string')
        || (item.command !== undefined && (typeof item.command !== 'string' || !item.command.trim()))
        || (item.url !== undefined && typeof item.url !== 'string')
        || (item.args !== undefined && (!Array.isArray(item.args) || !item.args.every(arg => typeof arg === 'string')))
        || (item.env !== undefined && !strings(item.env)) || (item.headers !== undefined && !strings(item.headers))
        || (item.timeoutMs !== undefined && (!Number.isSafeInteger(item.timeoutMs) || item.timeoutMs < 1 || item.timeoutMs > 3600000))) throw localizedError('server.mcpConfig', { name });
      const timeout = item.timeoutMs ?? 60000;
      let transport;
      // Third-party messages and stderr may contain credentials; never forward them to the model.
      const diagnostic = (error: unknown) => error instanceof McpError ? `protocol code ${Number(error.code)}`
        : error instanceof Error && error.name === 'AbortError' ? 'request cancelled' : 'transport or response failure';
      const env = expandValues ? expand(item.env) : item.env ?? {};
      const headers = expandValues ? expand(item.headers) : item.headers ?? {};
      if (item.command) {
        transport = new StdioClientTransport({ command: item.command, args: item.args, env, stderr: 'ignore' });
      } else {
        const url = new URL(item.url!);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw localizedError('server.mcpUrl', { name });
        transport = new StreamableHTTPClientTransport(url, { requestInit: { headers, redirect: 'error' } });
      }
      const client = new Client({ name: 'long', version: '0.1.0' });
      let unavailable = false;
      let disconnecting: Promise<void> | undefined;
      const disconnect = () => {
        connected = false;
        unavailable = true;
        return disconnecting ??= client.close();
      };
      disconnects.push(disconnect);
      client.onclose = () => { connected = false; unavailable = true; };
      let initializationTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await duringMcpSetup(Promise.race([
          client.connect(transport, { timeout }),
          new Promise<never>((_, reject) => {
            initializationTimer = setTimeout(() => reject(new McpError(ErrorCode.RequestTimeout, 'Initialization deadline exceeded')), timeout);
          }),
        ]), signal);
      } catch (error) {
        signal?.throwIfAborted();
        throw localizedError('server.mcpInit', { name, error: diagnostic(error) });
      } finally { clearTimeout(initializationTimer); }
      const discoveryDeadline = Date.now() + timeout;
      let pages = 0;
      let cursor: string | undefined;
      const cursors = new Set<string>();
      do {
        signal?.throwIfAborted();
        if (++pages > 64 || Date.now() >= discoveryDeadline) throw localizedError('server.mcpDiscoveryLimit', { name });
        let page;
        try {
          page = await duringMcpSetup(client.listTools(cursor ? { cursor } : {}, { timeout: Math.max(1, discoveryDeadline - Date.now()) }), signal);
        } catch (error) {
          signal?.throwIfAborted();
          throw localizedError('server.mcpDiscovery', { name, error: diagnostic(error) });
        }
        for (const tool of page.tools) {
          const exposedName = `mcp_${name}_${tool.name}`;
          if (!/^[a-zA-Z0-9_-]{1,64}$/.test(exposedName) || tools.some(existing => existing.name === exposedName)) throw localizedError('server.mcpTool', { name: exposedName });
          if (tools.length >= 256) throw localizedError('server.mcpTools');
          tools.push({
            name: exposedName,
            description: `[MCP ${name}] ${tool.description ?? tool.name}`,
            parameters: tool.inputSchema as JsonObject,
            execute: async (args, context) => {
              if (unavailable) return { isError: true, content: [{ type: 'text', text: `MCP ${name} is disconnected. Restart Long before using this server. This call was not sent.` }] };
              try { return await client.request({ method: 'tools/call', params: { name: tool.name, arguments: args } }, CallToolResultSchema, { signal: context.signal, timeout }); }
              catch (error) {
                if (error instanceof McpError && [ErrorCode.InvalidRequest, ErrorCode.MethodNotFound, ErrorCode.InvalidParams].includes(error.code)) {
                  return { isError: true, content: [{ type: 'text', text: `MCP ${name}/${tool.name} rejected the request (code ${error.code}). Check the tool name and arguments.` }] };
                }
                // SDK cancellation rejects the request but does not abort its HTTP fetch. Close the shared transport;
                // all in-flight calls remain uncertain, while future calls are rejected before sending.
                await disconnect().catch(() => undefined);
                return { isError: true, outcomeUnknown: true, content: [{ type: 'text', text: `MCP ${name}/${tool.name} did not return a confirmed result. Inspect external effects before continuing; the call was not retried. Diagnostic: ${diagnostic(error)}` }] };
              }
            },
            isError: value => (value as { isError?: boolean }).isError === true,
            outcomeUnknown: value => (value as { outcomeUnknown?: boolean }).outcomeUnknown === true,
          });
        }
        cursor = page.nextCursor;
        if (cursor && cursors.has(cursor)) throw localizedError('server.mcpCursor', { name });
        if (cursor) cursors.add(cursor);
      } while (cursor);
    }
    signal?.throwIfAborted();
    return { tools, close, isConnected: () => connected };
  } catch (error) { await close(); throw error; }
}

/** User-controlled config only: opening a project never launches its MCP commands. */
export async function connectMcp(path: string): Promise<{ tools: ToolDefinition<any>[]; close(): Promise<void> }> {
  let text: string;
  try { text = await readFile(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { tools: [], close: async () => {} }; throw error; }
  if (Buffer.byteLength(text) > 1024 * 1024) throw localizedError('server.mcpSize');
  const config = JSON.parse(text);
  if (!config || typeof config !== 'object' || !config.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers)) throw localizedError('server.mcpObject');
  const entries = Object.entries(config.mcpServers) as [string, ServerConfig][];
  if (entries.length > 32) throw localizedError('server.mcpServers');
  return await connectServers(entries);
}

function pairMap(value: unknown, field: string, name: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    const map: Record<string, string> = {};
    for (const pair of value) {
      if (!pair || typeof pair !== 'object' || Array.isArray(pair)
        || typeof (pair as Record<string, unknown>)['name'] !== 'string'
        || typeof (pair as Record<string, unknown>)['value'] !== 'string') throw localizedError('server.mcpConfig', { name });
      const key = String((pair as Record<string, unknown>)['name']);
      if (Object.prototype.hasOwnProperty.call(map, key)) throw localizedError('server.mcpConfig', { name });
      map[key] = String((pair as Record<string, unknown>)['value']);
    }
    return map;
  }
  if (!strings(value)) throw localizedError('server.mcpConfig', { name });
  return value;
}

/** Connect MCP servers supplied by an ACP client for one session. Values are literal, not env templates. */
export async function connectAcpMcp(value: unknown, signal?: AbortSignal) {
  if (!Array.isArray(value) || value.length > 32) throw localizedError('server.mcpConfig', { name: 'client' });
  const entries: [string, ServerConfig][] = [];
  const names = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw localizedError('server.mcpConfig', { name: 'client' });
    const entry = raw as Record<string, unknown>;
    const name = entry['name'];
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,24}$/.test(name) || names.has(name)) throw localizedError('server.mcpServer', { name });
    names.add(name);
    if (entry['type'] === 'sse' || (entry['type'] !== undefined && entry['type'] !== 'http' && entry['type'] !== 'stdio')) throw localizedError('server.mcpConfig', { name });
    const hasCommand = typeof entry['command'] === 'string';
    const hasUrl = typeof entry['url'] === 'string';
    const validShape = entry['type'] === 'http' ? hasUrl && !hasCommand
      : entry['type'] === 'stdio' ? hasCommand && !hasUrl
      : hasCommand !== hasUrl;
    if (!validShape) throw localizedError('server.mcpConfig', { name });
    const config: ServerConfig = {};
    if (hasCommand) {
      config.command = entry['command'] as string;
      if (entry['args'] !== undefined) {
        if (!Array.isArray(entry['args']) || !entry['args'].every(arg => typeof arg === 'string')) throw localizedError('server.mcpConfig', { name });
        config.args = entry['args'] as string[];
      }
      config.env = pairMap(entry['env'], 'env', name);
    } else {
      config.url = entry['url'] as string;
      config.headers = pairMap(entry['headers'], 'headers', name);
    }
    entries.push([name, config]);
  }
  return await connectServers(entries, false, signal);
}
