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
    if (result === undefined) throw new Error(`Missing MCP environment variable: ${name}`);
    return result;
  })]));
}

/** User-controlled config only: opening a project never launches its MCP commands. */
export async function connectMcp(path: string): Promise<{ tools: ToolDefinition<any>[]; close(): Promise<void> }> {
  let text: string;
  try { text = await readFile(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { tools: [], close: async () => {} }; throw error; }
  if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('MCP config exceeds 1 MiB.');
  const config = JSON.parse(text);
  if (!config || typeof config !== 'object' || !config.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers)) throw new Error('Expected mcpServers object in MCP config.');
  const clients: Client[] = [];
  const tools: ToolDefinition<any>[] = [];
  const close = async () => { await Promise.allSettled(clients.map(client => client.close())); };
  try {
    const servers = Object.entries(config.mcpServers);
    if (servers.length > 32) throw new Error('Too many MCP servers (maximum 32).');
    for (const [name, raw] of servers) {
      const item = raw as ServerConfig;
      if (!/^[a-zA-Z0-9_-]{1,24}$/.test(name) || !item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Invalid MCP server: ${name}`);
      if (item.disabled !== undefined && typeof item.disabled !== 'boolean') throw new Error(`Invalid MCP disabled flag: ${name}`);
      if (item.disabled) continue;
      if ((typeof item.command === 'string') === (typeof item.url === 'string')
        || (item.command !== undefined && (typeof item.command !== 'string' || !item.command.trim()))
        || (item.url !== undefined && typeof item.url !== 'string')
        || (item.args !== undefined && (!Array.isArray(item.args) || !item.args.every(arg => typeof arg === 'string')))
        || (item.env !== undefined && !strings(item.env)) || (item.headers !== undefined && !strings(item.headers))
        || (item.timeoutMs !== undefined && (!Number.isSafeInteger(item.timeoutMs) || item.timeoutMs < 1 || item.timeoutMs > 3600000))) throw new Error(`Invalid MCP server configuration: ${name}`);
      const timeout = item.timeoutMs ?? 60000;
      let transport;
      // Third-party messages and stderr may contain credentials; never forward them to the model.
      const diagnostic = (error: unknown) => error instanceof McpError ? `protocol code ${Number(error.code)}`
        : error instanceof Error && error.name === 'AbortError' ? 'request cancelled' : 'transport or response failure';
      if (item.command) {
        transport = new StdioClientTransport({ command: item.command, args: item.args, env: expand(item.env), stderr: 'ignore' });
      } else {
        const url = new URL(item.url!);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(`Invalid MCP HTTP URL: ${name}`);
        transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: expand(item.headers), redirect: 'error' } });
      }
      const client = new Client({ name: 'long', version: '0.1.0' });
      clients.push(client);
      let unavailable = false;
      let disconnecting: Promise<void> | undefined;
      const disconnect = () => {
        unavailable = true;
        return disconnecting ??= client.close();
      };
      client.onclose = () => { unavailable = true; };
      let initializationTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          client.connect(transport, { timeout }),
          new Promise<never>((_, reject) => {
            initializationTimer = setTimeout(() => reject(new McpError(ErrorCode.RequestTimeout, 'Initialization deadline exceeded')), timeout);
          }),
        ]);
      } catch (error) {
        // Closing the transport aborts HTTP requests, including the initialized notification.
        await client.close();
        throw new Error(`MCP ${name} initialization failed: ${diagnostic(error)}`);
      } finally { clearTimeout(initializationTimer); }
      const discoveryDeadline = Date.now() + timeout;
      let pages = 0;
      let cursor: string | undefined;
      const cursors = new Set<string>();
      do {
        if (++pages > 64 || Date.now() >= discoveryDeadline) throw new Error(`MCP ${name} tool discovery exceeded its page/time limit`);
        let page;
        try { page = await client.listTools(cursor ? { cursor } : {}, { timeout: Math.max(1, discoveryDeadline - Date.now()) }); }
        catch (error) { throw new Error(`MCP ${name} tool discovery failed: ${diagnostic(error)}`); }
        for (const tool of page.tools) {
          const exposedName = `mcp_${name}_${tool.name}`;
          if (!/^[a-zA-Z0-9_-]{1,64}$/.test(exposedName) || tools.some(existing => existing.name === exposedName)) throw new Error(`Invalid or duplicate MCP tool name: ${exposedName}`);
          if (tools.length >= 256) throw new Error('Too many MCP tools (maximum 256).');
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
        if (cursor && cursors.has(cursor)) throw new Error(`Repeated MCP tools cursor: ${name}`);
        if (cursor) cursors.add(cursor);
      } while (cursor);
    }
    return { tools, close };
  } catch (error) { await close(); throw error; }
}
