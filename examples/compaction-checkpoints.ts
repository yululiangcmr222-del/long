import { createHash } from 'node:crypto';
import type { Message } from '@long/ai';
import type { CompactionRecord } from './context-compaction.ts';
import { localizedError } from './server-locale.ts';

interface Boundary {
  version: 2;
  lastArchivedId: string;
  firstKeptId: string;
  checksum: string;
}
export interface CheckpointFields {
  boundary?: Boundary;
  backups?: Array<Omit<CompactionRecord, 'history' | 'usage' | 'backups'>>;
}

// Prefix IDs distinguish identical messages at different positions. Appending
// turns and replacing the system prompt do not change any existing ID.
function prefixIds(messages: readonly Message[], offsets: Set<number>) {
  const hash = createHash('sha256');
  const ids = new Map<number,string>();
  const last = Math.max(...offsets);
  let index = 0;
  for (const message of messages) {
    if (message.role === 'system') continue;
    // Agent substitutes an expired execution notice on replay.
    const payload = message.role === 'user' && message.internal ? { role: 'user', internal: true } : message;
    hash.update(JSON.stringify(payload)).update('\n');
    if (offsets.has(++index)) ids.set(index,hash.copy().digest('hex'));
    if (index >= last) break;
  }
  return ids;
}

function boundary(ids: Map<number,string>, record: CompactionRecord): Boundary {
  const lastArchivedId = ids.get(record.firstKept);
  const firstKeptId = ids.get(record.firstKept+1);
  if (!lastArchivedId || !firstKeptId) throw localizedError('server.invalidCompaction');
  const checksum = createHash('sha256').update(JSON.stringify([
    record.firstKept, lastArchivedId, firstKeptId, record.summary, record.details?.readFiles, record.details?.modifiedFiles,
  ])).digest('hex');
  return { version: 2, lastArchivedId, firstKeptId, checksum };
}

function valid(ids: Map<number,string>, record: CompactionRecord, legacy: boolean) {
  if (!record || typeof record.summary !== 'string' || !record.summary.trim() ||
      !Number.isSafeInteger(record.firstKept) || record.firstKept < 0) return false;
  if (!record.boundary) return legacy && record.boundary === undefined && record.backups === undefined;
  if (record.boundary.version !== 2 || !record.firstKept) return false;
  const expected = boundary(ids, record);
  return expected.lastArchivedId === record.boundary.lastArchivedId && expected.firstKeptId === record.boundary.firstKeptId &&
    expected.checksum === record.boundary.checksum;
}

export function resolveCheckpoint(messages: readonly Message[], record: CompactionRecord): CompactionRecord {
  const transcript = messages.filter(m => m.role !== 'system');
  const backups = Array.isArray(record.backups) ? record.backups.slice(0, 4) : [];
  // Hash each message at most once even if several backups need checking.
  const offsets = new Set<number>();
  for (const item of [record, ...backups]) {
    if (item?.boundary && Number.isSafeInteger(item.firstKept) && item.firstKept > 0 && item.firstKept < transcript.length) {
      offsets.add(item.firstKept); offsets.add(item.firstKept+1);
    }
  }
  const ids = offsets.size ? prefixIds(transcript, offsets) : new Map<number,string>();
  const usable = (item: CompactionRecord, legacy = false) => item && item.firstKept <= transcript.length &&
    transcript[item.firstKept]?.role !== 'tool' && (!item.boundary || item.firstKept < transcript.length) && valid(ids, item, legacy);
  if (usable(record, true)) return record;
  const index = backups.findIndex(item => usable(item));
  if (index < 0) throw localizedError('server.invalidCompaction');
  // Use the earlier offset as well as its summary: every later turn must be replayed.
  return { ...backups[index]!, backups: backups.slice(index + 1), usage: record.usage, history: record.history };
}

export function sealCheckpoint(messages: readonly Message[], next: CompactionRecord, previous?: CompactionRecord) {
  next.boundary = boundary(prefixIds(messages, new Set([next.firstKept,next.firstKept+1])), next);
  next.backups = [];
  if (!previous?.boundary) return;
  const { backups, history, usage, ...latest } = previous;
  const candidates = [latest, ...(Array.isArray(backups) ? backups.slice(0, 3) : [])];
  let remaining = 512 * 1024;
  for (const item of candidates) {
    if (!item?.boundary) continue;
    const { backups: nested, history: stats, usage: cumulative, ...snapshot } = item as CompactionRecord;
    remaining -= Buffer.byteLength(JSON.stringify(snapshot));
    if (remaining < 0) break;
    next.backups.push(snapshot);
  }
}
