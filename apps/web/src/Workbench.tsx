import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowLeftIcon,
  FilesIcon,
  FileTextIcon,
  LinkIcon,
  RefreshCwIcon,
  XIcon,
} from 'lucide-react';
import { t } from '@long/shared/i18n';
import { api, type Snapshot } from './api';
import type { HistoryMessage } from './history';
import { collectArtifacts, collectLinks, type WorkbenchArtifact } from './workbenchModel';
import { ArtifactCard } from './components/assistant-ui/elements/artifact-card';
import { CodeDiff } from './components/assistant-ui/elements/code-diff';
import { LinkPreview } from './components/assistant-ui/elements/link-preview';
import { watchCode } from './highlight';

type WorkbenchTab = 'artifacts' | 'links';

type FilePreviewData =
  | { kind: 'text'; size: number; text: string }
  | { kind: 'image'; size: number }
  | { kind: 'binary'; size: number }
  | { kind: 'too-large'; size: number; limit: number };

type PreviewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: FilePreviewData };

const WORKBENCH_WIDTH_KEY = 'long-workbench-width';
const WORKBENCH_MIN_WIDTH = 300;
const WORKBENCH_MAX_WIDTH = 640;
const WORKBENCH_DEFAULT_WIDTH = 380;

function clampWorkbenchWidth(value: number, viewport: number): number {
  // Keep the workbench from crowding the reading column. The old 55%-of-
  // viewport cap ignored the sidebar and could leave the reader under 200px.
  const max = Math.max(WORKBENCH_MIN_WIDTH, Math.min(
    WORKBENCH_MAX_WIDTH,
    Math.floor(viewport * 0.4),
    Math.floor(viewport - 760),
  ));
  return Math.round(Math.max(WORKBENCH_MIN_WIDTH, Math.min(max, Number.isFinite(value) && value > 0 ? value : WORKBENCH_DEFAULT_WIDTH)));
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} ${units[index]}`;
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', json: 'json', sh: 'bash', bash: 'bash', zsh: 'bash',
  css: 'css', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', sql: 'sql',
};

function isMarkdown(path: string): boolean {
  return /\.(?:md|markdown)$/i.test(path);
}

function languageForPath(path: string): string | undefined {
  const base = path.replace(/\\/g, '/').split('/').at(-1)?.toLowerCase() ?? '';
  if (base.endsWith('.d.ts')) return 'typescript';
  const extension = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : '';
  return LANGUAGE_BY_EXTENSION[extension];
}

const MARKDOWN_COMPONENTS: Components = {
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
};

const MARKDOWN_CLASSES = [
  'min-w-0 px-4 py-4 text-[13.5px] leading-6 text-foreground',
  '[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2',
  '[&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground',
  '[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px]',
  '[&_h1]:mb-2 [&_h1]:mt-5 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:mb-1.5 [&_h2]:mt-4 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mb-1 [&_h3]:mt-3 [&_h3]:font-semibold',
  '[&_hr]:my-4 [&_hr]:border-border',
  '[&_li]:my-0.5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2',
  '[&_pre]:my-2 [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted/50 [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0',
  '[&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-muted/50 [&_th]:px-2 [&_th]:py-1',
  '[&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5',
].join(' ');

const TAB_CLASSES = 'inline-flex h-8 items-center gap-1.5 rounded-lg border-0 bg-transparent px-2.5 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-selected:bg-muted aria-selected:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground';
const ICON_BUTTON_CLASSES = 'grid size-8 flex-none place-items-center rounded-lg border-0 bg-transparent p-0 text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50';

function MarkdownPreview({ text }: { text: string }) {
  return (
    <div className={MARKDOWN_CLASSES}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

function CodePreview({ text, language }: { text: string; language?: string }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = container.current;
    if (!element || !language) return;
    return watchCode(element);
  }, [text, language]);
  return (
    <div ref={container} className="min-w-0">
      <pre
        data-lang={language}
        tabIndex={0}
        className="m-0 min-w-0 overflow-x-auto whitespace-pre p-3 font-mono text-xs leading-5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
      >
        <code>{text}</code>
      </pre>
    </div>
  );
}

function FilePreview({ workspaceId, path }: { workspaceId?: string; path: string }) {
  const [reload, setReload] = useState(0);
  const [state, setState] = useState<PreviewState>({ status: 'loading' });

  useEffect(() => {
    if (!workspaceId) {
      setState({ status: 'error', message: t('workbench.noWorkspace') });
      return;
    }
    const controller = new AbortController();
    setState({ status: 'loading' });
    void api<FilePreviewData>(`/api/workspace-file?${new URLSearchParams({ workspaceId, path })}`, { signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) setState({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          const message = error instanceof Error && error.message ? error.message : t('workbench.previewFailed');
          setState({ status: 'error', message });
        }
      });
    return () => controller.abort();
  }, [workspaceId, path, reload]);

  const ready = state.status === 'ready' ? state.data : undefined;
  const label = ready?.kind === 'text'
    ? (isMarkdown(path) ? 'Markdown' : languageForPath(path) ?? t('workbench.plainText'))
    : ready?.kind === 'image' ? t('workbench.image') : null;

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">{label ?? '\u00a0'}</span>
      {ready && <span className="shrink-0 tabular-nums">{formatBytes(ready.size)}</span>}
      <button
        type="button"
        className="grid size-6 flex-none place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        aria-label={t('workbench.refresh')}
        title={t('workbench.refresh')}
        onClick={() => setReload(value => value + 1)}
      >
        <RefreshCwIcon className={`size-3.5${state.status === 'loading' ? ' animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
      </button>
    </div>
    <div className="min-h-0 flex-1 overflow-auto">
      {state.status === 'loading' && <p role="status" className="m-0 p-4 text-sm text-muted-foreground">{t('workbench.loading')}</p>}
      {state.status === 'error' && <div role="alert" className="flex flex-col items-start gap-2 p-4 text-sm text-destructive">
        <span>{state.message}</span>
        <button type="button" className="inline-flex h-7 items-center rounded-md border border-border bg-background px-2 text-xs text-foreground hover:bg-muted" onClick={() => setReload(value => value + 1)}>{t('workbench.retry')}</button>
      </div>}
      {state.status === 'ready' && state.data.kind === 'text' && (isMarkdown(path)
        ? <MarkdownPreview text={state.data.text} />
        : <CodePreview text={state.data.text} language={languageForPath(path)} />)}
      {state.status === 'ready' && state.data.kind === 'image' && workspaceId && <div className="flex min-h-full items-center justify-center bg-muted/20 p-4">
        <img
          src={`/api/workspace-file?${new URLSearchParams({ workspaceId, path, raw: '1' })}`}
          alt={path}
          className="max-h-[70vh] max-w-full rounded-lg border border-border object-contain"
        />
      </div>}
      {state.status === 'ready' && state.data.kind === 'binary' && <div className="flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <FileTextIcon className="size-6 opacity-60" aria-hidden="true" />
        <p className="m-0">{t('workbench.binary')}</p>
      </div>}
      {state.status === 'ready' && state.data.kind === 'too-large' && <p className="m-0 p-4 text-sm text-muted-foreground">{t('workbench.tooLarge', { limit: formatBytes(state.data.limit) })}</p>}
    </div>
  </div>;
}

function artifactMeta(artifact: WorkbenchArtifact): string {
  const base = t(artifact.lastKind === 'write' ? 'workbench.writeMeta' : 'workbench.editMeta', { count: artifact.count });
  return artifact.diff ? `${base} · +${artifact.diff.additions} −${artifact.diff.deletions}` : base;
}

function ArtifactDetail({ artifact, workspaceId, onBack, backButtonRef }: {
  artifact: WorkbenchArtifact;
  workspaceId?: string;
  onBack: () => void;
  backButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  const [view, setView] = useState<'preview' | 'diff'>(artifact.diff ? 'diff' : 'preview');
  const activeView = artifact.diff ? view : 'preview';
  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-2">
      <button ref={backButtonRef} type="button" data-workbench-back className={ICON_BUTTON_CLASSES} aria-label={t('workbench.back')} title={t('workbench.back')} onClick={onBack}>
        <ArrowLeftIcon className="size-4" aria-hidden="true" />
      </button>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-sm font-medium" title={artifact.path}>{artifact.name}</p>
        <p className="m-0 truncate font-mono text-[11px] text-muted-foreground" title={artifact.path}>{artifact.path}</p>
      </div>
    </div>
    {artifact.diff && <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1.5">
      <button type="button" className={TAB_CLASSES} aria-pressed={activeView === 'diff'} onClick={() => setView('diff')}>{t('workbench.changes')}</button>
      <button type="button" className={TAB_CLASSES} aria-pressed={activeView === 'preview'} onClick={() => setView('preview')}>{t('workbench.preview')}</button>
    </div>}
    {activeView === 'diff' && artifact.diff
      ? <div className="min-h-0 flex-1 overflow-auto p-3">
        <CodeDiff
          filename={artifact.name}
          additions={artifact.diff.additions}
          deletions={artifact.diff.deletions}
          lines={artifact.diff.lines}
          cycle={0}
          className="max-w-none"
        />
        {artifact.diff.truncated && <p className="mt-2 text-xs leading-5 text-muted-foreground">{t('workbench.truncatedDiff')}</p>}
      </div>
      : <FilePreview workspaceId={workspaceId} path={artifact.path} />}
  </div>;
}

function EmptyState({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 px-6 text-center">
    <span className="grid size-10 place-items-center rounded-xl bg-muted text-muted-foreground">{icon}</span>
    <p className="m-0 text-sm font-medium text-foreground">{title}</p>
    <p className="m-0 max-w-[270px] text-xs leading-5 text-muted-foreground">{body}</p>
  </div>;
}

function useWorkbenchWidth() {
  const [width, setWidth] = useState(() => {
    let stored = Number.NaN;
    try { stored = Number(localStorage.getItem(WORKBENCH_WIDTH_KEY)); } catch { /* session-only width */ }
    return clampWorkbenchWidth(stored, typeof window === 'undefined' ? 1280 : window.innerWidth);
  });
  const widthRef = useRef(width);
  widthRef.current = width;
  const drag = useRef<{ x: number; width: number } | null>(null);

  useEffect(() => {
    function onResize() {
      setWidth(current => clampWorkbenchWidth(current, window.innerWidth));
    }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  function remember(value: number) {
    const next = clampWorkbenchWidth(value, window.innerWidth);
    widthRef.current = next;
    setWidth(next);
    try { localStorage.setItem(WORKBENCH_WIDTH_KEY, String(next)); } catch { /* session-only width */ }
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    drag.current = { x: event.clientX, width: widthRef.current };
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active) return;
    setWidth(clampWorkbenchWidth(active.width + active.x - event.clientX, window.innerWidth));
  }
  function finish(event: ReactPointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    if (event.type === 'pointerup') {
      remember(active.width + active.x - event.clientX);
    } else {
      remember(widthRef.current);
    }
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch { /* The capture may already have been released. */ }
  }
  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    let next: number | undefined;
    if (event.key === 'ArrowLeft') next = widthRef.current + 16;
    else if (event.key === 'ArrowRight') next = widthRef.current - 16;
    else if (event.key === 'Home') next = WORKBENCH_MIN_WIDTH;
    else if (event.key === 'End') next = WORKBENCH_MAX_WIDTH;
    if (next === undefined) return;
    event.preventDefault();
    remember(next);
  }
  function onDoubleClick() {
    remember(WORKBENCH_DEFAULT_WIDTH);
  }

  return {
    width,
    maxWidth: clampWorkbenchWidth(WORKBENCH_MAX_WIDTH, typeof window === 'undefined' ? 1280 : window.innerWidth),
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onKeyDown,
      onDoubleClick,
    },
  };
}

export function Workbench({ snapshot, pages, onClose }: { snapshot: Snapshot; pages: readonly Snapshot[]; onClose: () => void }) {
  const workspaceId = snapshot.workspace?.id ?? snapshot.session.executionWorkspaceId ?? snapshot.session.workspaceId;
  const messages = useMemo<HistoryMessage[]>(() => pages.flatMap(page => page.messages), [pages]);
  const artifacts = useMemo(() => collectArtifacts(messages), [messages]);
  const links = useMemo(() => collectLinks(messages), [messages]);
  const [tab, setTab] = useState<WorkbenchTab>('artifacts');
  const [selected, setSelected] = useState<string | null>(null);
  const [overlay, setOverlay] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ kind: 'detail' } | { kind: 'card'; path: string } | null>(null);
  const selectedArtifact = selected ? artifacts.find(artifact => artifact.path === selected) : undefined;
  const { width, maxWidth, handleProps } = useWorkbenchWidth();
  const panelRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (selected && !artifacts.some(artifact => artifact.path === selected)) setSelected(null);
  }, [artifacts, selected]);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 900px)');
    const update = () => setOverlay(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const target = previousFocus.current;
      requestAnimationFrame(() => {
        if (target?.isConnected) target.focus();
      });
    };
  }, []);

  useEffect(() => {
    if (!overlay) return;
    const frame = requestAnimationFrame(() => closeButtonRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
        'a[href],button:not([disabled]),[tabindex]:not([tabindex="-1"])',
      )).filter(element => !element.hidden && element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        closeButtonRef.current?.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [overlay]);

  useEffect(() => {
    if (!focusRequest) return;
    const frame = requestAnimationFrame(() => {
      if (focusRequest.kind === 'detail') {
        backButtonRef.current?.focus();
      } else {
        const cards = listRef.current?.querySelectorAll<HTMLElement>('[data-workbench-path]') ?? [];
        Array.from(cards).find(card => card.dataset.workbenchPath === focusRequest.path)?.focus();
      }
      setFocusRequest(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);

  function openArtifact(path: string) {
    setSelected(path);
    setFocusRequest({ kind: 'detail' });
  }

  function closeArtifact() {
    const path = selected;
    setSelected(null);
    if (path) setFocusRequest({ kind: 'card', path });
  }

  return <aside
    ref={panelRef}
    id="workbench-panel"
    data-workbench
    role={overlay ? 'dialog' : undefined}
    aria-modal={overlay ? true : undefined}
    aria-label={t('workbench.title')}
    className="relative flex min-h-0 w-[var(--workbench-width)] min-w-[300px] flex-none flex-col border-l border-border bg-background max-[900px]:fixed max-[900px]:inset-0 max-[900px]:z-40 max-[900px]:w-full max-[900px]:min-w-0 max-[900px]:border-l-0"
    style={{ '--workbench-width': `${width}px` } as CSSProperties}
  >
    <div
      role="separator"
      aria-label={t('workbench.resize')}
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={WORKBENCH_MIN_WIDTH}
      aria-valuemax={maxWidth}
      tabIndex={0}
      className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-transparent after:transition-colors hover:after:bg-border focus-visible:after:bg-ring min-[901px]:block"
      {...handleProps}
    />
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-3">
      <FilesIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <h2 className="m-0 shrink-0 text-sm font-medium">{t('workbench.title')}</h2>
      {snapshot.workspace?.name && <span className="min-w-0 truncate text-xs text-muted-foreground">· {snapshot.workspace.name}</span>}
      <button ref={closeButtonRef} type="button" data-workbench-close className={`${ICON_BUTTON_CLASSES} ml-auto`} aria-label={t('workbench.close')} title={t('workbench.close')} onClick={onClose}>
        <XIcon className="size-4" aria-hidden="true" />
      </button>
    </header>
    {selectedArtifact ? <ArtifactDetail key={selectedArtifact.path} artifact={selectedArtifact} workspaceId={workspaceId} onBack={closeArtifact} backButtonRef={backButtonRef} /> : <>
      <div role="group" aria-label={t('workbench.title')} className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2">
        <button type="button" aria-pressed={tab === 'artifacts'} className={TAB_CLASSES} onClick={() => setTab('artifacts')}>
          {t('workbench.artifacts')}
          {artifacts.length > 0 && <span className="tabular-nums text-muted-foreground">{artifacts.length}</span>}
        </button>
        <button type="button" aria-pressed={tab === 'links'} className={TAB_CLASSES} onClick={() => setTab('links')}>
          {t('workbench.links')}
          {links.length > 0 && <span className="tabular-nums text-muted-foreground">{links.length}</span>}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" id={tab === 'artifacts' ? 'workbench-artifacts' : 'workbench-links'}>
        {tab === 'artifacts' && (artifacts.length
          ? <div ref={listRef} className="flex flex-col gap-2.5 p-3">
            {artifacts.map(artifact => <ArtifactCard
              key={artifact.path}
              title={artifact.path}
              meta={artifactMeta(artifact)}
              data-workbench-path={artifact.path}
              className="max-w-none text-left"
              role="button"
              tabIndex={0}
              onClick={() => openArtifact(artifact.path)}
              onKeyDown={event => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                openArtifact(artifact.path);
              }}
            />)}
          </div>
          : <EmptyState icon={<FileTextIcon className="size-4" aria-hidden="true" />} title={t('workbench.artifactEmptyTitle')} body={t('workbench.artifactEmptyBody')} />)}
        {tab === 'links' && (links.length
          ? <div className="flex flex-col gap-2.5 p-3">
            {links.map(link => <LinkPreview
              key={link.url}
              href={link.url}
              title={link.title}
              description={link.description}
              siteName={link.host}
              layout="compact"
              className="max-w-none"
            />)}
          </div>
          : <EmptyState icon={<LinkIcon className="size-4" aria-hidden="true" />} title={t('workbench.linkEmptyTitle')} body={t('workbench.linkEmptyBody')} />)}
      </div>
    </>}
  </aside>;
}
