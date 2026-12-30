import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { ensureLocalDaemon, readDaemonInfo } from '@long/host/daemon';
import type { ChatServerInfo } from '@long/host';

import { apiError, errorMessage, resolveErrorOptions } from '@long/shared/error-locale';
import { shellCardContent, codeCardContent } from '@long/shared/shell-card';
import { cliText as t, cliLanguage, cliTranslate } from './cli-locale.ts';
import { isSkillCommand, promptTitleText } from '@long/shared';
import { requestCompact } from '@long/shared/compact-request';
import { compactionRows } from '@long/shared/session-overview';
import { cliBanner } from './cli-banner.ts';

const menu = [
  { value: '/status', label: t('status') },
  { value: '/sessions', label: t('sessions') }, { value: '/model', label: t('model') },
  { value: '/history', label: t('history') }, { value: '/new', label: t('new') },
  { value: '/skill', label: cliTranslate('chat.pickSkill') },
  { value: '/compact', label: cliTranslate('activity.compact') },
  { value: '/exit', label: t('exit') },
];
const commands = '/help · /status · /new · /sessions · /resume ID · /model [ID] · /history · /skills · /skill:NAME TASK · /compact [instructions] · /exit';
const usage = t('usage', { command: 'npm run cli -- [--workspace PATH | --session ID] ["prompt"]' });
const safe = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
const report = (error: unknown) => console.error(safe(errorMessage(error, cliTranslate)));

async function main() {
  if (process.argv.length === 3 && process.argv[2] === 'acp') return (await import('@long/host/acp')).runAcp();
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, workspace: { type: 'string' }, session: { type: 'string' },
  } });
  if (values.help) { console.log([usage, t('interactiveHelp'), commands].join('\n')); return; }
  if (values.session === '' || values.workspace === '' || (values.workspace && values.session)) throw new Error(usage);
  const port = Number(process.env['PORT'] ?? 3210);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(t('invalidPort'));
  let activePort = port;
  let base = `http://127.0.0.1:${port}/api/`;
  const initial = await readDaemonInfo();
  let token = initial?.port === port ? initial.token : undefined;
  const ui = !positionals.length && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY
    ? await import('./cli-ui.ts') : undefined;
  const output = process.stderr;
  async function request(route: string, body?: unknown, method = 'POST', signal?: AbortSignal) {
    const send = () => fetch(base + route, { signal, redirect: 'error', headers: { 'x-long-locale': cliLanguage, ...(token ? { 'x-long-client': token } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : {
      method, body: JSON.stringify(body),
    }) });
    let response = await send();
    // Only the daemon's empty authentication rejection warrants a retry. Never
    // resend a denied chat request to another daemon on an application error.
    if (response.status === 403 && !response.headers.get('content-type')?.includes('application/json')) {
      const latest = await readDaemonInfo();
      if (latest && (latest.token !== token || latest.port !== activePort)) {
        await response.body?.cancel();
        token = latest.token;
        activePort = latest.port;
        base = `http://127.0.0.1:${activePort}/api/`;
        response = await send();
      }
    }
    if (!response.ok) throw apiError(await response.json().catch(() => ({})), `HTTP ${response.status}`);
    return response;
  }
  try {
    let info: ChatServerInfo;
    try { info = await (await request('info')).json(); }
    catch (error) {
      if ((error as { cause?: NodeJS.ErrnoException }).cause?.code !== 'ECONNREFUSED') throw error;
      const launched = await ensureLocalDaemon({
        entry: fileURLToPath(new URL('../../server/src/main.ts', import.meta.url)),
        port,
      });
      activePort = launched.port;
      base = `http://127.0.0.1:${activePort}/api/`;
      token = launched.token;
      info = await (await request('info')).json();
    }
    let sessionId: string | undefined;
    let model: string = info.model;
    let workspace: { id: string; path: string };
    async function resume(id: string) {
      const snapshot = await (await request(`sessions/${encodeURIComponent(id)}`)).json();
      if (!snapshot.workspace) throw new Error(t('unavailable'));
      workspace = snapshot.workspace;
      sessionId = id;
      model = snapshot.session.model ?? info.model;
      console.error(safe(`${t('workspacePath', { path: workspace.path })}\n${t('sessionId', { id })}`));
      if (typeof snapshot.recoveryWarning === 'string') console.error(safe(snapshot.recoveryWarning));
      const last = snapshot.messages.findLast((m: { role: string }) => m.role === 'assistant' && 'content' in m);
      if (!positionals.length && typeof last?.content === 'string') console.error(safe(t('lastReply', { text: last.content.slice(-500) })));
    }
    if (values.session) await resume(values.session);
    else {
      ({ workspace } = await (await request('workspaces', { path: resolve(values.workspace ?? '.') })).json());
      if (!ui) console.error(safe(t('workspacePath', { path: workspace.path })));
    }
    let runId: string | undefined;
    let interrupted = false;
    let compactController: AbortController | undefined;
    const cancel = () => {
      interrupted = true;
      compactController?.abort(new Error(t('cancelled')));
      if (runId) void request('runs/cancel', { sessionId, runId }).catch(report);
    };
    async function turn(message: string) {
      interrupted = false;
      const started = Date.now();
      ui?.begin(message, cancel);
      process.on('SIGINT', cancel);
      try {
        if (/^\/compact(?:\s|$)/.test(message.trim())) {
          if (!sessionId) throw new Error(cliTranslate('activity.compactUnavailable'));
          compactController = new AbortController();
          console.error(cliTranslate('activity.compacting'));
          const controller = compactController;
          const result = await requestCompact(`${base}sessions/${encodeURIComponent(sessionId)}/compact`,
            message.trim().slice(8).trim(), controller.signal, (progress:string)=>console.error(safe(progress)), cliLanguage, cliTranslate).catch(error => {
            if (!controller.signal.aborted) throw error;
          });
          if (!result || controller.signal.aborted) return;
          console.error(safe(cliTranslate('activity.compactResult', { before: result.tokensBefore, after: result.tokensAfter, seconds: (result.durationMs / 1000).toFixed(1) })));
          return;
        }
        if (!sessionId) {
          const { session } = await (await request('sessions', { workspaceId: workspace.id, title: promptTitleText(message).slice(0, 60), model })).json();
          sessionId = session.id;
          if (!ui) console.error(safe(t('sessionId', { id: sessionId })));
        }
        if (interrupted) return;
        if (ui) ui.log.step(t('working'), { output });
        const response = await request('chat', { sessionId, message });
        if (!response.body) throw new Error(t('missingStream'));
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
            if (ui) ui.tool(`● ${summary}`); else console.error(`\n${safe(t('toolLine', { text: summary.slice(0, 240) }))}`);
          }
          if (e.type === 'tool-result') {
            const result = e.result;
            if (interrupted && !result.isError) continue;
            const failure = result.failure;
            let content = result.displayContent ?? result.content;
            if (failure) content = failure.key ? cliTranslate(failure.key, resolveErrorOptions(failure.options, cliTranslate)) : failure.reason;
            else if (result.diagnostic) content = result.content;
            else if (result.outputPreview && !result.displayContent) content = `${result.outputPreview.head}\n${cliTranslate('feedback.outputOmitted', { count: result.outputPreview.omitted })}\n${result.outputPreview.tail}`;
            else if (result.call.name === 'bash') content = shellCardContent(content, cliTranslate);
            else if (result.call.name === 'run_js') content = codeCardContent(content, cliTranslate);
            const summary = `${t(result.isError ? 'failed' : 'done')} · ${content}`;
            if (ui) ui.tool(`└ ${summary}`); else console.error(safe(t('resultLine', { text: summary.slice(0, 240) })));
          }
          if (e.type === 'error') report(e.detailKey ? cliTranslate(e.detailKey, resolveErrorOptions(e.detailOptions, cliTranslate)) : e.detail);
          if (e.type === 'done') {
            done = true;
            if (e.result.error) throw apiError(e.result, t('runCancelled'));
            if (e.result.aborted) return;
          }
        }
        if (!done) throw new Error(t('incomplete'));
        if (!ui) process.stdout.write('\n');
        if (ui) ui.log.info(t('elapsed', { seconds: ((Date.now() - started) / 1000).toFixed(1) }), { output });
      } finally { ui?.finish(); process.off('SIGINT', cancel); runId = undefined; compactController = undefined; }
    }
    async function skills(line: string) {
      const result: { restrictedMode: boolean; skills: { name: string; description: string }[] } =
        await (await request(`skills?scope=available&workspaceId=${encodeURIComponent(workspace.id)}`)).json();
      if (!result.skills.length) { console.error(cliTranslate(result.restrictedMode ? 'server.skillRestricted' : 'chat.noSkills')); return; }
      if (line === '/skills' || !ui) {
        for (const item of result.skills) console.error(safe(`${item.name} — ${item.description}`));
        return;
      }
      const name = await ui.select<string>({ message: cliTranslate('chat.pickSkill'), output,
        options: result.skills.map(item => ({ value: item.name, label: item.name, hint: safe(item.description) })) });
      if (ui.isCancel(name)) return;
      const task = await ui.text({ message: name, placeholder: t('placeholder'), output });
      if (!ui.isCancel(task) && task.trim()) await turn(`/skill:${name} ${task.trim()}`);
    }
    if (positionals.length) {
      const line = positionals.join(' ');
      if (line === '/skills' || line === '/skill') await skills(line);
      else await turn(line);
      return;
    }
    const status = () => safe(t('summary', { path: workspace.path, model, mode: info.mode, tools: info.tools.join(', ') }));
    if (ui) { console.error(cliBanner(!process.env['NO_COLOR'] && output.hasColors())); ui.note(status(), t('workspace'), { output }); }
    else console.error(status(), '\n' + commands);
    async function* inputs() {
      if (ui) {
        while (true) {
          const input = await ui.text({ message: safe(`› ${model}`), placeholder: t('placeholder'), output });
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
            const command = await ui.select({ message: t('actions'), options: menu, output });
            if (ui.isCancel(command)) continue;
            line = command;
          }
          if (line === '/exit') break;
          if (line === '/skill' || line === '/skills') await skills(line);
          else if (line === '/status') console.error(status());
          else if (line === '/help') console.error(commands);
          else if (line === '/new') { sessionId = undefined; model = info.model; console.error(t('newChat')); }
          else if (line === '/history') {
            const snapshot = sessionId ? await (await request(`sessions/${encodeURIComponent(sessionId)}`)).json() : undefined;
            const messages = snapshot?.messages ?? [];
            const rows = compactionRows(snapshot?.compactionStats, cliTranslate);
            if (rows.length) console.error(cliTranslate('overview.compactions'));
            for (const [label, value] of rows) console.error(safe(`${label} › ${value}`));
            if (!messages.length) console.error(t('empty'));
            for (const m of messages) if (['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content) console.error(safe(`${m.role} › ${m.displayContent ?? m.content}`));
          } else if (line === '/model' || line.startsWith('/model ')) {
            const { models }: { models: string[] } = await (await request('models')).json();
            let next = line.slice(6).trim();
            if (!next && ui && models.length) {
              const choice = await ui.select({ message: t('chooseModel'), initialValue: model, options: models.map(value => ({ value, label: safe(value) })), output });
              if (ui.isCancel(choice)) continue;
              next = choice;
            }
            if (!next) console.error(safe(`${t('currentModel', { model })}\n${models.join('\n')}`));
            else {
              if (!models.includes(next)) throw new Error(t('unknownModel', { model: next }));
              if (sessionId) await request(`sessions/${encodeURIComponent(sessionId)}`, { model: next }, 'PATCH');
              model = next;
              console.error(safe(t('selectedModel', { model })));
            }
          }
          else if (line === '/sessions') {
            const { sessions } = await (await request(`sessions?workspaceId=${encodeURIComponent(workspace!.id)}`)).json();
            if (!sessions.length) console.error(t('emptySessions'));
            else if (ui) {
              const selected = await ui.select<string>({ message: t('resume'), output, options: sessions.map((s: { id: string; title: string }) => ({ value: s.id, label: safe(s.title), hint: safe(s.id) })) });
              if (!ui.isCancel(selected)) await resume(selected);
            } else for (const s of sessions) console.error(safe(`${s.id}  ${s.title}`));
          } else if (line.startsWith('/resume ')) await resume(line.slice(8).trim());
          else if (line.startsWith('/') && !isSkillCommand(line)) console.error(commands);
          else if (line) await turn(line);
        } catch (error) { report(error); }
    }
    ui?.outro(t('exited'), { output });
  } finally { ui?.outro(); }
}
main().catch(error => { report(error); process.exitCode = 1; });
