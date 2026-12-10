import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import type { Server } from 'node:http';
import { createChatServer, type ChatServerInfo } from './chat-server.ts';
import { loadEnvFile } from './env.ts';

import { cliBanner } from './cli-banner.ts';

const menu = [
  { value: '/status', label: '查看当前运行配置' },
  { value: '/sessions', label: '恢复项目会话' }, { value: '/model', label: '切换模型' },
  { value: '/history', label: '回看当前对话' }, { value: '/new', label: '开始新对话' },
  { value: '/exit', label: '退出 Long' },
];
const commands = '/help · /status · /new · /sessions · /resume ID · /model [ID] · /history · /exit';
const usage = 'Usage: npm run cli -- [--workspace PATH | --session ID] ["prompt"]';
const safe = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
const report = (error: unknown) => console.error(safe(error instanceof Error ? error.message : String(error)));

async function main() {
  if (process.argv.length === 3 && process.argv[2] === 'acp') return (await import('./acp.ts')).runAcp();
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, workspace: { type: 'string' }, session: { type: 'string' },
  } });
  if (values.help) { console.log(usage, '\nNo prompt: start interactive Long.\n' + commands); return; }
  if (values.session === '' || values.workspace === '' || (values.workspace && values.session)) throw new Error(usage);
  loadEnvFile();
  const port = Number(process.env['PORT'] ?? 3210);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  const base = `http://127.0.0.1:${port}/api/`;
  const ui = !positionals.length && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY
    ? await import('./cli-ui.ts') : undefined;
  const output = process.stderr;
  async function request(route: string, body?: unknown, method = 'POST') {
    const response = await fetch(base + route, { redirect: 'error', ...(body === undefined ? {} : {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }) });
    if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);
    return response;
  }
  let owned: Server | undefined;
  try {
    let info: ChatServerInfo;
    try { info = await (await request('info')).json(); }
    catch (error) {
      if ((error as { cause?: NodeJS.ErrnoException }).cause?.code !== 'ECONNREFUSED') throw error;
      const server = createChatServer();
      await new Promise<void>((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
      owned = server;
      info = await (await request('info')).json();
    }
    let sessionId: string | undefined;
    let model: string = info.model;
    let workspace: { id: string; path: string };
    async function resume(id: string) {
      const snapshot = await (await request(`sessions/${encodeURIComponent(id)}`)).json();
      if (!snapshot.workspace) throw new Error('Workspace unavailable');
      workspace = snapshot.workspace;
      sessionId = id;
      model = snapshot.session.model ?? info.model;
      console.error(safe(`Workspace: ${workspace.path}\nSession: ${id}`));
      const last = snapshot.messages.findLast((m: { role: string }) => m.role === 'assistant' && 'content' in m);
      if (!positionals.length && typeof last?.content === 'string') console.error('Last reply:', safe(last.content.slice(-500)));
    }
    if (values.session) await resume(values.session);
    else {
      ({ workspace } = await (await request('workspaces', { path: resolve(values.workspace ?? '.') })).json());
      if (!ui) console.error('Workspace:', safe(workspace.path));
    }
    let runId: string | undefined;
    let interrupted = false;
    const cancel = () => {
      interrupted = true;
      if (runId) void request('runs/cancel', { sessionId, runId }).catch(report);
    };
    async function turn(message: string) {
      interrupted = false;
      const started = Date.now();
      ui?.begin(message, cancel);
      process.on('SIGINT', cancel);
      try {
        if (!sessionId) {
          const { session } = await (await request('sessions', { workspaceId: workspace.id, title: message.slice(0, 60), model })).json();
          sessionId = session.id;
          if (!ui) console.error(`Session: ${sessionId}`);
        }
        if (interrupted) throw new Error('Cancelled');
        if (ui) ui.log.step('Long 正在处理任务 · Ctrl+C 中断', { output });
        const response = await request('chat', { sessionId, message });
        if (!response.body) throw new Error('Missing chat stream');
        const lines = createInterface({ input: Readable.fromWeb(response.body as ReadableStream<Uint8Array>), crlfDelay: Infinity });
        let done = false;
        for await (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const e = JSON.parse(line.slice(6));
          if (e.type === 'run-start') { runId = e.runId; if (interrupted) cancel(); }
          if (e.type === 'text-delta') { if (ui) ui.delta(e.text); else process.stdout.write(safe(e.text)); }
          if (e.type === 'tool-call') {
            let args: Record<string, unknown> = {};
            try { args = JSON.parse(e.call.rawArguments); } catch { /* Show raw input if incomplete. */ }
            const summary = `${e.call.name} ${args['path'] ?? args['command'] ?? e.call.rawArguments}`;
            if (ui) ui.tool(`● ${summary}`); else console.error(safe(`\n[tool] ${summary.slice(0, 240)}`));
          }
          if (e.type === 'tool-result') {
            const summary = `${e.result.isError ? '错误' : '完成'} · ${e.result.content}`;
            if (ui) ui.tool(`└ ${summary}`); else console.error(safe(`[result] ${summary.slice(0, 240)}`));
          }
          if (e.type === 'error') report(e.detail);
          if (e.type === 'done') {
            done = true;
            if (e.result.error || e.result.aborted) throw new Error(e.result.error ?? 'Run cancelled');
          }
        }
        if (!done) throw new Error('Stream ended before completion; inspect the session before retrying.');
        if (!ui) process.stdout.write('\n');
        if (ui) ui.log.info(`本轮结束 · ${((Date.now() - started) / 1000).toFixed(1)} s`, { output });
      } finally { ui?.finish(); process.off('SIGINT', cancel); runId = undefined; }
    }
    if (positionals.length) { await turn(positionals.join(' ')); return; }
    const status = () => safe(`项目  ${workspace.path}\n模型  ${model} · ${info.mode}\n工具  ${info.tools.join(', ')}（无需逐次审批）`);
    if (ui) { console.error(cliBanner(!process.env['NO_COLOR'] && output.hasColors())); ui.note(status(), '当前工作区', { output }); }
    else console.error(status(), '\n' + commands);
    async function* inputs() {
      if (ui) {
        while (true) {
          const input = await ui.text({ message: safe(`› ${model}`), placeholder: '描述任务 · / 命令菜单', output });
          if (ui.isCancel(input)) return;
          yield input;
        }
      } else {
        const rl = createInterface({ input: process.stdin, terminal: false });
        try { yield* rl; } finally { rl.close(); }
      }
    }
    for await (const input of inputs()) {
        let line = input.trim();
        try {
          if (ui && (line === '/' || line === '/help')) {
            const command = await ui.select({ message: '会话操作', options: menu, output });
            if (ui.isCancel(command)) continue;
            line = command;
          }
          if (line === '/exit') break;
          if (line === '/status') console.error(status());
          else if (line === '/help') console.error(commands);
          else if (line === '/new') { sessionId = undefined; model = info.model; console.error('New conversation.'); }
          else if (line === '/history') {
            const messages = sessionId ? (await (await request(`sessions/${encodeURIComponent(sessionId)}`)).json()).messages : [];
            if (!messages.length) console.error('暂无对话记录');
            for (const m of messages) if (['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content) console.error(safe(`${m.role} › ${m.content}`));
          } else if (line === '/model' || line.startsWith('/model ')) {
            const { models }: { models: string[] } = await (await request('models')).json();
            let next = line.slice(6).trim();
            if (!next && ui && models.length) {
              const choice = await ui.select({ message: '选择模型', initialValue: model, options: models.map(value => ({ value, label: safe(value) })), output });
              if (ui.isCancel(choice)) continue;
              next = choice;
            }
            if (!next) console.error(safe(`Current: ${model}\n${models.join('\n')}`));
            else {
              if (!models.includes(next)) throw new Error(`Unknown model: ${next}`);
              if (sessionId) await request(`sessions/${encodeURIComponent(sessionId)}`, { model: next }, 'PATCH');
              model = next;
              console.error('Model:', safe(model));
            }
          }
          else if (line === '/sessions') {
            const { sessions } = await (await request(`sessions?workspaceId=${encodeURIComponent(workspace!.id)}`)).json();
            if (!sessions.length) console.error('暂无历史会话');
            else if (ui) {
              const selected = await ui.select<string>({ message: '恢复会话', output, options: sessions.map((s: { id: string; title: string }) => ({ value: s.id, label: safe(s.title), hint: safe(s.id) })) });
              if (!ui.isCancel(selected)) await resume(selected);
            } else for (const s of sessions) console.error(safe(`${s.id}  ${s.title}`));
          } else if (line.startsWith('/resume ')) await resume(line.slice(8).trim());
          else if (line.startsWith('/')) console.error(commands);
          else if (line) await turn(line);
        } catch (error) { report(error); }
    }
    ui?.outro('已退出 Long', { output });
  } finally { ui?.outro(); owned?.close(); }
}
main().catch(error => { report(error); process.exitCode = 1; });
