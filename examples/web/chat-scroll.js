import { startScrollDiagnostics } from './scroll-diagnostics.js';

export function turnSpacer(anchorTop, contentBottom, viewportHeight) {
  return Math.max(0, Math.ceil(Math.max(0, anchorTop - 16) + viewportHeight - contentBottom));
}

export function createChatScroll(container, jump) {
  let anchor = null;
  let follow = true;
  let pendingAnchor = false;
  let previousTop = container.scrollTop;
  let frame = 0;
  let padding = 0;
  let pendingRestore = null;
  let restoreTop = 0;
  const diagnose = startScrollDiagnostics(container, () => ({ follow, pendingAnchor, padding, anchored: !!anchor }));
  const basePadding = parseFloat(getComputedStyle(container).paddingBottom) || 0;
  const detailKey = detail => detail.dataset.callId !== undefined
    ? `tool:${detail.dataset.callId}`
    : [...detail.classList].find(name => ['reasoning', 'tool-trace', 'file-changes'].includes(name));
  const topOf = (element) => element.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
  const contentBottom = () => {
    const last = container.lastElementChild;
    if (!last) return 0;
    const rect = last.getBoundingClientRect();
    return rect.top + rect.height - container.getBoundingClientRect().top + container.scrollTop
      + (parseFloat(getComputedStyle(last).marginBottom) || 0) + basePadding;
  };
  const updateJump = (bottom) => {
    const promptPadding = restoreTop > 0 && anchor ? turnSpacer(topOf(anchor), bottom, container.clientHeight) : 0;
    const hasRestoreSpace = restoreTop > 0 && restoreTop + container.clientHeight - bottom > promptPadding;
    jump.hidden = !hasRestoreSpace && bottom - container.scrollTop - container.clientHeight < 32;
  };
  const paint = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (anchor && !anchor.isConnected) reset();
    // Check before changing the spacer: our own layout shrink can clamp scrollTop.
    if (container.scrollTop < previousTop - 1) { follow = false; pendingAnchor = false; }
    const bottom = contentBottom();
    if (pendingRestore?.summary.isConnected) restoreTop = Math.max(0, topOf(pendingRestore.summary) - pendingRestore.top);
    const nextPadding = Math.max(
      anchor ? turnSpacer(topOf(anchor), bottom, container.clientHeight) : 0,
      // Keep enough scroll range after collapse; latest/reset/new turn releases it.
      restoreTop ? Math.max(0, Math.ceil(restoreTop + container.clientHeight - bottom)) : 0,
    );
    if (nextPadding !== padding) {
      diagnose?.('spacer', { from: padding, to: nextPadding, top: container.scrollTop });
      padding = nextPadding;
      container.style.setProperty('--turn-spacer', `${padding}px`);
    }
    const beforeTop = container.scrollTop;
    if (pendingRestore) {
      const { summary, top } = pendingRestore;
      pendingRestore = null;
      if (summary.isConnected) container.scrollTop = Math.max(0, topOf(summary) - top);
      follow = false;
      pendingAnchor = false;
    } else if (pendingAnchor && anchor) {
      container.scrollTop = Math.max(0, topOf(anchor) - 16);
      pendingAnchor = false;
    } else if (follow) {
      // Keep the prompt at the top until real output fills the viewport.
      container.scrollTop = Math.max(0, anchor ? topOf(anchor) - 16 : 0, bottom - container.clientHeight);
    }
    if (container.scrollTop !== beforeTop) diagnose?.('program-scroll', { from: beforeTop, to: container.scrollTop, follow, bottom });
    previousTop = container.scrollTop;
    updateJump(bottom);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const reset = (following = true) => {
    diagnose?.('reset', { following });
    anchor = null;
    pendingRestore = null;
    restoreTop = 0;
    pendingAnchor = false;
    follow = following;
    padding = 0;
    container.style.removeProperty('--turn-spacer');
    previousTop = container.scrollTop;
  };
  container.addEventListener('scroll', () => {
    const delta = container.scrollTop - previousTop;
    const bottom = contentBottom();
    if (delta < -1) { follow = false; pendingAnchor = false; }
    else if (delta > 1) {
      const gap = bottom - container.scrollTop - container.clientHeight;
      // Scrolling into the prompt spacer is not a request to jump back to real content.
      follow = gap >= -1 && gap < 96;
    }
    previousTop = container.scrollTop;
    updateJump(bottom);
  }, { passive: true });
  // Rendering never resumes following; navigation or scrolling down to the tail can.
  const pause = () => { follow = false; pendingAnchor = false; schedule(); };
  container.addEventListener('wheel', (event) => {
    pendingAnchor = false;
    if (event.deltaY < 0) pause();
  }, { passive: true });
  container.addEventListener('touchmove', pause, { passive: true });
  // Pause before the native details toggle changes layout (also covers keyboard activation).
  container.addEventListener('click', (event) => {
    const summary = event.target.closest?.('summary');
    if (!summary) return;
    pause();
    const details = summary.parentElement;
    if (details.open) {
      pendingRestore = { summary, top: summary.getBoundingClientRect().top - container.getBoundingClientRect().top };
    }
  }, { capture: true });
  container.addEventListener('pointerdown', (event) => {
    const rect = container.getBoundingClientRect();
    const left = rect.left + container.clientLeft;
    if (event.target === container && (event.clientX < left || event.clientX >= left + container.clientWidth)) pause();
  }, { passive: true });
  container.addEventListener('keydown', (event) => {
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) pause();
  });
  const resize = new ResizeObserver(schedule);
  const observe = () => {
    resize.disconnect();
    resize.observe(container);
    for (const child of container.children) resize.observe(child);
    schedule();
  };
  new MutationObserver(observe).observe(container, { childList: true });
  observe();
  return {
    get following() { return follow; },
    captureReading() {
      const children = [...container.children].filter(child => child.matches('.msg'));
      const index = children.findIndex(child => child.getBoundingClientRect().bottom > container.getBoundingClientRect().top);
      return {
        top: container.scrollTop,
        index,
        offset: index < 0 ? 0 : topOf(children[index]) - container.scrollTop,
        details: children.map(child => new Map([...child.querySelectorAll('details')]
          .filter(detail => detailKey(detail) !== undefined)
          .map(detail => [detailKey(detail), detail.open]))),
      };
    },
    restoreReading(snapshot, following = false) {
      const children = [...container.children].filter(child => child.matches('.msg'));
      children.forEach((child, index) => {
        [...child.querySelectorAll('details')].forEach(detail => {
          const open = snapshot.details[index]?.get(detailKey(detail));
          if (open !== undefined) detail.open = open;
        });
      });
      if (following) {
        restoreTop = 0;
        pendingRestore = null;
        pendingAnchor = false;
        follow = true;
        previousTop = container.scrollTop;
        paint();
        return;
      }
      const child = children[snapshot.index];
      restoreTop = Math.max(0, child ? topOf(child) - snapshot.offset : snapshot.top);
      follow = false;
      pendingAnchor = false;
      paint();
      container.scrollTop = restoreTop;
      previousTop = container.scrollTop;
      updateJump(contentBottom());
    },
    pause,
    beginTurn(element) {
      restoreTop = 0;
      pendingRestore = null;
      anchor = element;
      follow = true;
      pendingAnchor = true;
      previousTop = container.scrollTop;
      schedule();
    },
    update: paint,
    request() { schedule(); },
    latest() { restoreTop = 0; pendingRestore = null; follow = true; pendingAnchor = false; previousTop = container.scrollTop; paint(); },
    reset,
  };
}
