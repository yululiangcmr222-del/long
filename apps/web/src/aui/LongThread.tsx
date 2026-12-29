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
import { parseSkillCommand } from '@long/shared';
import { SkillLabel } from '../SkillPicker';
import { MessageError } from '@/components/assistant-ui/elements/error-state';
import { ToolFallbackArgs, ToolFallbackResult, ToolFallbackError } from '@/components/assistant-ui/elements/tool-fallback.aui';
import {
  ArrowRightIcon,
  BookOpenIcon,
  Code2Icon,
  FilePenLineIcon,
  FileSearchIcon,
  FileTextIcon,
  FolderOpenIcon,
  GitBranchIcon,
  SearchIcon,
  TerminalIcon,
  Trash2Icon,
  WrenchIcon,
} from 'lucide-react';
import { AssistantHead, CopyBody, FileChanges, RunUsage } from '../MessageControls';
import { Photo } from '../Media';
import { durationLabel } from '../tool-display';
import { t } from '@long/shared/i18n';
import { describeRunProgress } from '../shared/run-progress.js';
import type { Run } from '../runs';
import { messageMeta, toolFoldKey, type LongMessageMeta, type LongToolItem } from './adapter';
import { folds } from './folds';
import { LongText } from './LongText';
import { TraceRow } from './TraceRow';

const GROUP_BY = groupPartByType({
  reasoning: ['group-chainOfThought', 'group-reasoning'],
  'tool-call': ['group-chainOfThought', 'group-tool'],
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


type ActivitySummary = { icon: ReactNode; title: string; about?: string };

function previewText(value: string | undefined, limit = 64): string | undefined {
  if (!value) return undefined;
  const trimmed = value.replace(/^['"]|['"]$/g, '').trim();
  if (!trimmed) return undefined;
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

function shortPath(value: string | undefined, depth = 1): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim().replace(/^['"]|['"]$/g, '');
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return undefined;
  return previewText(parts.slice(-depth).join('/'), 56);
}

function commandSummary(command: string, cwd?: unknown): ActivitySummary {
  const oneLine = command.trim().split(String.fromCharCode(10))[0]!.slice(0, 240);
  const tokens = oneLine.split(/\s+/);
  const first = tokens[0] ?? '';
  const rest = tokens.slice(1);
  const nonFlags = rest.filter((token) => !token.startsWith('-'));
  const icon = (name: 'search' | 'list' | 'read' | 'git' | 'test' | 'bash') => {
    const Icon = name === 'search' ? SearchIcon
      : name === 'list' ? FolderOpenIcon
        : name === 'read' ? FileTextIcon
          : name === 'git' ? GitBranchIcon
            : TerminalIcon;
    return <Icon strokeWidth={1.75} />;
  };
  if (['rg', 'grep', 'ag'].includes(first)) {
    const pattern = nonFlags.find((token) => !token.includes('/') && !token.startsWith('!')) ?? nonFlags[0];
    return { icon: icon('search'), title: t('activity.search'), about: previewText(pattern, 56) };
  }
  if (['ls', 'tree', 'find'].includes(first)) {
    return { icon: icon('list'), title: t('activity.list'), about: shortPath(nonFlags[nonFlags.length - 1] ?? (typeof cwd === 'string' ? cwd : undefined), 1) };
  }
  if (['cat', 'head', 'tail', 'sed', 'awk', 'less'].includes(first)) {
    const file = nonFlags.filter((token) => /[./]/.test(token)).pop();
    return { icon: icon('read'), title: t('activity.read'), about: shortPath(file, 2) };
  }
  if (first === 'git') {
    return { icon: icon('git'), title: t('activity.git'), about: previewText(nonFlags.find((token) => !token.includes('=')), 56) };
  }
  if (['npm', 'pnpm', 'yarn', 'npx', 'node', 'vitest', 'jest', 'pytest'].includes(first) && rest.some((token) => token === 'test' || token === '--test' || token.startsWith('test'))) {
    return { icon: icon('test'), title: t('activity.test') };
  }
  if (first === 'cd' || first === 'pwd') {
    return { icon: icon('list'), title: t('activity.list'), about: shortPath(nonFlags[0] ?? (typeof cwd === 'string' ? cwd : undefined), 1) };
  }
  const firstSegment = oneLine.split(/\s*(?:&&|\|\||;|\|)\s*/)[0] ?? oneLine;
  return { icon: icon('bash'), title: t('activity.bash'), about: previewText(firstSegment, 48) };
}

const TOOL_ICONS = {
  read: FileTextIcon,
  search: SearchIcon,
  list: FolderOpenIcon,
  write: FilePenLineIcon,
  edit: FilePenLineIcon,
  run_js: Code2Icon,
  stat: FileSearchIcon,
  delete: Trash2Icon,
  move: ArrowRightIcon,
} as const;

function toolSummary(call?: { name?: string; arguments?: unknown }): ActivitySummary {
  if (!call?.name) return { icon: <WrenchIcon strokeWidth={1.75} />, title: t('tools.preparing') };
  const args = (call.arguments ?? {}) as Record<string, unknown>;
  if (call.name === 'bash' || call.name === 'shell') {
    const command = typeof args.command === 'string' ? args.command : '';
    if (command) return commandSummary(command, args.cwd);
    return { icon: <TerminalIcon strokeWidth={1.75} />, title: t(`activity.${call.name}`) };
  }
  if (call.name === 'load_skill') {
    return { icon: <BookOpenIcon strokeWidth={1.75} />, title: t('activity.skill'), about: previewText(typeof args.name === 'string' ? args.name : undefined, 56) };
  }
  const Icon = TOOL_ICONS[call.name as keyof typeof TOOL_ICONS] ?? WrenchIcon;
  const title = call.name in TOOL_ICONS ? t(`activity.${call.name}`) : call.name;
  const path = shortPath(typeof args.path === 'string' ? args.path : undefined, call.name === 'list' ? 1 : 2);
  let about: string | undefined;
  if (call.name === 'read') {
    const offset = typeof args.offset === 'number' && Number.isInteger(args.offset) && args.offset > 1 ? `:${args.offset}` : '';
    about = path ? previewText(`${path}${offset}`, 56) : undefined;
  } else if (call.name === 'search') {
    const pattern = previewText(typeof args.pattern === 'string' ? args.pattern : undefined, 32);
    const glob = previewText(typeof args.glob === 'string' ? args.glob : undefined, 24);
    about = previewText([pattern, path ?? '.', glob].filter(Boolean).join(' · '), 64);
  } else if (call.name === 'move') {
    const from = shortPath(typeof args.from === 'string' ? args.from : undefined, 2);
    const to = shortPath(typeof args.to === 'string' ? args.to : undefined, 2);
    about = previewText([from, to].filter(Boolean).join(' → '), 64);
  } else if (call.name === 'run_js') {
    about = previewText(typeof args.description === 'string' ? args.description : undefined, 56) ?? t('activity.script');
  } else if (['list', 'write', 'edit', 'stat', 'delete'].includes(call.name)) {
    about = path ?? (call.name === 'list' ? '.' : undefined);
  }
  return {
    icon: <Icon strokeWidth={1.75} />,
    title,
    about,
  };
}

function LongTool({ item, foldKey }: { item: LongToolItem; foldKey: string }) {
  const [open, setOpen] = useState(() => folds.isOpen(foldKey));
  const call = item.call;
  const result = item.result;
  const status = result ? { type: 'complete' as const } : item.live ? { type: 'running' as const } : { type: 'incomplete' as const, reason: 'cancelled' as const };
  const running = !result && !!item.live;
  const failed = !!result?.isError;
  const summary = toolSummary(call);
  const note = failed
    ? result?.durationMs != null ? t('tools.errorTimed', { duration: durationLabel(result.durationMs) }) : t('tools.error')
    : result?.durationMs != null ? durationLabel(result.durationMs) : undefined;
  const argsText = open && call?.arguments !== undefined ? (typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments, null, 2)) : undefined;
  const resultValue = open && result ? (result.displayContent ?? result.content ?? undefined) : undefined;
  return (
    <TraceRow
      icon={summary.icon}
      title={summary.title}
      about={summary.about}
      note={note}
      status={failed ? 'error' : running ? 'running' : undefined}
      open={open}
      onOpenChange={(next) => {
        folds.set(foldKey, next);
        setOpen(next);
      }}
      className="tool"
      slots={{ root: 'tool-fallback-root', trigger: 'tool-fallback-trigger', content: 'tool-fallback-content' }}
    >
      <ToolFallbackError status={status} />
      <ToolFallbackArgs argsText={argsText} />
      <ToolFallbackResult result={resultValue} />
    </TraceRow>
  );
}

function runTargets(items: LongToolItem[]): string | undefined {
  const targets = [...new Set(items.map((item) => toolSummary(item.call).about).filter((value): value is string => !!value))];
  if (!targets.length) return undefined;
  if (targets.length > 3) return previewText(`${targets.slice(0, 2).join(' · ')}${t('activity.more', { count: targets.length })}`, 64);
  return previewText(targets.join(' · '), 64);
}

function LongToolRun({ summary, items, itemFoldKeys, foldKey }: {
  summary: ActivitySummary;
  items: LongToolItem[];
  itemFoldKeys: string[];
  foldKey: string;
}) {
  const [open, setOpen] = useState(() => folds.isOpen(foldKey));
  const failed = items.filter((item) => item.result?.isError).length;
  const running = items.some((item) => !item.result && !!item.live);
  const note = [`×${items.length}`, failed > 0 && t('tools.failures', { count: failed })].filter(Boolean).join(' · ');
  return (
    <TraceRow
      icon={summary.icon}
      title={summary.title}
      about={runTargets(items)}
      note={note}
      status={failed > 0 ? 'error' : running ? 'running' : undefined}
      open={open}
      onOpenChange={(next) => {
        folds.set(foldKey, next);
        setOpen(next);
      }}
      className="tool-run"
      slots={{ root: 'tool-run', trigger: 'tool-run-trigger', content: 'tool-run-content' }}
      toolCount={items.length}
    >
      <div className="flex flex-col gap-1.5">
        {items.map((item, index) => (
          <LongTool key={itemFoldKeys[index]} item={item} foldKey={itemFoldKeys[index]!} />
        ))}
      </div>
    </TraceRow>
  );
}

function LongToolRuns({ meta, anchorKey, items }: { meta: LongMessageMeta; anchorKey: string; items: LongToolItem[] }) {
  const runs: Array<{ summary: ActivitySummary; items: LongToolItem[]; foldKeys: string[] }> = [];
  items.forEach((item, index) => {
    const summary = toolSummary(item.call);
    const toolIndex = meta.tools?.indexOf(item) ?? -1;
    const foldKey = toolIndex >= 0 ? `tool:${toolFoldKey(meta.tools!, toolIndex)}` : `tool:${anchorKey}:${index}`;
    const previous = runs[runs.length - 1];
    if (previous && previous.summary.title === summary.title) {
      previous.items.push(item);
      previous.foldKeys.push(foldKey);
    } else {
      runs.push({ summary, items: [item], foldKeys: [foldKey] });
    }
  });
  return (
    <>
      {runs.map((run) => {
        const firstKey = run.foldKeys[0]!;
        if (run.items.length === 1) return <LongTool key={firstKey} item={run.items[0]!} foldKey={firstKey} />;
        return (
          <LongToolRun
            key={`run:${firstKey}`}
            summary={run.summary}
            items={run.items}
            itemFoldKeys={run.foldKeys}
            foldKey={`run:${firstKey}`}
          />
        );
      })}
    </>
  );
}

function LongReasoning({ live, foldKey, children }: { live?: boolean; foldKey: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => folds.isOpen(foldKey));
  return (
    <ReasoningRoot
      variant="ghost"
      className="reasoning mb-0"
      streaming={!!live}
      open={open}
      onOpenChange={(next) => {
        folds.set(foldKey, next);
        setOpen(next);
      }}
    >
      <ReasoningTrigger
        label={live ? t('reader.reasoningActive') : t('reader.reasoningDone')}
        active={!!live}
        className="max-w-full py-0 text-[13.5px] leading-5 font-medium text-foreground/80 hover:text-foreground"
      />
      <ReasoningContent>
        <ReasoningText className="ps-4 pt-2 pb-1">{children}</ReasoningText>
      </ReasoningContent>
    </ReasoningRoot>
  );
}

function LongAssistantParts({ meta }: { meta: LongMessageMeta }) {
  const messageId = useAuiState((s) => s.message.id);
  const messageParts = useAuiState((s) => s.message.parts);
  // Fold keys follow tool identities so a live run keeps its folds once persisted.
  const anchorKey = meta.tools?.[0]?.call?.id ?? messageId;
  return (
    <MessagePrimitive.GroupedParts groupBy={GROUP_BY} indicator="never">
      {({ part, children }) => {
        switch (part.type) {
          case 'group-chainOfThought':
            return <div data-slot="aui_chain-of-thought" className="flex w-full min-w-0 flex-col gap-1.5">{children}</div>;
          case 'group-reasoning':
            return <LongReasoning live={part.status.type === 'running'} foldKey={`reasoning:${anchorKey}`}>{children}</LongReasoning>;
          case 'group-tool': {
            const items = part.indices
              .map((index) => (messageParts[index] as { artifact?: { longTool?: LongToolItem } } | undefined)?.artifact?.longTool)
              .filter((item): item is LongToolItem => !!item);
            return (
              <div className="tool-trace flex w-full min-w-0 flex-col gap-1.5" data-tool-count={part.indices.length}>
                {items.length
                  ? <LongToolRuns meta={meta} anchorKey={anchorKey} items={items} />
                  : children}
              </div>
            );
          }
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
  const command = parseSkillCommand(meta.content ?? '');
  return (
    <MessagePrimitive.Root asChild>
      <article data-index={meta.index} data-page={meta.page} data-live-user={meta.live || undefined} className="msg user group mx-auto flex w-full max-w-[var(--max-width)] flex-col items-end gap-1 py-3">
        <div className="bubble max-w-[min(80%,620px)] whitespace-pre-wrap break-words rounded-3xl border border-border bg-muted px-5 py-2.5 text-base leading-relaxed text-foreground">
          {command && <div><SkillLabel name={command.name} /></div>}
          {command?.task ?? meta.content}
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
    </MessagePrimitive.Root>
  );
}

function LongAssistantMessage({ meta }: { meta: LongMessageMeta }) {
  const tools = meta.tools ?? [];
  return (
    <MessagePrimitive.Root asChild>
      <article
        data-index={meta.index}
        data-page={meta.page}
        data-indices={meta.indices.length ? meta.indices.join(' ') : undefined}
        data-live={meta.live || undefined}
        className={(meta.live ? 'msg assistant reader-live' : 'msg assistant') + ' group mx-auto flex w-full max-w-[var(--max-width)] flex-col gap-1 py-3'}
      >
        <div className="flex flex-col gap-3 text-base leading-relaxed text-foreground">
          <LongAssistantParts meta={meta} />
          {meta.feedbacks?.map((feedback, i) => <div className="steering-note border-l-2 border-border pl-3 text-sm text-muted-foreground whitespace-pre-wrap" key={i} role="status">{feedback}</div>)}
          {meta.truncated && <p className="m-0 text-sm text-muted-foreground">{t('reader.partial')}</p>}
          {!!tools.length && <FileChanges tools={tools} />}
          {!tools.some((item) => item.result?.isError) && <MessageError />}
        </div>
        <div className="message-footer flex min-h-7 flex-wrap items-center gap-1">
          <CopyBody text={meta.content ?? ''} revealed />
          {meta.run && <RunUsage run={meta.run} />}
          <AssistantHead run={meta.run} model={meta.model} units={meta.outputUnits} startedAt={meta.startedAt} />
        </div>
        {meta.live && <Activity progress={meta.progress} lastActivity={meta.lastActivity} />}
      </article>
    </MessagePrimitive.Root>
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
