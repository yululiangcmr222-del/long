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
  const diagnose = startScrollDiagnostics(container, () => ({ follow, pendingAnchor, padding, anchored: !!anchor }));
  const basePadding = parseFloat(getComputedStyle(container).paddingBottom) || 0;
  const topOf = (element) => element.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
  const contentBottom = () => {
    const last = container.lastElementChild;
    return last ? topOf(last) + last.getBoundingClientRect().height + (parseFloat(getComputedStyle(last).marginBottom) || 0) + basePadding : 0;
  };
  const paint = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (anchor && !anchor.isConnected) reset();
    const bottom = contentBottom();
    const nextPadding = anchor ? turnSpacer(topOf(anchor), bottom, container.clientHeight) : 0;
    if (nextPadding !== padding) {
      diagnose?.('spacer', { from: padding, to: nextPadding, top: container.scrollTop });
      padding = nextPadding;
      container.style.setProperty('--turn-spacer', `${padding}px`);
    }
    // Catch manual scrolling before a delayed scroll event or streaming paint overwrites it.
    if (container.scrollTop < previousTop - 1) { follow = false; pendingAnchor = false; }
    const beforeTop = container.scrollTop;
    if (pendingAnchor && anchor) {
      container.scrollTop = Math.max(0, topOf(anchor) - 16);
      pendingAnchor = false;
    } else if (follow) {
      // Keep the prompt at the top until real output fills the viewport.
      container.scrollTop = Math.max(0, anchor ? topOf(anchor) - 16 : 0, bottom - container.clientHeight);
    }
    if (container.scrollTop !== beforeTop) diagnose?.('program-scroll', { from: beforeTop, to: container.scrollTop, follow, bottom });
    previousTop = container.scrollTop;
    jump.hidden = bottom - container.scrollTop - container.clientHeight < 32;
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const reset = (following = true) => {
    diagnose?.('reset', { following });
    anchor = null;
    pendingAnchor = false;
    follow = following;
    padding = 0;
    container.style.removeProperty('--turn-spacer');
    previousTop = container.scrollTop;
  };
  container.addEventListener('scroll', () => {
    const delta = container.scrollTop - previousTop;
    if (delta < -1) { follow = false; pendingAnchor = false; }
    else if (delta > 1) {
      const gap = contentBottom() - container.scrollTop - container.clientHeight;
      // Scrolling into the prompt spacer is not a request to jump back to real content.
      follow = gap >= -1 && gap < 96;
    }
    previousTop = container.scrollTop;
    jump.hidden = contentBottom() - container.scrollTop - container.clientHeight < 32;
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
    if (event.target.closest?.('summary')) pause();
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
    pause,
    beginTurn(element) {
      anchor = element;
      follow = true;
      pendingAnchor = true;
      previousTop = container.scrollTop;
      schedule();
    },
    update: paint,
    request() { schedule(); },
    latest() { follow = true; pendingAnchor = false; previousTop = container.scrollTop; paint(); },
    reset,
  };
}
