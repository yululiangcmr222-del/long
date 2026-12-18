import { bindTranslatedText } from './tool-locale.js';
// Opt-in, memory-only diagnostics: never record message text, paths or tool arguments.
export function appendDiagnostic(events, event) {
  events.push(event);
  if (events.length > 3000) events.splice(0, events.length - 3000);
}

export function startScrollDiagnostics(container, getState) {
  if (new URLSearchParams(location.search).get('scrollDebug') !== '1') return null;
  const listeners = [];
  const listen = (target, type, fn, options) => {
    target.addEventListener(type, fn, options);
    listeners.push(() => target.removeEventListener(type, fn, options));
  };
  const events = [];
  const started = new Date().toISOString();
  const record = (type, data = {}) => appendDiagnostic(events, { t: Math.round(performance.now()), type, ...data });
  const geometry = () => {
    const last = container.lastElementChild;
    const rect = last?.getBoundingClientRect();
    return {
      top: container.scrollTop, height: container.clientHeight, contentHeight: container.scrollHeight,
      width: container.clientWidth, spacer: container.style.getPropertyValue('--turn-spacer'),
      lastTop: rect?.top, lastHeight: rect?.height, children: container.childElementCount,
      ...getState(),
    };
  };
  const sample = (type) => record(type, geometry());
  let lastSample = -Infinity;
  listen(container, 'scroll', () => {
    if (performance.now() - lastSample < 100) return;
    lastSample = performance.now();
    sample('scroll');
  }, { passive: true });
  let lastWheel = -Infinity;
  listen(container, 'wheel', (event) => {
    if (performance.now() - lastWheel < 100) return;
    lastWheel = performance.now();
    record('wheel', { deltaY: event.deltaY, deltaMode: event.deltaMode });
  }, { passive: true });
  const resize = new ResizeObserver(() => sample('resize'));
  const observe = () => {
    resize.disconnect();
    resize.observe(container);
    if (container.lastElementChild) resize.observe(container.lastElementChild);
  };
  const mutations = new MutationObserver(() => { observe(); sample('children'); });
  mutations.observe(container, { childList: true });
  let tasks;
  observe();
  if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
    tasks = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) record('longtask', { start: entry.startTime, duration: entry.duration });
    });
    tasks.observe({ type: 'longtask' });
  }
  listen(window, 'resize', () => sample('window-resize'));
  listen(document, 'visibilitychange', () => record('visibility', { hidden: document.hidden }));
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;right:16px;top:60px;z-index:1000;display:flex;gap:8px;padding:8px;background:var(--surface);border:1px solid var(--border);border-radius:8px;font-size:12px';
  const marker = document.createElement('button');
  marker.type = 'button';
  marker.className = 'button';
  bindTranslatedText(marker, 'settings.markDiagnostic');
  marker.onclick = () => {
    const viewport = container.getBoundingClientRect();
    const blocks = [];
    for (const element of container.querySelectorAll('.msg, .markdown, .table-wrap, .tool-trace, .tools, .tool, .run-activity')) {
      const rect = element.getBoundingClientRect();
      if (!rect.height || rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
      const style = getComputedStyle(element);
      blocks.push({
        kind: ['msg', 'markdown', 'table-wrap', 'tool-trace', 'tools', 'tool', 'run-activity'].find((name) => element.classList.contains(name)),
        top: rect.top, left: rect.left, width: rect.width, height: rect.height,
        clientHeight: element.clientHeight, scrollHeight: element.scrollHeight,
        overflowX: style.overflowX, overflowY: style.overflowY, maxHeight: style.maxHeight,
        display: style.display, position: style.position, transform: style.transform,
        clipPath: style.clipPath, contain: style.contain, contentVisibility: style.contentVisibility,
      });
      if (blocks.length >= 100) break;
    }
    record('user-mark', { ...geometry(), viewport: { top: viewport.top, bottom: viewport.bottom }, blocks });
    bindTranslatedText(marker, 'settings.markedDiagnostic');
  };
  const download = document.createElement('button');
  download.type = 'button';
  download.className = 'button';
  bindTranslatedText(download, 'settings.exportDiagnostic');
  download.onclick = () => {
    sample('export');
    const data = { version: 1, started, userAgent: navigator.userAgent, devicePixelRatio,
      viewport: { width: innerWidth, height: innerHeight }, events };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `long-scroll-${Date.now()}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  panel.dataset.scrollDiagnostics = 'true';
  panel.append(marker, download);
  document.body.append(panel);
  sample('start');
  return Object.assign(record, { dispose() {
    for (const remove of listeners) remove();
    tasks?.disconnect();
    mutations.disconnect();
    resize.disconnect();
    panel.remove();
  } });
}
