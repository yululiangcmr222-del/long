export function sidebarWidth(value, viewport) {
  const width = Number(value);
  return Math.round(Math.max(220, Math.min(420, viewport * 0.4, Number.isFinite(width) && width > 0 ? width : 232)));
}

export function initSidebarResize(sidebar, storage) {
  const handle = document.getElementById('sidebar-resize');
  let preferredWidth = storage.get('sidebar-width', '232');
  let width;
  let drag = null;
  const apply = (value) => {
    width = sidebarWidth(value, window.innerWidth);
    sidebar.style.setProperty('--sidebar-width', `${width}px`);
    handle.setAttribute('aria-valuenow', String(width));
    handle.setAttribute('aria-valuemax', String(Math.floor(Math.min(420, window.innerWidth * 0.4))));
  };
  const finish = () => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove('resizing-sidebar');
    preferredWidth = width;
    storage.set('sidebar-width', String(preferredWidth));
  };
  apply(preferredWidth);
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.focus();
    drag = { x: event.clientX, width: sidebar.getBoundingClientRect().width };
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing-sidebar');
  });
  handle.addEventListener('pointermove', (event) => {
    if (drag) apply(drag.width + event.clientX - drag.x);
  });
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  handle.addEventListener('lostpointercapture', finish);
  handle.addEventListener('dblclick', () => {
    preferredWidth = 232;
    apply(preferredWidth);
    storage.set('sidebar-width', String(preferredWidth));
  });
  handle.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    apply(event.key === 'Home' ? 220 : event.key === 'End' ? 420 : width + (event.key === 'ArrowLeft' ? -10 : 10));
    preferredWidth = width;
    storage.set('sidebar-width', String(preferredWidth));
  });
  const resize = () => {
    finish();
    if (window.innerWidth > 900) apply(preferredWidth);
  };
  window.addEventListener('resize', resize);
  return () => {
    finish();
    window.removeEventListener('resize', resize);
  };
}
