import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, RefObject } from 'react';

export function sidebarWidth(value: string | number, viewport: number): number {
  const width = Number(value);
  return Math.round(Math.max(220, Math.min(420, viewport * 0.4, Number.isFinite(width) && width > 0 ? width : 256)));
}

/** Pure keyboard step for the resize handle. */
export function stepSidebarWidth(key: string, width: number, viewport: number): number | undefined {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return undefined;
  const next = key === 'Home' ? 220 : key === 'End' ? 420 : width + (key === 'ArrowLeft' ? -10 : 10);
  return sidebarWidth(next, viewport);
}

function readStored(fallback = '256'): string {
  try {
    return localStorage.getItem('sidebar-width') ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStored(value: number): void {
  try {
    localStorage.setItem('sidebar-width', String(value));
  } catch {
    /* session-only width */
  }
}

export function useSidebarResize(sidebarRef: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(() => sidebarWidth(readStored(), typeof window === 'undefined' ? 1400 : window.innerWidth));
  const widthRef = useRef(width);
  const preferred = useRef(readStored());
  const drag = useRef<{ x: number; width: number } | null>(null);

  const apply = useCallback((value: string | number) => {
    const next = sidebarWidth(value, window.innerWidth);
    widthRef.current = next;
    setWidth(next);
    return next;
  }, []);

  const finish = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    document.body.classList.remove('resizing-sidebar');
    preferred.current = String(widthRef.current);
    writeStored(widthRef.current);
  }, []);

  useEffect(() => {
    apply(preferred.current);
    const onResize = () => {
      finish();
      if (window.innerWidth > 900) apply(preferred.current);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [apply, finish]);

  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.focus();
    const sidebar = sidebarRef.current;
    drag.current = { x: event.clientX, width: sidebar?.getBoundingClientRect().width ?? widthRef.current };
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing-sidebar');
  }, [sidebarRef]);

  const onPointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    if (!drag.current) return;
    apply(drag.current.width + event.clientX - drag.current.x);
  }, [apply]);

  const onDoubleClick = useCallback(() => {
    preferred.current = '256';
    apply(256);
    writeStored(256);
  }, [apply]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    const next = stepSidebarWidth(event.key, widthRef.current, window.innerWidth);
    if (next === undefined) return;
    event.preventDefault();
    preferred.current = String(next);
    apply(next);
    writeStored(next);
  }, [apply]);

  return {
    width,
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onDoubleClick,
      onKeyDown,
    },
  };
}
