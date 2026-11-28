import { L } from '../i18n';
import type { Receipt } from './types';

/**
 * The privacy ledger: a running, per-device account of where inference happened and what left the
 * device. Built only from receipts, so it counts what really ran. Its bytes are each send as its receipt
 * row shows it (`shownBytes`: to the byte under 1 KB, else to 0.1 KB), so the total is the sum of the
 * rows a reader can add up; it can sit up to 0.05 KB per send off the exact count. Each send counts: a photo
 * sent again (a second opinion, a retry the volunteer OK'd after a 429) counts again, as each
 * on-device analysis does. A request the cloud refused still counts (it left the device). The SDK's
 * PREFER_IN_CLOUD would hide a failed cloud leg behind an on-device answer, so the router never hands
 * it to the SDK: cloud first runs as ONLY_IN_CLOUD with the runner's own device fallback.
 */
export interface Ledger {
  onDeviceRuns: number;
  cloudRuns: number;
  failedRuns: number;
  photosOnDevice: number;
  photosToCloud: number;
  bytesToCloud: number;
  /** Recent successful latencies (ms) per location, newest last, capped. */
  deviceMs: number[];
  cloudMs: number[];
  fallbacks: number;
}

export const EMPTY_LEDGER: Ledger = {
  onDeviceRuns: 0,
  cloudRuns: 0,
  failedRuns: 0,
  photosOnDevice: 0,
  photosToCloud: 0,
  bytesToCloud: 0,
  deviceMs: [],
  cloudMs: [],
  fallbacks: 0,
};

const CAP = 40;

/** Bytes rounded as `formatBytes` prints them (its own `toFixed`, so a half rounds the same way), kept whole. */
export function shownBytes(n: number): number {
  if (n < 1024) return n;
  const unit = n < 1024 * 1024 ? 1024 : 1024 * 1024;
  return Math.round(Number((n / unit).toFixed(1)) * unit);
}

/** Milliseconds rounded as `formatMs` prints them: to the ms under a second, else to 0.1 s. */
export function shownMs(ms: number): number {
  return ms < 1000 ? ms : Math.round(Number((ms / 1000).toFixed(1)) * 1000);
}

export function applyReceipt(ledger: Ledger, r: Receipt): Ledger {
  const next: Ledger = { ...ledger, deviceMs: [...ledger.deviceMs], cloudMs: [...ledger.cloudMs] };
  let succeeded = false;
  for (const a of r.attempts) {
    next.bytesToCloud += shownBytes(a.cloudBytes);
    next.photosToCloud += a.photosSentToCloud;
    if (!a.ok) continue;
    succeeded = true;
    if (a.source === 'on_device') {
      next.onDeviceRuns++;
      next.photosOnDevice += a.images;
      next.deviceMs.push(a.ms);
    } else if (a.source === 'in_cloud') {
      next.cloudRuns++;
      next.cloudMs.push(a.ms);
    }
  }
  if (!succeeded && r.attempts.length) next.failedRuns++;
  if (r.attempts.length > 1 && succeeded) next.fallbacks++;
  next.deviceMs = next.deviceMs.slice(-CAP);
  next.cloudMs = next.cloudMs.slice(-CAP);
  return next;
}

export function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatMs(ms: number | undefined, mark = true): string {
  if (ms === undefined) return '—';
  const t = ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
  // Run 92: the demo's reads are scripted, and so are their times; never shown as if measured.
  return mark && import.meta.env.VITE_DEMO === 'true' ? `${t} ${L('(scripted)', '(guionizado)')}` : t;
}

const KEY = 'lantern.ledger.v1';

export function loadLedger(storage: Pick<Storage, 'getItem'> | undefined): Ledger {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return EMPTY_LEDGER;
    const parsed = JSON.parse(raw) as Partial<Ledger>;
    return { ...EMPTY_LEDGER, ...parsed };
  } catch {
    return EMPTY_LEDGER;
  }
}

export function saveLedger(storage: Pick<Storage, 'setItem'> | undefined, ledger: Ledger): void {
  try {
    storage?.setItem(KEY, JSON.stringify(ledger));
  } catch {
    /* storage may be unavailable (private mode); the ledger still works in memory */
  }
}
