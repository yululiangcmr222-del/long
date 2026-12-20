import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { onLocaleChange, t } from '@long/shared/i18n';
import { ChevronRight } from 'lucide-react';
import { currentOutlineIndex, outlineLabel, railScrollTop } from './outline';
import type { OutlineScroll } from './outlineTypes';

type LocalEntry = { target: Element; label: string; user: boolean; index: number };
type RemoteItem = { key: string; index: number; level: string | number; label: string; jump: () => void; user: boolean };

const TOGGLE_CLASS = 'outline-toggle peer group absolute right-4 top-[58px] bottom-40 z-[7] flex w-[18px] cursor-pointer touch-none flex-col items-center justify-around gap-1 overflow-hidden rounded-none border-0 bg-transparent p-0 py-2 text-muted-foreground shadow-none select-none hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary before:absolute before:inset-y-2 before:left-2 before:w-px before:bg-border before:transition-all hover:before:left-[7px] hover:before:w-[3px] focus-visible:before:left-[7px] focus-visible:before:w-[3px]';
const PANEL_CLASS = 'absolute top-[58px] right-[34px] bottom-4 z-[6] flex w-[min(260px,calc(100%-52px))] flex-col border-l border-border bg-card shadow-xl';
const QUESTION_CLASS = 'outline-question relative mt-[9px] flex w-full items-baseline gap-1.5 rounded-lg border-0 bg-transparent px-1 py-[5px] text-left text-xs leading-[1.65] font-[550] text-foreground hover:bg-muted before:absolute before:left-[30px] before:right-1 before:top-0 before:border-t before:border-border first:mt-0 first:before:hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary [&[aria-current]]:bg-accent-soft [&[aria-current]]:text-primary';
const sectionClass = (level?: string | number) => `outline-section relative flex w-full items-baseline gap-1.5 rounded-lg border-0 bg-transparent px-1 py-[5px] text-left text-xs leading-[1.65] text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary [&[aria-current]]:bg-accent-soft [&[aria-current]]:text-primary ${level === '2' ? '[&_.outline-label]:pl-2' : level === '3' ? '[&_.outline-label]:pl-4 [&_.outline-label]:text-[11px]' : ''}`;

function scan(container: HTMLElement): LocalEntry[] {
  const nodes = [...container.querySelectorAll('.msg.user .bubble, .msg.assistant .markdown h1, .msg.assistant .markdown h2, .msg.assistant .markdown h3, .msg.assistant .markdown:not(:has(h1, h2, h3))')];
  return nodes.map((target) => ({
    target,
    label: outlineLabel(target.textContent ?? ''),
    user: target.matches('.bubble'),
    index: Number(target.closest('[data-index]')?.getAttribute('data-index') ?? -1),
  })).filter((item) => item.label);
}

export function ConversationOutline({ scroller, scroll, revision }: { scroller: React.RefObject<HTMLDivElement | null>; scroll: OutlineScroll; revision: string }) {
  const [local, setLocal] = useState<LocalEntry[]>([]);
  const [remote, setRemote] = useState<RemoteItem[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<Element | null>(null);
  const [, refreshLocale] = useState(0);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLSpanElement>(null);
  const stateRef = useRef({ local, remote, open, active, scroll });
  stateRef.current = { local, remote, open, active, scroll };
  const dragging = useRef<{ id: number; y: number; moved: boolean } | null>(null);
  const hovered = useRef(false);
  const keyboard = useRef(false);
  const closeTimer = useRef(0);
  const frame = useRef(0);
  const dirty = useRef(false);
  const loaded = useRef(false);

  const position = useCallback(() => {
    const container = scroller.current;
    if (!container) return;
    const gutter = Math.max(16, container.offsetWidth - container.clientWidth);
    if (toggleRef.current) {
      toggleRef.current.style.right = `${gutter}px`;
      toggleRef.current.style.top = `${container.offsetTop}px`;
      toggleRef.current.style.bottom = 'auto';
      toggleRef.current.style.height = `${container.clientHeight}px`;
    }
    if (panelRef.current) panelRef.current.style.right = `${gutter + 18}px`;
    if (hintRef.current) {
      hintRef.current.style.right = `${gutter + 24}px`;
      hintRef.current.style.top = `${container.offsetTop + 8}px`;
    }
  }, [scroller]);

  const updateProgress = useCallback(() => {
    const container = scroller.current;
    const progress = progressRef.current;
    if (!container || !progress) return;
    const state = stateRef.current;
    const range = container.scrollHeight - container.clientHeight;
    let ratio = range > 0 ? Math.max(0, Math.min(1, container.scrollTop / range)) : 0;
    if (state.scroll.total && state.scroll.total > 1) {
      const rows = container.querySelectorAll<HTMLElement>('.msg[data-page]');
      if (rows.length) {
        const newest = Number(rows[0]!.dataset.page);
        const oldest = Number(rows[rows.length - 1]!.dataset.page);
        const span = Math.max(1, newest - oldest + 1);
        ratio = (state.scroll.total - 1 - newest + ratio * span) / state.scroll.total;
        progress.dataset.global = 'true';
        progress.dataset.ratio = String(ratio);
      }
    }
    progress.style.transform = `translateY(${ratio * Math.max(0, container.clientHeight - 44)}px)`;
    if (state.open && state.local.length) {
      const index = currentOutlineIndex(state.local, container.getBoundingClientRect().top + 24);
      const next = state.local[index]?.target ?? null;
      if (next && next !== state.active) setActive(next);
    }
  }, [scroller]);

  const scheduleProgress = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => { frame.current = 0; updateProgress(); });
  }, [updateProgress]);

  useEffect(() => {
    loaded.current = false;
    setRemote([]);
    setActive(null);
    setOpen(false);
  }, [revision]);

  useEffect(() => {
    const container = scroller.current;
    if (!container) return;
    let timer = 0;
    const rebuild = () => {
      dirty.current = false;
      const next = scan(container);
      setLocal((current) => current.length === next.length && current.every((item, i) => item.target === next[i]!.target && item.label === next[i]!.label && item.index === next[i]!.index) ? current : next);
    };
    rebuild();
    const observer = new MutationObserver(() => {
      if (!stateRef.current.open) { dirty.current = true; scheduleProgress(); return; }
      if (!timer) timer = window.setTimeout(() => { timer = 0; rebuild(); }, 400);
    });
    observer.observe(container, { childList: true, subtree: true, characterData: true });
    const unsubscribe = onLocaleChange(() => { setRemote((items) => items.map((item) => ({ ...item, label: outlineLabel(item.label) }))); refreshLocale((n) => n + 1); rebuild(); });
    position();
    updateProgress();
    container.addEventListener('scroll', scheduleProgress, { passive: true });
    const resize = new ResizeObserver(() => { position(); updateProgress(); });
    resize.observe(container);
    return () => {
      observer.disconnect();
      unsubscribe();
      container.removeEventListener('scroll', scheduleProgress);
      resize.disconnect();
      if (timer) clearTimeout(timer);
      if (frame.current) cancelAnimationFrame(frame.current);
    };
  }, [scroller, revision, position, scheduleProgress, updateProgress]);

  useLayoutEffect(() => {
    const available = local.length > 0;
    if (toggleRef.current) {
      toggleRef.current.hidden = !available;
      toggleRef.current.style.display = available ? '' : 'none';
      toggleRef.current.setAttribute('aria-expanded', String(available && open));
      toggleRef.current.setAttribute('aria-label', t('activity.outlineLabel'));
      toggleRef.current.title = t('activity.outlineTitle');
    }
    if (panelRef.current) panelRef.current.hidden = !available || !open;
  }, [local.length, open]);

  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!list || !current) return;
    const rect = current.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (rect.top < viewport.top) list.scrollTop += rect.top - viewport.top;
    else if (rect.bottom > viewport.bottom) list.scrollTop += rect.bottom - viewport.bottom;
  }, [active, open]);

  const cancelClose = useCallback(() => { if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = 0; } }, []);
  const close = useCallback(() => { cancelClose(); setOpen(false); }, [cancelClose]);

  const loadTurns = useCallback(async () => {
    const turns = stateRef.current.scroll.turns;
    if (!turns || loaded.current) return;
    loaded.current = true;
    const controller = new AbortController();
    try {
      const { items } = await turns(controller.signal, -1);
      if (controller.signal.aborted) return;
      setRemote(items.map((item, i) => ({
        key: `${item.index}-${item.level ?? 0}-${i}`,
        index: item.index, level: item.level ?? 0, label: outlineLabel(item.label),
        jump: item.jump, user: !item.level,
      })));
    } catch { /* ignore failed remote page */ }
  }, []);

  const show = useCallback(() => {
    cancelClose();
    if (dirty.current) {
      dirty.current = false;
      const container = scroller.current;
      if (container) setLocal(scan(container));
    }
    if (stateRef.current.open) return;
    setOpen(true);
    if (stateRef.current.scroll.turns && !loaded.current) void loadTurns();
    requestAnimationFrame(updateProgress);
  }, [cancelClose, loadTurns, scroller, updateProgress]);

  const hideLater = useCallback(() => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      if (dragging.current || hovered.current) return;
      if (keyboard.current && (panelRef.current?.contains(document.activeElement) || document.activeElement === toggleRef.current)) return;
      setOpen(false);
    }, 180);
  }, [cancelClose]);

  const seek = useCallback((clientY: number, type: string) => {
    const container = scroller.current;
    const toggle = toggleRef.current;
    if (!container || !toggle) return;
    const rect = toggle.getBoundingClientRect();
    const scroll = stateRef.current.scroll;
    scroll.pause();
    if (scroll.seek) {
      const ratio = railScrollTop(clientY, rect.top, rect.height, 1, 0);
      if (progressRef.current) progressRef.current.style.transform = `translateY(${ratio * Math.max(0, container.clientHeight - 44)}px)`;
      if (type === 'pointerup') scroll.seek(ratio);
      return;
    }
    container.scrollTo({ top: railScrollTop(clientY, rect.top, rect.height, container.scrollHeight, container.clientHeight), behavior: 'instant' });
    updateProgress();
  }, [scroller, updateProgress]);

  const loadedIndices = new Set<number>();
  if (scroller.current) {
    for (const element of scroller.current.querySelectorAll<HTMLElement>('[data-indices]')) {
      for (const value of (element.dataset.indices ?? '').split(' ')) if (value) loadedIndices.add(Number(value));
    }
  }
  const localUsers = new Set(local.filter((entry) => entry.user).map((entry) => entry.index));
  const visibleRemote = remote.filter((item) => !loadedIndices.has(item.index) && !localUsers.has(item.index));
  const firstLocal = local.find((entry) => entry.user)?.index ?? Infinity;
  type Merged = { key: string; index: number; level?: string | number; label: string; user: boolean; target?: Element; jump?: () => void };
  const merged: Merged[] = [
    ...visibleRemote.filter((item) => item.index < firstLocal),
    ...local.map((entry, i) => ({ key: `local-${i}`, index: entry.index, label: entry.label, user: entry.user, target: entry.target })),
    ...visibleRemote.filter((item) => item.index >= firstLocal),
  ];
  let turn = 0;
  const items = merged.map((entry) => ({ ...entry, turn: entry.user ? ++turn : 0 }));
  const ticks = items.filter((entry) => entry.user).slice(0, 40);

  const enter = (event: React.PointerEvent) => { if (event.pointerType !== 'touch') { hovered.current = true; show(); } };
  const leave = () => { hovered.current = false; hideLater(); };
  const press = () => { keyboard.current = false; };
  const keyed = () => { keyboard.current = true; };

  return (
    <div className="contents">
      <div id="outline-rail-hint" ref={hintRef} className="outline-rail-hint pointer-events-none invisible absolute z-[8] rounded-md border border-border bg-card px-2 py-[5px] text-[11px] whitespace-nowrap text-muted-foreground shadow-md peer-hover:visible peer-focus-visible:visible">
        {t('activity.rail')}
      </div>
      <button
        ref={toggleRef}
        type="button"
        className={TOGGLE_CLASS}
        aria-controls="conversation-outline"
        aria-describedby="outline-rail-hint"
        hidden={!local.length}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onPointerDown={(event) => {
          press();
          if (event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          dragging.current = { id: event.pointerId, y: event.clientY, moved: false };
          event.currentTarget.setPointerCapture(event.pointerId);
          if (event.pointerType !== 'touch') seek(event.clientY, 'pointerdown');
        }}
        onPointerMove={(event) => {
          const drag = dragging.current;
          if (!drag || event.pointerId !== drag.id) return;
          drag.moved ||= Math.abs(event.clientY - drag.y) > 6;
          if (event.pointerType !== 'touch' || drag.moved) seek(event.clientY, 'pointermove');
        }}
        onPointerUp={(event) => {
          const drag = dragging.current;
          if (!drag || event.pointerId !== drag.id) return;
          const tapped = event.pointerType === 'touch' && !drag.moved;
          if (tapped) show(); else seek(event.clientY, 'pointerup');
          dragging.current = null;
          event.currentTarget.releasePointerCapture(event.pointerId);
          if (!tapped) hideLater();
        }}
        onLostPointerCapture={() => { dragging.current = null; }}
        onPointerCancel={() => { dragging.current = null; }}
        onKeyDown={(event) => {
          keyed();
          const container = scroller.current;
          if (!container) return;
          if (event.key === 'Escape') { close(); return; }
          const steps: Record<string, number> = { ArrowUp: -80, ArrowDown: 80, PageUp: -container.clientHeight, PageDown: container.clientHeight };
          if (event.key in steps || event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            stateRef.current.scroll.pause();
            if (stateRef.current.scroll.seek && (event.key === 'Home' || event.key === 'End')) { stateRef.current.scroll.seek(event.key === 'Home' ? 0 : 1); return; }
            const top = event.key === 'Home' ? 0 : event.key === 'End' ? container.scrollHeight : container.scrollTop + steps[event.key]!;
            container.scrollTo({ top, behavior: 'instant' });
            updateProgress();
          }
        }}
        onFocus={(event) => { keyboard.current = event.currentTarget.matches(':focus-visible'); show(); }}
        onClick={(event) => { if (event.detail === 0) show(); }}
        onBlur={() => hideLater()}
      >
        <span ref={progressRef} className="outline-progress pointer-events-none absolute left-[7px] top-2 z-[1] h-7 w-[3px] rounded-[3px] bg-primary transition-all group-hover:left-1.5 group-hover:w-[5px] group-focus-visible:left-1.5 group-focus-visible:w-[5px]" aria-hidden="true" />
        {ticks.map((entry) => <span key={entry.key} className="outline-tick h-px min-h-px w-[7px] shrink bg-muted opacity-30 pointer-events-none" aria-hidden="true" />)}
      </button>
      <nav
        ref={panelRef}
        id="conversation-outline"
        className={PANEL_CLASS}
        aria-label={t('activity.outline')}
        hidden={!open || !local.length}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onPointerDown={press}
        onKeyDown={(event) => { keyed(); if (event.key === 'Escape') { toggleRef.current?.focus(); close(); } }}
      >
        <div className="outline-heading flex items-center justify-between py-1.5 pl-[34px] pr-2.5 text-[11px] text-muted-foreground">
          <span>{t('activity.outline')}</span>
          {scroll.allTurns && (
            <button type="button" data-all-turns="" className="inline-flex h-7 items-center rounded-md border-0 bg-transparent px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => { close(); scroll.allTurns?.(); }}>
              {t('reader.find')}
            </button>
          )}
          <button type="button" className="outline-close grid size-6 place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-muted hover:text-foreground" title={t('activity.closeOutline')} aria-label={t('activity.closeOutline')} onClick={() => { toggleRef.current?.focus(); close(); }}>
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
        <div ref={listRef} className="outline-list min-h-0 overflow-y-auto overscroll-contain pb-5 pl-1 pr-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {items.map((entry) => {
            const target = entry.target;
            const isActive = target ? active === target : false;
            const click = () => {
              const container = scroller.current;
              if (target && container) {
                stateRef.current.scroll.pause();
                const top = target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 16;
                container.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
                setActive(target);
                if (matchMedia('(max-width: 1199px)').matches) { toggleRef.current?.focus(); close(); }
                else requestAnimationFrame(updateProgress);
              } else if (entry.jump) {
                stateRef.current.scroll.pause();
                entry.jump();
                toggleRef.current?.focus();
                close();
              }
            };
            return (
              <button
                key={entry.key}
                type="button"
                className={entry.user ? QUESTION_CLASS : sectionClass(entry.level)}
                title={entry.label}
                aria-current={isActive ? 'location' : undefined}
                aria-label={entry.user && entry.turn ? t('activity.turn', { turn: entry.turn, label: entry.label }) : entry.label}
                onClick={click}
              >
                <span className="outline-marker w-5 flex-none text-center text-[10px] font-normal tabular-nums text-muted-foreground" aria-hidden="true">{entry.user ? String(entry.turn) : 'A'}</span>
                <span className="outline-label min-w-0 [overflow-wrap:anywhere]">{entry.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
