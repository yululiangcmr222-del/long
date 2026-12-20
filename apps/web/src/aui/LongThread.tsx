import { useLayoutEffect, useState, type ReactNode } from 'react';
import {
  MessagePrimitive,
  ThreadPrimitive,
  groupPartByType,
  useAuiState,
} from '@assistant-ui/react';
import {
  ReasoningContent,
  ReasoningRoot,
  ReasoningText,
  ReasoningTrigger,
} from '@/components/assistant-ui/elements/reasoning';
import {
  ToolGroupContent,
  ToolGroupRoot,
  ToolGroupTrigger,
} from '@/components/assistant-ui/elements/tool-group.aui';
import { ToolFallbackRoot, ToolFallbackTrigger, ToolFallbackContent, ToolFallbackArgs, ToolFallbackResult, ToolFallbackError } from '@/components/assistant-ui/elements/tool-fallback.aui';
import { AssistantHead, CopyBody, FileChanges, RunError, RunUsage } from '../MessageControls';
import { Photo } from '../Media';
import { durationLabel } from '../tool-display';
import { getLocale, t } from '@long/shared/i18n';
import { describeRunProgress, describeToolTarget } from '../shared/run-progress.js';
import type { Run } from '../runs';
import { messageMeta, toolFoldKey, type LongMessageMeta, type LongToolItem } from './adapter';
import { folds } from './folds';
import { LongText } from './LongText';

const GROUP_BY = groupPartByType({
  reasoning: ['group-reasoning'],
  'tool-call': ['group-tool'],
});

function Activity({ progress, lastActivity }: { progress: Run['progress']; lastActivity?: number }) {
  const [mounted] = useState(Date.now);
  const [, tick] = useState(0);
  useLayoutEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="run-activity flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground before:size-2.5 before:shrink-0 before:animate-spin before:rounded-full before:border-2 before:border-current before:border-r-transparent">
      <span data-phase={progress?.phase} role="status" aria-live="off">
        {progress ? describeRunProgress(progress) : t('reader.waiting')}
      </span>
      <span className="run-quiet" hidden={Date.now() - (lastActivity ?? mounted) < 12000}>{t('feedback.waiting')}</span>
    </div>
  );
}


function commandActivity(command: string, cwd?: unknown): string {
  const oneLine = command.trim().split(String.fromCharCode(10))[0]!.slice(0, 240);
  const tokens = oneLine.split(/\s+/);
  const first = tokens[0] ?? '';
  const rest = tokens.slice(1);
  const nonFlags = rest.filter((token) => !token.startsWith('-'));
  const snippet = (value: string | undefined) => {
    if (!value) return '';
    const trimmed = value.replace(/^['"]|['"]$/g, '');
    const short = trimmed.length > 56 ? `${trimmed.slice(0, 56)}…` : trimmed;
    return getLocale() === 'en' ? `“${short}”` : `“${short}”`;
  };
  const action = (key: string, preview?: string) => preview ? t('activity.target', { action: t(`activity.${key}`), preview }) : t(`activity.${key}`);
  if (['rg', 'grep', 'ag'].includes(first)) {
    const pattern = nonFlags.find((token) => !token.includes('/') && !token.startsWith('!')) ?? nonFlags[0];
    return action('search', snippet(pattern));
  }
  if (['ls', 'tree', 'find'].includes(first)) return action('list', snippet(nonFlags[nonFlags.length - 1] ?? (typeof cwd === 'string' ? cwd : undefined)));
  if (['cat', 'head', 'tail', 'sed', 'awk', 'less'].includes(first)) {
    const file = nonFlags.filter((token) => /[./]/.test(token)).pop();
    return action('read', file ? file : undefined);
  }
  if (first === 'git') return action('git', snippet(nonFlags.find((token) => !token.includes('='))));
  if (['npm', 'pnpm', 'yarn', 'npx', 'node', 'vitest', 'jest', 'pytest'].includes(first) && rest.some((token) => token === 'test' || token === '--test' || token.startsWith('test'))) return action('test');
  if (first === 'cd' || first === 'pwd') return action('list', snippet(nonFlags[0] ?? (typeof cwd === 'string' ? cwd : undefined)));
  const preview = first.length > 40 ? `${first.slice(0, 40)}…` : first;
  return action('bash', preview ? snippet(preview) : undefined);
}

function toolActivity(call?: { name?: string; arguments?: unknown }): string {
  if (!call?.name) return t('activity.running', { seconds: 0 }).replace(/ · .*$/, '');
  const args = (call.arguments ?? {}) as Record<string, unknown>;
  if (call.name === 'bash' || call.name === 'shell') {
    const command = typeof args.command === 'string' ? args.command : '';
    if (command) return commandActivity(command, args.cwd);
    return t(`activity.${call.name}`);
  }
  const action = ['read', 'search', 'list', 'write', 'edit', 'run_js', 'stat', 'delete', 'move'].includes(call.name)
    ? t(`activity.${call.name}`)
    : call.name === 'load_skill' ? `${t('settings.skillTab')} · ${String(args.name ?? '')}` : call.name;
  const raw = describeToolTarget({ name: call.name, arguments: args });
  const preview = raw.length > 60 ? `${raw.slice(0, 60)}…` : raw;
  return preview ? t('activity.target', { action, preview }) : action;
}

function LongTool({ item, foldKey }: { item: LongToolItem; foldKey: string }) {
  const [open, setOpen] = useState(() => folds.isOpen(foldKey));
  const call = item.call;
  const result = item.result;
  const status = result ? { type: 'complete' as const } : item.live ? { type: 'running' as const } : { type: 'incomplete' as const, reason: 'cancelled' as const };
  const argsText = open && call?.arguments !== undefined ? (typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments, null, 2)) : undefined;
  const resultValue = open && result ? (result.displayContent ?? result.content ?? undefined) : undefined;
  return (
    <ToolFallbackRoot
      className="tool group/tool has-[[data-state=error]]:text-destructive"
      data-call-id={call?.id}
      style={{ '--animation-duration': '0ms' } as React.CSSProperties}
      open={open}
      onOpenChange={(next) => {
        folds.set(foldKey, next);
        setOpen(next);
      }}
    >
      <ToolFallbackTrigger
        toolName={call?.name ?? 'tool'}
        detail={toolActivity(call)}
        durationMs={result?.durationMs}
        status={status}
        isError={!!result?.isError}
      />
      <ToolFallbackContent>
        {open && (
          <>
            <ToolFallbackError status={status} />
            <ToolFallbackArgs argsText={argsText} />
            <ToolFallbackResult result={resultValue} />
          </>
        )}
      </ToolFallbackContent>
    </ToolFallbackRoot>
  );
}

function toolGroupLabel(meta: LongMessageMeta, count: number) {
  const failed = (meta.tools ?? []).filter((item) => item.result?.isError).length;
  const parts = [
    meta.run?.steps && t('tools.steps', { count: meta.run.steps }),
    t('tools.calls', { count }),
    failed > 0 && t('tools.failures', { count: failed }),
    meta.run?.durationMs != null && t('tools.duration', { duration: durationLabel(meta.run.durationMs) }),
  ];
  return parts.filter(Boolean).join(' · ');
}

function LongToolGroup({ meta, count, active, foldKey, children }: { meta: LongMessageMeta; count: number; active: boolean; foldKey: string; children: ReactNode }) {
  // Live runs open their tool trace by default; persisted replies reopen when a
  // tool inside is still unfolded from an earlier visit.
  const [open, setOpen] = useState(() => folds.isOpen(foldKey)
    || !!meta.live
    || (meta.tools ?? []).some((_, index) => folds.isOpen(`tool:${toolFoldKey(meta.tools!, index)}`)));
  return (
    <ToolGroupRoot
      variant="ghost"
      className="tool-trace"
      data-tool-count={count}
      style={{ '--animation-duration': '0ms' } as React.CSSProperties}
      open={open}
      onOpenChange={(next) => {
        folds.set(foldKey, next);
        setOpen(next);
      }}
    >
      <ToolGroupTrigger count={count} active={active} label={toolGroupLabel(meta, count)} className="font-mono text-[13px] font-normal" />
      <ToolGroupContent className="tools flex flex-col gap-1">{children}</ToolGroupContent>
    </ToolGroupRoot>
  );
}

function LongReasoning({ live, foldKey, children }: { live?: boolean; foldKey: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => folds.isOpen(foldKey));
  return (
    <ReasoningRoot
      variant="ghost"
      className="reasoning"
      streaming={!!live}
      style={{ '--animation-duration': '0ms' } as React.CSSProperties}
      open={open}
      onOpenChange={(next) => {
        folds.set(foldKey, next);
        setOpen(next);
      }}
    >
      <ReasoningTrigger label={t('reader.reasoning')} active={!!live} />
      <ReasoningContent>
        <ReasoningText>{children}</ReasoningText>
      </ReasoningContent>
    </ReasoningRoot>
  );
}

function LongAssistantParts({ meta }: { meta: LongMessageMeta }) {
  const messageId = useAuiState((s) => s.message.id);
  // Fold keys follow tool identities so a live run keeps its folds once persisted.
  const anchorKey = meta.tools?.[0]?.call?.id ?? messageId;
  return (
    <MessagePrimitive.GroupedParts groupBy={GROUP_BY} indicator="never">
      {({ part, children }) => {
        switch (part.type) {
          case 'group-reasoning':
            return <LongReasoning live={meta.live} foldKey={`reasoning:${anchorKey}`}>{children}</LongReasoning>;
          case 'group-tool':
            return (
              <LongToolGroup meta={meta} count={part.indices.length} active={part.status.type === 'running'} foldKey={`group:${anchorKey}`}>
                {children}
              </LongToolGroup>
            );
          case 'reasoning':
            return <p className="m-0 whitespace-pre-wrap break-words">{part.text}</p>;
          case 'tool-call': {
            const tool = part as { artifact?: { longTool?: LongToolItem }; toolCallId?: string };
            const item = tool.artifact?.longTool;
            return item ? <LongTool item={item} foldKey={`tool:${tool.toolCallId ?? anchorKey}`} /> : null;
          }
          case 'text':
            return <LongText text={part.text} live={meta.live} />;
          default:
            return null;
        }
      }}
    </MessagePrimitive.GroupedParts>
  );
}

function LongUserMessage({ meta }: { meta: LongMessageMeta }) {
  return (
    <article data-index={meta.index} data-page={meta.page} data-live-user={meta.live || undefined} className="msg user group mx-auto mb-8 flex w-full max-w-[var(--max-width)] flex-col items-end gap-2">
      <div className="bubble max-w-[min(80%,620px)] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-muted px-4 py-2.5 text-[15px] leading-7">
        {meta.content}
        {meta.attachmentNames?.map((name, i) => <div key={`file-${i}`}>{name}</div>)}
        {meta.imageSlots?.map((slot) => (
          <Photo
            key={`slot-${slot}`}
            src={{ session: meta.sessionId, page: meta.page, revision: meta.revision, index: meta.index, slot, identity: meta.imageIdentities?.[slot] }}
          />
        ))}
        {meta.images?.map((url, i) => typeof url === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(url) && <Photo key={i} src={url} />)}
      </div>
      <CopyBody text={meta.content ?? ''} />
    </article>
  );
}

function LongAssistantMessage({ meta }: { meta: LongMessageMeta }) {
  const tools = meta.tools ?? [];
  return (
    <article
      data-index={meta.index}
      data-page={meta.page}
      data-indices={meta.indices.length ? meta.indices.join(' ') : undefined}
      data-live={meta.live || undefined}
      className={(meta.live ? 'msg assistant reader-live' : 'msg assistant') + ' group mx-auto mb-8 flex w-full max-w-[var(--max-width)] flex-col gap-3'}
    >
      <AssistantHead run={meta.run} model={meta.model} units={meta.outputUnits} startedAt={meta.startedAt} />
      <LongAssistantParts meta={meta} />
      {meta.feedbacks?.map((feedback, i) => <div className="steering-note my-2 border-l-2 border-border pl-3 text-sm text-muted-foreground whitespace-pre-wrap" key={i} role="status">{feedback}</div>)}
      {meta.truncated && <p>{t('reader.partial')}</p>}
      {!!tools.length && <FileChanges tools={tools} />}
      {meta.error && !tools.some((item) => item.result?.isError) && <RunError message={meta.error} />}
      <div className="message-footer flex flex-wrap items-center gap-1">
        {meta.run && <RunUsage run={meta.run} />}
        <CopyBody text={meta.content ?? ''} />
      </div>
      {meta.live && <Activity progress={meta.progress} lastActivity={meta.lastActivity} />}
    </article>
  );
}

function LongMessage() {
  const role = useAuiState((s) => s.message.role);
  const meta = useAuiState((s) => messageMeta(s.message));
  if (!meta?.kind) return null;
  if (meta.kind === 'steering') {
    return (
      <div data-index={meta.index} data-page={meta.page} className="steering-note mx-auto my-3 w-full max-w-[var(--max-width)] border-l-2 border-border pl-3 text-sm text-muted-foreground whitespace-pre-wrap">
        {t(meta.steering?.applied ? 'feedback.steeringApplied' : 'feedback.steeringSkipped', { content: meta.content ?? '' })}
      </div>
    );
  }
  return role === 'user' ? <LongUserMessage meta={meta} /> : <LongAssistantMessage meta={meta} />;
}

/** Renders Long's messages through assistant-ui's thread/message primitives. */
export function LongThread() {
  return (
    <ThreadPrimitive.Root className="aui-root contents">
      <ThreadPrimitive.Messages>{() => <LongMessage />}</ThreadPrimitive.Messages>
    </ThreadPrimitive.Root>
  );
}
