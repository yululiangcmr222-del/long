import { t, getLocale } from './i18n.js';
// Keep summaries to the fields that identify an action, not entire tool inputs.
export function describeToolTarget(call) {
  const args = call.arguments ?? {};
  const oneLine = (value) => {
    if (typeof value !== 'string') return '';
    const [line, ...rest] = value.trim().split(/\r?\n/, 2);
    return line.length > 160 ? `${line.slice(0, 160)}…` : `${line.trim()}${rest.length ? ' …' : ''}`;
  };
  const path = oneLine(args.path);
  switch (call.name) {
    case 'load_skill': return oneLine(args.name);
    case 'run_js': return oneLine(args.description) || t('activity.script');
    case 'shell':
    case 'bash': return [oneLine(args.command), oneLine(args.cwd)].filter(Boolean).join(' · ');
    case 'search':
      return [oneLine(args.pattern), path || '.', oneLine(args.glob)].filter(Boolean).join(' · ');
    case 'list': return path || '.';
    case 'read':
      return path && Number.isInteger(args.offset) && args.offset > 1 ? `${path}:${args.offset}` : path;
    case 'write':
    case 'edit':
    case 'stat':
    case 'delete': return path;
    case 'move': return [oneLine(args.from), oneLine(args.to)].filter(Boolean).join(' → ');
    default: return '';
  }
}

export function describeToolWait(elapsedMs) {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return t('activity.running', { seconds });
}

export function createRunProgress(preparing = false) {
  return { phase: preparing ? 'creating' : 'waiting', phaseStartedAt: Date.now(), step: 0, pending: new Map(), returned: new Set() };
}

export function updateRunProgress(progress, event) {
  const previous = progress.phase;
  switch (event.type) {
    case 'context-status':
      progress.phase = event.status === 'start' ? 'compacting' : 'waiting';
      progress.batch = event.batch;
      progress.total = `${event.estimated ? '≈' : ''}${event.totalBatches ?? '?'}`;
      break;
    case 'step-start':
      progress.step = event.step;
      progress.phase = 'waiting';
      progress.phaseStartedAt = Date.now();
      break;
    case 'reasoning-delta': progress.phase = 'thinking'; break;
    case 'text-delta': progress.phase = 'replying'; break;
    case 'tool-call-delta': progress.phase = 'arguments'; break;
    case 'tool-call':
      if (!progress.returned.has(event.call.id)) progress.pending.set(event.call.id, event.call);
      break;
    case 'tool-result':
      progress.pending.delete(event.result.call.id);
      progress.returned.add(event.result.call.id);
      progress.phase = 'waiting';
      if (progress.pending.size === 0) progress.phaseStartedAt = Date.now();
      break;
    case 'error': progress.phase = 'error'; break;
    default: break;
  }
  if (previous !== progress.phase) progress.phaseStartedAt = Date.now();
}

export function describeRunProgress(progress, now = Date.now()) {
  const tools = [...new Set([...progress.pending.values()].map((call) => {
    const target = describeToolTarget(call);
    const preview = target.length > 56 ? `${target.slice(0, 56)}…` : target;
    const action = ['read', 'search', 'list', 'write', 'edit', 'shell', 'bash', 'run_js', 'stat', 'delete', 'move'].includes(call.name) ? t(`activity.${call.name}`) : call.name;
    return preview ? t('activity.target', { action, preview }) : action;
  }))];
  const phase = tools.length && progress.phase !== 'error'
    ? `${tools.slice(0, 2).join(getLocale() === 'en' ? '; ' : '；')}${tools.length > 2 ? t('activity.more', { count: progress.pending.size }) : ''}`
    : progress.phase === 'compacting' && progress.batch ? t('activity.batch', { batch: progress.batch, total: progress.total }) : t(`activity.${progress.phase}`);
  const waiting = !tools.length && ['waiting', 'compacting'].includes(progress.phase);
  const elapsed = Math.max(0, Math.floor((now - progress.phaseStartedAt) / 1000));
  return `${phase}${waiting ? ` · ${elapsed}s` : ''}`;
}
