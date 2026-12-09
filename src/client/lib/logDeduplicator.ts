import type { ProductionLogDto } from '@shared/types';
import seedData from '../../../data/seed_gcck_1233.json';

function stripVnTones(str: string): string {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim();
}

function normalizeCompactKey(str: string): string {
  return stripVnTones(str).replace(/[^a-z0-9]/g, '');
}

const WORKER_NAME_TO_ID = (() => {
  const map = new Map<string, string>();
  const workers = ((seedData as any).workers || []) as Array<{ id?: string; name?: string }>;
  for (const w of workers) {
    const id = String(w?.id || '').trim().toUpperCase();
    const nameKey = normalizeCompactKey(w?.name || '');
    if (id) map.set(id.toLowerCase(), id);
    if (id && nameKey) map.set(nameKey, id);
  }
  return map;
})();

export function resolveCanonicalWorkerKey(log: any): string {
  const rawId = String(log?.workerId || '').trim().toUpperCase();
  if (rawId && rawId !== 'NV_GCCK' && rawId !== 'NV') {
    const mapped = WORKER_NAME_TO_ID.get(rawId.toLowerCase());
    return mapped || rawId;
  }
  const nameKey = normalizeCompactKey(log?.workerName || '');
  if (nameKey) {
    return WORKER_NAME_TO_ID.get(nameKey) || nameKey.toUpperCase();
  }
  return rawId || 'UNKNOWN_WORKER';
}

/**
 * Strips internal sync metadata tags ([PO:...], [SP:...], [NC:...], [KH:...], [SL:...], [UID:...], [Mode:...])
 * and removes empty [Bàn giao/G54: ] wrappers created by Google Apps Script.
 */
export function sanitizeLogNoteText(raw: unknown): string {
  if (!raw) return '';
  let s = String(raw);
  s = s
    .replace(/\[PO:[^\]]*\]/gi, '')
    .replace(/\[Ca:[^\]]*\]/gi, '')
    .replace(/\[Rework:[^\]]*\]/gi, '')
    .replace(/\[Ảnh:[^\]]*\]/gi, '')
    .replace(/\[SP:[^\]]*\]/gi, '')
    .replace(/\[NC:[^\]]*\]/gi, '')
    .replace(/\[KH:[^\]]*\]/gi, '')
    .replace(/\[SL:[^\]]*\]/gi, '')
    .replace(/\[UID:[^\]]*\]/gi, '')
    .replace(/\[Mode:[^\]]*\]/gi, '');

  // Remove empty [Bàn giao/G54:   ] wrappers or unwrap non-empty handover content
  s = s.replace(/\[Bàn giao(?:\/G54)?:\s*\]/gi, '');
  s = s.replace(/\[Bàn giao(?:\/G54)?:\s*([^\]]+?)\s*\]/gi, '$1');
  return s.replace(/\s{2,}/g, ' ').trim();
}

export function isGasSynthesizedRecord(log: any): boolean {
  const uid = String(log?.recordUid || '').trim();
  if (uid.startsWith('GAS-ROW-')) return true;
  const numId = Number(log?.id || 0);
  if (!uid && numId >= 900000 && numId < 1000000) return true;
  return false;
}

/**
 * Extracts submission clock time as minutes from midnight (0..1439), ignoring DD/MM prefix
 * so night-shift reports (workDate 08/12 submitted at 09/12 05:52) match across Supabase and GAS.
 */
export function extractLogClockMinutes(log: any): number {
  const tStr = String(log?.timeStr || '').trim();
  const m = tStr.match(/(\d{1,2}):(\d{2})/);
  if (m) {
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh >= 0 && hh < 24 && mm >= 0 && mm < 60) {
      return hh * 60 + mm;
    }
  }
  const created = String(log?.createdAt || '').trim();
  if (created && !created.includes('T12:00:00') && !created.includes('T08:00:00Z')) {
    const dt = new Date(created);
    if (!Number.isNaN(dt.getTime())) {
      // Convert UTC timestamp to Vietnam GMT+7 minutes
      const vnMs = dt.getTime() + 7 * 3600 * 1000;
      const vnDate = new Date(vnMs);
      return vnDate.getUTCHours() * 60 + vnDate.getUTCMinutes();
    }
  }
  return -1;
}

export function areClockMinutesClose(m1: number, m2: number, maxDiffMinutes = 8): boolean {
  if (m1 < 0 || m2 < 0) return true;
  const diff = Math.abs(m1 - m2);
  return Math.min(diff, 1440 - diff) <= maxDiffMinutes;
}

export function buildLogTaskFingerprint(log: any): string {
  if (!log) return '';
  const wDate = String(log.workDate || '').trim().slice(0, 10);
  const workerKey = resolveCanonicalWorkerKey(log);
  const machineKey = normalizeCompactKey(log.machineName || '');
  const opKey =
    String(log.ncId || '').trim().toUpperCase() ||
    normalizeCompactKey(log.productName || log.opName || '');
  const ok = Number(log.okQty || 0);
  const rw = Number(log.reworkQty || 0);
  const ng = Number(log.scrapQty || 0);
  const stop = Number(log.stopMinutes || 0);
  return `${wDate}|${workerKey}|${machineKey}|${opKey}|${ok}|${rw}|${ng}|${stop}`;
}

export function buildDeletedLogSigToken(log: any): string {
  const fp = buildLogTaskFingerprint(log);
  if (!fp) return '';
  const mins = extractLogClockMinutes(log);
  return `SIG:${fp}@${mins}`;
}

export function isLogDeletedInSet(log: any, deletedSet?: Set<string> | null): boolean {
  if (!log || !deletedSet || deletedSet.size === 0) return false;
  const uid = String(log.recordUid || '').trim();
  const idStr = log.id !== undefined && log.id !== null ? String(log.id) : '';
  if (uid && deletedSet.has(uid)) return true;
  if (idStr && deletedSet.has(idStr)) return true;

  const fp = buildLogTaskFingerprint(log);
  if (!fp) return false;
  const mins = extractLogClockMinutes(log);
  const prefix = `SIG:${fp}@`;

  for (const entry of deletedSet) {
    if (entry.startsWith(prefix)) {
      const storedMin = Number(entry.slice(prefix.length));
      if (Number.isNaN(storedMin) || areClockMinutesClose(mins, storedMin, 10)) {
        return true;
      }
    }
  }
  return false;
}

function sanitizeLogObject<T extends Record<string, any>>(log: T): T {
  const cleanHandover = sanitizeLogNoteText(log.handoverNote);
  const cleanNote = sanitizeLogNoteText(log.note);
  if (cleanHandover === (log.handoverNote ?? '') && cleanNote === (log.note ?? '')) {
    return log;
  }
  return {
    ...log,
    handoverNote: cleanHandover,
    note: cleanNote,
  };
}

function mergeTwoMatchingLogs(a: any, b: any): any {
  const aIsGas = isGasSynthesizedRecord(a);
  const bIsGas = isGasSynthesizedRecord(b);

  // Always prefer authoritative Supabase / Direct App record (GCCK-...) over synthesized GAS-ROW-...
  const primary = aIsGas && !bIsGas ? b : a;
  const secondary = primary === a ? b : a;

  const isVoided = Number(primary.isVoided) === 1 || Number(secondary.isVoided) === 1 ? 1 : 0;
  const primaryPhoto =
    primary.photoUrl && !String(primary.photoUrl).startsWith('data:')
      ? String(primary.photoUrl)
      : '';
  const secondaryPhoto =
    secondary.photoUrl && !String(secondary.photoUrl).startsWith('data:')
      ? String(secondary.photoUrl)
      : '';

  const merged = {
    ...secondary,
    ...primary,
    isVoided,
    photoUrl: primaryPhoto || secondaryPhoto || primary.photoUrl || '',
    handoverNote:
      sanitizeLogNoteText(primary.handoverNote) || sanitizeLogNoteText(secondary.handoverNote),
    note: sanitizeLogNoteText(primary.note) || sanitizeLogNoteText(secondary.note),
  };

  return merged;
}

export interface DeduplicateLogsOptions {
  deletedKeys?: Set<string> | null;
  includeVoided?: boolean;
}

/**
 * Universal deduplicator for production logs across Supabase, Google Apps Script Cloud,
 * localStorage, and Backend SQLite. Eliminates Dual-Cloud duplicates (GCCK-... vs GAS-ROW-...)
 * even across midnight Ca 3 boundaries or minor device/server clock drift.
 */
export function deduplicateProductionLogs<T extends Record<string, any> = ProductionLogDto>(
  logs: T[],
  options: DeduplicateLogsOptions = {}
): T[] {
  if (!Array.isArray(logs) || logs.length === 0) return [];
  const { deletedKeys = null, includeVoided = false } = options;

  const accepted: T[] = [];
  const uidIndexMap = new Map<string, number>();
  const fpBuckets = new Map<string, Array<{ idx: number; mins: number }>>();

  for (const rawLog of logs) {
    if (!rawLog || typeof rawLog !== 'object') continue;
    if (!rawLog.workerName && !rawLog.workerId) continue;
    if (isLogDeletedInSet(rawLog, deletedKeys)) continue;

    const log = sanitizeLogObject(rawLog);
    const uid = String(log.recordUid || '').trim();
    const idKey = log.id !== undefined && log.id !== null ? `ID:${String(log.id)}` : '';

    // 1. Exact recordUid or ID match
    let matchedIdx: number | undefined =
      (uid ? uidIndexMap.get(`UID:${uid}`) : undefined) ??
      (idKey ? uidIndexMap.get(idKey) : undefined);

    const fp = buildLogTaskFingerprint(log);
    const mins = extractLogClockMinutes(log);

    // 2. Semantic Dual-Cloud match (same workDate, worker, machine, ncId, quantities & clock within ±8 min)
    if (matchedIdx === undefined && fp) {
      const bucket = fpBuckets.get(fp);
      if (bucket) {
        for (const candidate of bucket) {
          if (areClockMinutesClose(mins, candidate.mins, 8)) {
            matchedIdx = candidate.idx;
            break;
          }
        }
      }
    }

    if (matchedIdx !== undefined) {
      const merged = mergeTwoMatchingLogs(accepted[matchedIdx], log) as T;
      accepted[matchedIdx] = merged;
      const mergedUid = String(merged.recordUid || '').trim();
      if (mergedUid) uidIndexMap.set(`UID:${mergedUid}`, matchedIdx);
      if (merged.id !== undefined && merged.id !== null) {
        uidIndexMap.set(`ID:${String(merged.id)}`, matchedIdx);
      }
    } else {
      const newIdx = accepted.length;
      accepted.push(log);
      if (uid) uidIndexMap.set(`UID:${uid}`, newIdx);
      if (idKey) uidIndexMap.set(idKey, newIdx);
      if (fp) {
        const bucket = fpBuckets.get(fp) || [];
        bucket.push({ idx: newIdx, mins });
        fpBuckets.set(fp, bucket);
      }
    }
  }

  const filtered = includeVoided
    ? accepted
    : accepted.filter((l) => Number(l.isVoided) !== 1);

  return filtered.sort((a, b) => {
    const dA = String(a.workDate || '').slice(0, 10);
    const dB = String(b.workDate || '').slice(0, 10);
    if (dA !== dB) return dB.localeCompare(dA);
    const tA = new Date(a.createdAt || a.workDate || 0).getTime() || 0;
    const tB = new Date(b.createdAt || b.workDate || 0).getTime() || 0;
    if (tA !== tB) return tB - tA;
    const mA = extractLogClockMinutes(a);
    const mB = extractLogClockMinutes(b);
    if (mA !== mB) return mB - mA;
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  });
}
