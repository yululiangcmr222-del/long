const messages = {
  'nav.noMatches': { 'zh-CN': '没有找到匹配的会话', en: 'No matching chats' },
  'nav.noArchived': { 'zh-CN': '暂无已归档会话', en: 'No archived chats' },
  'nav.firstChat': { 'zh-CN': '还没有会话，开始一个新任务吧', en: 'Start a new chat to get going' },
  'nav.noChats': { 'zh-CN': '暂无会话', en: 'No chats yet' },
  'chat.replyTime': { 'zh-CN': '回复时间', en: 'Reply time' },
  'chat.send': { 'zh-CN': '发送 ↑', en: 'Send ↑' },
  'chat.sendHint': { 'zh-CN': '发送消息', en: 'Send message' },
  'chat.steer': { 'zh-CN': '补充 ↑', en: 'Add ↑' },
  'chat.steerHint': { 'zh-CN': '补充消息', en: 'Add follow-up' },
  'chat.input': { 'zh-CN': '输入消息…', en: 'Type a message…' },
  'chat.keys': { 'zh-CN': 'Enter 发送，Shift + Enter 换行', en: 'Enter to send, Shift + Enter for a new line' },
  'chat.message': { 'zh-CN': '消息输入框', en: 'Message' },
  'chat.stop': { 'zh-CN': '停止生成', en: 'Stop generating' },
  'chat.welcome': { 'zh-CN': '今天，我们一起完成什么？', en: 'What shall we work on today?' },
  'chat.latest': { 'zh-CN': '↓ 回到最新消息', en: '↓ Jump to latest' },
  'chat.ready': { 'zh-CN': '就绪', en: 'Ready' },
  'chat.busy': { 'zh-CN': '生成中…', en: 'Generating…' },
  'chat.stopped': { 'zh-CN': '已停止', en: 'Stopped' },
  'nav.new': { 'zh-CN': '新会话', en: 'New chat' },
  'nav.search': { 'zh-CN': '搜索会话…', en: 'Search chats…' },
  'nav.workspaces': { 'zh-CN': '工作区', en: 'Workspaces' },
  'nav.settings': { 'zh-CN': '设置', en: 'Settings' },
  'nav.archived': { 'zh-CN': '已归档', en: 'Archived' },
  'nav.back': { 'zh-CN': '返回会话', en: 'Back to chats' },
  'nav.folder': { 'zh-CN': '选择目录', en: 'Choose folder' },
  'nav.filter': { 'zh-CN': '筛选项目…', en: 'Filter projects…' },
};

export function createLocale(storage, dictionary = messages) {
  const key = 'long.ui.locale';
  let locale = 'zh-CN';
  try { if (storage?.getItem(key) === 'en') locale = 'en'; } catch { /* Private browsing. */ }
  const listeners = new Set();
  return {
    getLocale: () => locale,
    setLocale(value) {
      if (value !== 'zh-CN' && value !== 'en') throw new RangeError('Unsupported locale');
      locale = value;
      try { storage?.setItem(key, value); } catch { /* Keep the in-memory preference. */ }
      for (const listener of listeners) listener(value);
    },
    onLocaleChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    t: id => dictionary[id]?.[locale] ?? dictionary[id]?.['zh-CN'] ?? id,
  };
}
let storage;
try { storage = globalThis.window?.localStorage; } catch { /* Storage may be blocked. */ }
export const { getLocale, setLocale, onLocaleChange, t } = createLocale(storage);
