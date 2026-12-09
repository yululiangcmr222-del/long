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
    case 'run_js': return oneLine(args.description) || 'JavaScript 脚本';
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
  return `执行中 · ${seconds}s`;
}

export function createRunProgress(preparing = false) {
  return { phase: preparing ? '正在创建会话' : '等待模型响应', phaseStartedAt: Date.now(), step: 0, pending: new Map(), returned: new Set() };
}

export function updateRunProgress(progress, event) {
  const previous = progress.phase;
  switch (event.type) {
    case 'context-status':
      progress.phase = event.status === 'start' ? `压缩中${event.batch ? ` · ${event.batch}/${event.estimated ? '≈' : ''}${event.totalBatches ?? '?'} 批` : ''}` : '等待模型响应';
      break;
    case 'step-start':
      progress.step = event.step;
      progress.phase = '等待模型响应';
      progress.phaseStartedAt = Date.now();
      break;
    case 'reasoning-delta': progress.phase = '模型正在思考'; break;
    case 'text-delta': progress.phase = '正在生成回复'; break;
    case 'tool-call-delta': progress.phase = '正在生成工具参数'; break;
    case 'tool-call':
      if (!progress.returned.has(event.call.id)) progress.pending.set(event.call.id, event.call);
      break;
    case 'tool-result':
      progress.pending.delete(event.result.call.id);
      progress.returned.add(event.result.call.id);
      progress.phase = '等待模型响应';
      if (progress.pending.size === 0) progress.phaseStartedAt = Date.now();
      break;
    case 'error': progress.phase = '运行出错'; break;
    default: break;
  }
  if (previous !== progress.phase) progress.phaseStartedAt = Date.now();
}

export function describeRunProgress(progress, now = Date.now()) {
  const tools = [...new Set([...progress.pending.values()].map((call) => {
    const target = describeToolTarget(call);
    const preview = target.length > 56 ? `${target.slice(0, 56)}…` : target;
    const action = { read: '读取文件', search: '搜索代码', list: '查看目录', write: '写入文件', edit: '修改文件', shell: '执行命令', bash: '执行命令', run_js: '执行脚本', stat: '检查文件', delete: '删除文件', move: '移动文件' }[call.name] ?? call.name;
    return preview ? `${action}：${preview}` : action;
  }))];
  const phase = tools.length && progress.phase !== '运行出错'
    ? `${tools.slice(0, 2).join('；')}${tools.length > 2 ? ` 等 ${progress.pending.size} 项` : ''}`
    : progress.phase;
  const waiting = !tools.length && (progress.phase === '等待模型响应' || progress.phase.startsWith('压缩中'));
  const elapsed = Math.max(0, Math.floor((now - progress.phaseStartedAt) / 1000));
  return `${phase}${waiting ? ` · ${elapsed}s` : ''}`;
}
