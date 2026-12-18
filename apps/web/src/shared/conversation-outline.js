import { t, onLocaleChange } from '@long/shared/i18n';
export function outlineLabel(text, limit = 64) {
  // shortcut: heuristic redaction only; review screenshots before sharing them.
  const label = text
    .replace(/https?:\/\/[^\s<>]+/gi, t('settings.redactedLink'))
    .replace(/\bBearer\s+\S+/gi, t('settings.redactedToken'))
    .replace(/((?:\b(?:password|passwd|token|api[_-]?key|secret)\b|密码|令牌)\s*[:=：]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;，；]+)/gi, (_match, prefix) => prefix + t('settings.redactedSecret'))
    .replace(/[A-Za-z0-9_+/=-]{24,}(?:\.[A-Za-z0-9_+/=-]+)*/g, t('settings.redactedId'))
    .replace(/\s+/g, ' ').trim();
  return label.length > limit ? `${label.slice(0, limit)}…` : label;
}

export function railScrollTop(pointerY, top, height, scrollHeight, clientHeight) {
  const travel = Math.max(0, height - 44);
  const ratio = travel > 0 ? Math.max(0, Math.min(1, (pointerY - top - 22) / travel)) : 0;
  return ratio * Math.max(0, scrollHeight - clientHeight);
}

export function currentOutlineIndex(entries, top) {
  let low = 0, high = entries.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (entries[mid].target.getBoundingClientRect().top <= top) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}

export function createConversationOutline(container, scroll) {
  const main = container.parentElement;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'button ghost outline-toggle';
  toggle.setAttribute('aria-controls', 'conversation-outline');
  toggle.title = t('activity.outlineHint');
  main.append(toggle);
  const railHint = document.createElement('div');
  railHint.id = 'outline-rail-hint';
  railHint.className = 'outline-rail-hint';
  railHint.textContent = t('activity.rail');
  toggle.setAttribute('aria-describedby', railHint.id);
  main.append(railHint);
  // Keep the hover rail clear of native and overlay scrollbars.
  const positionRail = () => {
    const gutter = Math.max(16, container.offsetWidth - container.clientWidth);
    toggle.style.right = `${gutter}px`;
    toggle.style.top = `${container.offsetTop}px`;
    toggle.style.bottom = 'auto';
    toggle.style.height = `${container.clientHeight}px`;
    panel.style.right = `${gutter + 18}px`;
    railHint.style.right = `${gutter + 24}px`;
    railHint.style.top = `${container.offsetTop + 8}px`;
  };
  const panel = document.createElement('nav');
  panel.id = 'conversation-outline';
  panel.setAttribute('aria-label', t('activity.outline'));
  const heading = document.createElement('div');
  heading.className = 'outline-heading';
  const title = document.createElement('span');
  title.textContent = t('activity.outline');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'button ghost outline-close';
  close.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
  close.title = t('activity.closeOutline');
  close.setAttribute('aria-label', close.title);
  const allTurns = scroll.allTurns && document.createElement('button');
  if (allTurns) {
    allTurns.type = 'button';
    allTurns.className = 'button ghost';
    allTurns.dataset.allTurns = '';
    allTurns.textContent = t('reader.find');
    allTurns.addEventListener('click', () => { cancelClose(); open = false; display(); scroll.allTurns(); });
    heading.append(title, allTurns, close);
  } else heading.append(title, close);
  const list = document.createElement('div');
  list.className = 'outline-list';
  panel.append(heading, list);
  main.append(panel);
  const progress = document.createElement('span');
  progress.className = 'outline-progress';
  progress.setAttribute('aria-hidden', 'true');
  const updateProgress = () => {
    const range = container.scrollHeight - container.clientHeight;
    let ratio = range > 0 ? Math.max(0, Math.min(1, container.scrollTop / range)) : 0;
    if (scroll.total > 1) {
      const pages=container.querySelectorAll('.reader-page');
      if(pages.length){
        const start=scroll.total-1-Number(pages[0].dataset.page);
        ratio=(start+ratio*pages.length)/scroll.total;
        progress.dataset.global='true';
        progress.dataset.ratio=String(ratio);
      }
    }
    const offset = ratio * Math.max(0, container.clientHeight - 44);
    if (open && entries.length) setActive(entries[currentOutlineIndex(entries, container.getBoundingClientRect().top + 24)].target);
    progress.style.transform = `translateY(${offset}px)`;
  };
  let progressFrame = 0;
  const onScroll = () => {
    if (!progressFrame) progressFrame = requestAnimationFrame(() => { progressFrame = 0; updateProgress(); });
  };
  container.addEventListener('scroll', onScroll, { passive: true });
  const resize = new ResizeObserver(() => { positionRail(); updateProgress(); });
  resize.observe(container);
  positionRail();
  let open = false;
  let closeTimer = 0;
  let entries = [];
  let active = null;
  const revealActive = () => {
    if (panel.hidden) return;
    const button = entries.find((entry) => entry.target === active)?.button;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (rect.top < viewport.top) list.scrollTop += rect.top - viewport.top;
    else if (rect.bottom > viewport.bottom) list.scrollTop += rect.bottom - viewport.bottom;
  };
  const setActive = (target) => {
    const changed = active !== target;
    if (!changed) return;
    active = target;
    for (const entry of entries) {
      if (entry.target === target) entry.button.setAttribute('aria-current', 'location');
      else entry.button.removeAttribute('aria-current');
    }
    if (changed) revealActive();
  };
  let keyboard = false;
  let hovered = false;
  const display = () => {
    const available = entries.length > 0;
    toggle.hidden = !available;
    panel.hidden = !available || !open;
    toggle.setAttribute('aria-expanded', String(available && open));
    const label = t('activity.outlineLabel');
    toggle.setAttribute('aria-label', label);
    toggle.title = t('activity.outlineTitle');
  };
  const cancelClose = () => { clearTimeout(closeTimer); closeTimer = 0; };
  // Keep geometry and scroll tracking scoped to mounted messages. Other turns
  // are navigation buttons only, never synthetic scroll targets.
  const remote = new Map();
  let cursor = -1, request, more, prefix = 0;
  const placeTurns = () => {
    if (!remote.size) return;
    const local = new Map(entries.filter(e=>e.user).map(e=>[Number(e.target.closest('[data-index]')?.dataset.index), e.button]));
    const first = local.keys().next().value;
    const before = document.createDocumentFragment();
    const after = document.createDocumentFragment();
    let turn = 0;
    const loaded=new Set(Array.from(container.querySelectorAll('[data-indices]')).flatMap(el=>el.dataset.indices.split(' ').map(Number)));
    for (const {index,button,level} of remote.values()) {
      if(level){
        if(loaded.has(index))button.remove();
        else (index < first ? before : after).append(button);
        continue;
      }
      const mounted = local.get(index);
      const row = mounted ?? button;
      row.querySelector('.outline-marker').textContent = String(++turn);
      row.setAttribute('aria-label',t('activity.turn',{turn,label:row.title}));
      if (mounted) button.remove();
      else (index < first ? before : after).append(button);
    }
    prefix = before.childElementCount;
    list.prepend(before);
    list.append(after);
    if (more) list.append(more);
    revealActive();
  };
  const loadTurns = async () => {
    if (!scroll.turns || request || cursor === undefined) return;
    request = new AbortController();
    try {
      const {items,next} = await scroll.turns(request.signal,cursor);
      if (request.signal.aborted) return;
      for (const item of items) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = item.level ? `outline-section outline-h${item.level}` : 'outline-question';
        button.innerHTML = '<span class="outline-marker" aria-hidden="true"></span><span class="outline-label"></span>';
        button.title = outlineLabel(item.label);
        button.lastElementChild.textContent = button.title;
        button.onclick = () => { scroll.pause(); item.jump(); toggle.focus(); cancelClose(); open=false; display(); };
        if(item.level)button.firstElementChild.textContent='A';
        remote.set(remote.size,{index:item.index,level:item.level,button});
      }
      cursor = next;
      more?.remove();
      more = undefined;
      if (next !== undefined) {
        more = document.createElement('button');
        more.type = 'button'; more.textContent = '…'; more.onclick = loadTurns;
      }
      placeTurns();
    } catch (error) {
      if (!request.signal.aborted) allTurns.title = t('reader.failed');
    } finally { request = undefined; }
  };
  let dirty = false;
  const show = () => {
    cancelClose();
    if (dirty) rebuild();
    if (open) return;
    open = true;
    if (!remote.size) void loadTurns();
    display();
    const previous = active;
    updateProgress();
    if (active === previous) revealActive();
  };
  const hideLater = () => {
    cancelClose();
    closeTimer = setTimeout(() => {
      if (dragging !== null || hovered || (keyboard && (panel.contains(document.activeElement) || document.activeElement === toggle))) return;
      open = false;
      display();
    }, 180);
  };
  for (const element of [toggle, panel]) {
    element.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') { hovered = true; show(); } });
    element.addEventListener('pointerleave', () => { hovered = false; hideLater(); });
    element.addEventListener('pointerdown', () => { keyboard = false; });
    element.addEventListener('keydown', () => { keyboard = true; });
    element.addEventListener('focusout', hideLater);
  }
  toggle.addEventListener('focus', () => { keyboard = toggle.matches(':focus-visible'); show(); });
  toggle.addEventListener('click', (event) => { if (event.detail === 0) show(); });
  let dragging = null;
  let startY = 0;
  let moved = false;
  const seek = (event) => {
    const rect = toggle.getBoundingClientRect();
    scroll.pause();
    if(scroll.seek){
      const ratio=railScrollTop(event.clientY,rect.top,rect.height,1,0);
      progress.style.transform=`translateY(${ratio*Math.max(0,container.clientHeight-44)}px)`;
      if(event.type==='pointerup')scroll.seek(ratio);
      return;
    }
    container.scrollTo({
      top: railScrollTop(event.clientY, rect.top, rect.height, container.scrollHeight, container.clientHeight),
      behavior: 'instant',
    });
    updateProgress();
  };
  toggle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    dragging = event.pointerId;
    startY = event.clientY;
    moved = false;
    toggle.setPointerCapture(event.pointerId);
    if (event.pointerType !== 'touch') seek(event);
  });
  toggle.addEventListener('pointermove', (event) => {
    if (event.pointerId !== dragging) return;
    moved ||= Math.abs(event.clientY - startY) > 6;
    if (event.pointerType !== 'touch' || moved) seek(event);
  });
  toggle.addEventListener('pointerup', (event) => {
    if (event.pointerId !== dragging) return;
    const tapped = event.pointerType === 'touch' && !moved;
    if (tapped) show();
    else seek(event);
    dragging = null;
    toggle.releasePointerCapture(event.pointerId);
    if (!tapped) hideLater();
  });
  toggle.addEventListener('lostpointercapture', () => { dragging = null; });
  toggle.addEventListener('pointercancel', () => { dragging = null; });
  toggle.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { cancelClose(); open = false; display(); }
    const steps = { ArrowUp: -80, ArrowDown: 80, PageUp: -container.clientHeight, PageDown: container.clientHeight };
    if (event.key in steps || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      scroll.pause();
      if(scroll.seek && (event.key==='Home'||event.key==='End')){scroll.seek(event.key==='Home'?0:1);return;}
      const top = event.key === 'Home' ? 0 : event.key === 'End' ? container.scrollHeight : container.scrollTop + steps[event.key];
      container.scrollTo({ top, behavior: 'instant' });
      updateProgress();
    }
  });
  close.addEventListener('click', () => { toggle.focus(); cancelClose(); open = false; display(); });
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { toggle.focus(); cancelClose(); open = false; display(); }
  });
  const rebuild = () => {
    dirty = false;
    updateProgress();
    const targets = [...container.querySelectorAll('.msg.user .bubble, .msg.assistant > .markdown h1, .msg.assistant > .markdown h2, .msg.assistant > .markdown h3, .msg.assistant > .markdown:not(:has(h1, h2, h3))')];
    const next = targets.map((target) => ({ target, label: outlineLabel(target.textContent), user: target.matches('.bubble') })).filter((item) => item.label);
    if (next.length === entries.length && next.every((item, i) => item.target === entries[i].target && item.label === entries[i].label)) return;
    const users = entries.filter(entry=>entry.user);
    const questions = next.filter(entry=>entry.user);
    const changedUsers = users.length !== questions.length || questions.some((entry,i)=>users[i].target !== entry.target || users[i].label !== entry.label);
    const previous = new Map(entries.map((entry) => [entry.target, entry]));
    let turn = 0;
    entries = next.map((item) => {
      if (item.user) turn++;
      const existing = previous.get(item.target);
      if (existing) {
        if (!changedUsers && existing.label === item.label) { previous.delete(item.target); return existing; }
        existing.label = item.label;
        existing.button.querySelector('.outline-label').textContent = item.label;
        existing.button.querySelector('.outline-marker').textContent = item.user ? String(turn) : 'A';
        existing.button.title = item.label;
        existing.button.setAttribute('aria-label', item.user ? t('activity.turn', { turn, label: item.label }) : item.label);
        previous.delete(item.target);
        return existing;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = item.user ? 'outline-question' : `outline-section outline-${item.target.tagName.toLowerCase()}`;
      const marker = document.createElement('span');
      marker.className = 'outline-marker';
      marker.textContent = item.user ? String(turn) : 'A';
      marker.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'outline-label';
      label.textContent = item.label;
      button.append(marker, label);
      button.title = item.label;
      button.setAttribute('aria-label', item.user ? t('activity.turn', { turn, label: item.label }) : item.label);
      button.addEventListener('click', () => {
        scroll.pause();
        const top = item.target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 16;
        container.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
        setActive(item.target);
        if (matchMedia('(max-width: 1199px)').matches) { toggle.focus(); cancelClose(); open = false; display(); }
      });
      return { ...item, button };
    });
    for (const entry of previous.values()) entry.button.remove();
    entries.forEach((entry, index) => {
      const at = index + prefix;
      if (list.children[at] !== entry.button) list.insertBefore(entry.button, list.children[at] || null);
    });
    if (changedUsers) placeTurns();
    toggle.replaceChildren(progress, ...entries.filter((entry) => entry.user).slice(0, 40).map(() => {
      const tick = document.createElement('span');
      tick.className = 'outline-tick';
      tick.setAttribute('aria-hidden', 'true');
      return tick;
    }));
    updateProgress();

    setActive(entries.some((entry) => entry.target === active) ? active : null);
    display();
  };
  let timer = 0;
  // Coalesce streaming mutations; never scan the conversation on wheel events.
  const mutations = new MutationObserver((records) => {
    // The closed rail only needs new rows and user ticks, not each token or tool status.
    if (!open && entries.length && records?.length && records.every(({target}) => {
      const element = target.nodeType === 3 ? target.parentElement : target;
      return element?.closest?.('.msg.assistant > .markdown, .tool-trace, .run-activity, .assistant-head, .message-footer');
    })) {
      dirty = true;
      onScroll();
      return;
    }
    if (!timer) timer = setTimeout(() => { timer = 0; rebuild(); }, 400);
  });
  mutations.observe(container, { childList: true, subtree: true, characterData: true });
  const unsubscribe = onLocaleChange(() => {
    railHint.textContent = t('activity.rail');
    panel.setAttribute('aria-label', t('activity.outline'));
    title.textContent = t('activity.outline');
    if (allTurns) allTurns.textContent = t('reader.find');
    close.title = t('activity.closeOutline');
    close.setAttribute('aria-label', close.title);
    rebuild();
    display();
  });
  rebuild();
  display();
  return () => {
    request?.abort();
    unsubscribe();
    resize.disconnect();
    mutations.disconnect();
    container.removeEventListener('scroll', onScroll);
    cancelAnimationFrame(progressFrame);
    clearTimeout(timer);
    cancelClose();
    toggle.remove();
    panel.remove();
    railHint.remove();
  };
}
