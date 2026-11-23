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

export function createRunProgress(preparing = false) {
  return { phase: preparing ? '正在创建会话' : '正在连接', step: 0, pending: new Map(), returned: new Set() };
}

export function updateRunProgress(progress, event) {
  switch (event.type) {
    case 'step-start':
      progress.step = event.step;
      progress.phase = event.step > 1 ? '等待模型继续' : '等待模型响应';
      break;
    case 'reasoning-delta': progress.phase = '模型正在思考'; break;
    case 'text-delta': progress.phase = '正在生成回复'; break;
    case 'tool-call':
      if (!progress.returned.has(event.call.id)) progress.pending.set(event.call.id, event.call);
      break;
    case 'tool-result':
      progress.pending.delete(event.result.call.id);
      progress.returned.add(event.result.call.id);
      progress.phase = '工具已返回，等待下一步';
      break;
    case 'error': progress.phase = '运行出错'; break;
    default: break;
  }
}

export function describeRunProgress(progress) {
  const tools = [...new Set([...progress.pending.values()].map((call) => {
    const target = describeToolTarget(call);
    const preview = target.length > 56 ? `${target.slice(0, 56)}…` : target;
    return preview ? `${call.name} ${preview}` : call.name;
  }))];
  const phase = tools.length && progress.phase !== '运行出错'
    ? `等待工具返回：${tools.slice(0, 2).join('、')}${tools.length > 2 ? ' 等' : ''}`
    : progress.phase;
  return [progress.step > 0 ? `第 ${progress.step} 轮` : '', phase,
    progress.returned.size > 0 ? `${progress.returned.size} 个工具调用已返回` : ''].filter(Boolean).join(' · ');
}
