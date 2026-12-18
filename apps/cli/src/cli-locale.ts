import { loadEnvFile } from '@long/host/env';
import en from '@long/shared/locales/en.js';
import zh from '@long/shared/locales/zh-CN.js';
import { createLocale } from '@long/shared/i18n';

const labels = {
  usage: ['用法：{{command}}', 'Usage: {{command}}'], interactiveHelp: ['不提供提示词时，将启动交互式 Long。', 'No prompt: start interactive Long.'],
  invalidPort: ['PORT 无效', 'Invalid PORT'], unavailable: ['工作区不可用', 'Workspace unavailable'], workspacePath: ['工作区：{{path}}', 'Workspace: {{path}}'], sessionId: ['会话：{{id}}', 'Session: {{id}}'], lastReply: ['上次回复：{{text}}', 'Last reply: {{text}}'],
  cancelled: ['已取消', 'Cancelled'], missingStream: ['未收到对话流', 'Missing chat stream'], runCancelled: ['运行已取消', 'Run cancelled'], incomplete: ['数据流在运行完成前中断；请先检查会话再重试。', 'Stream ended before completion; inspect the session before retrying.'],
  toolLine: ['[工具] {{text}}', '[tool] {{text}}'], resultLine: ['[结果] {{text}}', '[result] {{text}}'], newChat: ['已开始新对话。', 'New conversation.'], currentModel: ['当前模型：{{model}}', 'Current: {{model}}'], unknownModel: ['未知模型：{{model}}', 'Unknown model: {{model}}'], selectedModel: ['模型：{{model}}', 'Model: {{model}}'],
  status: ['查看当前运行配置', 'Show current configuration'], sessions: ['恢复项目会话', 'Resume a project chat'],
  model: ['切换模型', 'Switch model'], history: ['回看当前对话', 'View chat history'],
  new: ['开始新对话', 'Start a chat'], exit: ['退出 Long', 'Exit Long'],
  working: ['Long 正在处理任务 · Ctrl+C 中断', 'Long is working · Ctrl+C to interrupt'],
  failed: ['错误', 'Failed'], done: ['完成', 'Done'], elapsed: ['本轮结束 · {{seconds}} s', 'Turn finished · {{seconds}} s'],
  summary: ['项目  {{path}}\n模型  {{model}} · {{mode}}\n工具  {{tools}}（无需逐次审批）', 'Project  {{path}}\nModel  {{model}} · {{mode}}\nTools  {{tools}} (no per-call approval)'],
  workspace: ['当前工作区', 'Current workspace'], placeholder: ['描述任务 · / 命令菜单', 'Describe a task · / commands'],
  actions: ['会话操作', 'Chat actions'], empty: ['暂无对话记录', 'No messages yet'], chooseModel: ['选择模型', 'Select model'],
  emptySessions: ['暂无历史会话', 'No previous chats'], resume: ['恢复会话', 'Resume chat'], exited: ['已退出 Long', 'Exited Long'],
  input: ['输入任务，或 / 打开命令菜单', 'Enter a task, or / for commands'], running: ['正在运行…', 'Running…'],
  keys: ['↑↓ 历史 / 选择 · Esc 中断 · Ctrl+O 工具详情 · Ctrl+C 退出', '↑↓ history / select · Esc interrupt · Ctrl+O tool details · Ctrl+C exit'],
  describe: ['描述任务，直接开始', 'Describe a task to begin'], menu: ['/ 模型与会话', '/ models and chats'], trust: ['仅在信任的项目运行', 'Run only in trusted projects'],
} as const;
const resource = (index: 0 | 1) => Object.fromEntries(Object.entries(labels).map(([key, pair]) => [key, pair[index]]));
// Initialize before menu/banner imports capture translated strings.
loadEnvFile();
const locale = createLocale(undefined, { en: { ...en, ...resource(1) }, 'zh-CN': { ...zh, ...resource(0) } });
locale.setLocale(/^en(?:$|[-_.])/i.test(process.env['LONG_LOCALE'] ?? process.env['LC_ALL'] ?? process.env['LANG'] ?? '') ? 'en' : 'zh-CN');
export const cliText = (key: keyof typeof labels, options = {}) => String(locale.t(key, options));
export const cliLanguage = locale.getLocale();
export const cliTranslate = locale.t;
