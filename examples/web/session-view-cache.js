// History only: execution and safety state must always come from the server.
const views = new Map();
const maxBytes = 8 * 1024 * 1024;
const ttlMs = 10 * 60_000;
let bytes = 0;

export function deleteSessionView(id) {
  const entry = views.get(id);
  if (entry) bytes -= entry.bytes;
  views.delete(id);
}

export function getSessionView(id) {
  const entry = views.get(id);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > ttlMs) {
    deleteSessionView(id);
    return null;
  }
  views.delete(id);
  views.set(id, entry);
  return entry.view;
}

export function saveSessionView(id, data) {
  deleteSessionView(id);
  if (!data.historyRevision || data.activeRun || data.blockedRun) return;
  const view = { revision: data.historyRevision, messages: data.messages ?? [], runs: data.runs ?? [], model: data.session.model ?? '' };
  const size = new TextEncoder().encode(JSON.stringify(view)).byteLength;
  if (size > maxBytes) return;
  views.set(id, { view, bytes: size, savedAt: Date.now() });
  bytes += size;
  while (views.size > 8 || bytes > maxBytes) deleteSessionView(views.keys().next().value);
}
