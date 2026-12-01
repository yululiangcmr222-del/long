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
    if (pendingAnchor && anchor) {
      container.scrollTop = Math.max(0, topOf(anchor) - 16);
      pendingAnchor = false;
    } else if (follow) {
      // Ignore the artificial blank area when following the latest output.
      container.scrollTop = Math.max(0, bottom - container.clientHeight);
    }
    previousTop = container.scrollTop;
    jump.hidden = bottom - container.scrollTop - container.clientHeight < 32;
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
  };
  container.addEventListener('scroll', () => {
    const delta = container.scrollTop - previousTop;
    if (delta < -1) { follow = false; pendingAnchor = false; }
    else if (delta > 1 && contentBottom() - container.scrollTop - container.clientHeight < 32) follow = true;
    previousTop = container.scrollTop;
    jump.hidden = contentBottom() - container.scrollTop - container.clientHeight < 32;
  }, { passive: true });
  // Explicit gestures also cancel a pending anchor before its next paint.
  container.addEventListener('wheel', (event) => {
    if (event.deltaY < 0) { follow = false; pendingAnchor = false; }
  }, { passive: true });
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
      schedule();
    },
    update: paint,
    request(force = false) {
      if (force && !anchor) follow = true;
      schedule();
    },
    latest() { follow = true; pendingAnchor = false; paint(); },
    reset,
  };
}
