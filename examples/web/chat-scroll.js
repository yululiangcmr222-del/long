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
      padding = nextPadding;
      container.style.paddingBottom = `${basePadding + padding}px`;
    }
    // Catch manual scrolling before a delayed scroll event or streaming paint overwrites it.
    if (container.scrollTop < previousTop - 1) { follow = false; pendingAnchor = false; }
    if (pendingAnchor && anchor) {
      container.scrollTop = Math.max(0, topOf(anchor) - 16);
      pendingAnchor = false;
    } else if (follow) {
      // Ignore the artificial blank area when following the latest output.
      container.scrollTop = Math.max(0, bottom - container.clientHeight);
    }
    previousTop = container.scrollTop;
    jump.hidden = follow && bottom - container.scrollTop - container.clientHeight < 32;
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const reset = () => {
    anchor = null;
    pendingAnchor = false;
    follow = true;
    padding = 0;
    container.style.paddingBottom = '';
    previousTop = container.scrollTop;
  };
  container.addEventListener('scroll', () => {
    const delta = container.scrollTop - previousTop;
    if (delta < -1) { follow = false; pendingAnchor = false; }
    previousTop = container.scrollTop;
    jump.hidden = follow && contentBottom() - container.scrollTop - container.clientHeight < 32;
  }, { passive: true });
  // Scroll events also come from layout changes. Only latest() resumes following.
  const pause = () => { follow = false; pendingAnchor = false; schedule(); };
  container.addEventListener('wheel', (event) => {
    pendingAnchor = false;
    if (event.deltaY < 0) pause();
  }, { passive: true });
  container.addEventListener('touchmove', pause, { passive: true });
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
    beginTurn(element) {
      anchor = element;
      follow = false;
      pendingAnchor = true;
      previousTop = container.scrollTop;
      schedule();
    },
    update: paint,
    request(force = false) {
      if (force && !anchor) follow = true;
      schedule();
    },
    latest() { follow = true; pendingAnchor = false; previousTop = container.scrollTop; paint(); },
    reset,
  };
}
