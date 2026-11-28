import { createStore, get, set, type UseStore } from 'idb-keyval';
import { CONFIDENCE, DAMAGE_LEVELS, HAZARDS, NEEDS, STRUCTURE_TYPES, type AiState, type GeoPoint, type Incident, type Report, type Triage } from './model';
import { redact, redactArea } from './redact';
import { sanitizeForStorage } from './repoCore';

/**
 * Hand-off files: reports passed from phone to phone with no internet.
 *
 * When the network is down for days, Firestore sync never happens, and the team leader still has
 * to total everyone's reports for the EOC. A volunteer saves a hand-off file and shares it through
 * the phone's share sheet (Quick Share and Bluetooth need no internet; a USB stick works too);
 * the team leader imports it. The file holds exactly what Firestore would: redacted fields, no
 * photos, no names. A team leader can pass a file on (it carries every report the device has).
 *
 * Imported reports are read-only on the receiving device and never uploaded from it: each one
 * still syncs from its author's own device, and that copy replaces the imported one (same id).
 */

export const HANDOFF_FORMAT = 'lantern-handoff';
export const HANDOFF_VERSION = 1;
/** Larger files are refused before they are read. */
export const HANDOFF_MAX_BYTES = 10 * 1024 * 1024;
const MAX_REPORTS = 5000;

export interface HandoffFile {
  format: typeof HANDOFF_FORMAT;
  version: typeof HANDOFF_VERSION;
  exportedAt: string;
  incident: { id: string; name: string };
  /** A fictional sample file (practice): imported into whatever incident is open, never uploaded. */
  sample?: boolean;
  reports: Report[];
}

export function buildHandoff(incident: Pick<Incident, 'id' | 'name'>, reports: Report[], now = new Date()): HandoffFile {
  return {
    format: HANDOFF_FORMAT,
    version: HANDOFF_VERSION,
    exportedAt: now.toISOString(),
    incident: { id: incident.id, name: incident.name },
    // Same privacy boundary as a Firestore write; view-only fields (sync state, flags) are dropped.
    reports: reports.map((r) => clean(sanitizeForStorage(r))),
  };
}

export function handoffFileName(incidentName: string, now = new Date()): string {
  const slug = incidentName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'incident';
  return `lantern-handoff-${slug}-${now.toISOString().slice(0, 16).replace(/[-:T]/g, '')}.json`;
}

// ---------- parsing an untrusted file ----------

export type HandoffParse =
  | { ok: true; file: HandoffFile; skipped: number }
  | { ok: false; error: 'not_json' | 'not_handoff' | 'newer_version' | 'too_many' | 'bad_incident' };

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MIN_T = Date.UTC(2020, 0, 1);
const MAX_T = Date.UTC(2100, 0, 1);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length <= max ? v : undefined);
const time = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= MIN_T && v <= MAX_T ? v : undefined);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined => (list.includes(v as T) ? (v as T) : undefined);
const listOf = <T extends string>(list: readonly T[], v: unknown): T[] | undefined =>
  Array.isArray(v) && v.length <= list.length && v.every((x) => list.includes(x as T)) ? [...new Set(v as T[])] : undefined;
const int = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);

function location(v: unknown): GeoPoint | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) return null;
  const { lat, lng, accuracyM } = v;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const acc = typeof accuracyM === 'number' && Number.isFinite(accuracyM) && accuracyM >= 0 && accuracyM < 1e6 ? Math.round(accuracyM) : undefined;
  return acc === undefined ? { lat, lng } : { lat, lng, accuracyM: acc };
}

/** An assessment from a file, rebuilt field by field, without names; undefined when absent, null when invalid. */
export function parseTriage(v: unknown): Triage | undefined | null {
  return triage(v);
}

function triage(v: unknown): Triage | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) return null;
  const damageLevel = oneOf(DAMAGE_LEVELS, v.damageLevel);
  const structureType = oneOf(STRUCTURE_TYPES, v.structureType);
  const hazards = listOf(HAZARDS, v.hazards);
  const needs = listOf(NEEDS, v.needs);
  const confidence = oneOf(CONFIDENCE, v.confidence);
  const summary = str(v.summary, 600);
  const waterLineInches = typeof v.waterLineInches === 'number' && Number.isFinite(v.waterLineInches) && v.waterLineInches >= 0 && v.waterLineInches <= 600 ? v.waterLineInches : 0;
  const occupants = int(v.occupants, -1, 500) ?? -1;
  if (!damageLevel || !structureType || !hazards || !needs || !confidence || summary === undefined) return null;
  // Names are never in a file; an empty list keeps the type. The summary gets the note's rules again.
  return { damageLevel, structureType, hazards, needs, confidence, summary: redact(summary).text.slice(0, 600), waterLineInches, occupants, personalNames: [] };
}

function aiState(v: unknown): AiState | null {
  if (!isObj(v)) return null;
  switch (v.status) {
    case 'done': {
      const source = oneOf(['on_device', 'in_cloud'] as const, v.source);
      const ms = typeof v.ms === 'number' && Number.isFinite(v.ms) && v.ms >= 0 ? Math.round(v.ms) : 0;
      if (!source) return null;
      return { status: 'done', source, ms, reason: str(v.reason, 400) ?? '', ...(source === 'on_device' && v.via === 'team_laptop' ? { via: 'team_laptop' as const } : {}) };
    }
    case 'awaiting':
    case 'running': // still running on the sender's device: here it is simply waiting
      return { status: 'awaiting', reason: str(v.reason, 400) ?? '' };
    case 'failed':
      return { status: 'failed', error: str(v.error, 400) ?? '' };
    default:
      return null;
  }
}

/** One report from a file, rebuilt field by field (unknown fields are dropped), or null. */
/** The volunteer's own call at the door (run 39): the app's own words only, else dropped. */
function volunteerCall(v: unknown): Report['call'] {
  if (!isObj(v) || !Array.isArray(v.needs)) return undefined;
  const level = oneOf(DAMAGE_LEVELS, v.level);
  const at = time(v.at);
  if (!level || at === undefined) return undefined;
  const given = v.needs as unknown[];
  return { level, needs: NEEDS.filter((n) => given.includes(n)), by: typeof v.by === 'string' && ID.test(v.by) ? v.by : 'unknown', at };
}

function report(v: unknown, incidentId: string): Report | null {
  if (!isObj(v)) return null;
  const id = typeof v.id === 'string' && ID.test(v.id) ? v.id : undefined;
  const createdAt = time(v.createdAt);
  const updatedAt = time(v.updatedAt) ?? createdAt;
  const area = str(v.area, 200);
  const note = str(v.noteRedacted, 4000);
  const photoCount = int(v.photoCount, 0, 20) ?? 0;
  const loc = location(v.location);
  const t = triage(v.triage);
  const ai = aiState(v.ai);
  const authorUid = typeof v.authorUid === 'string' && ID.test(v.authorUid) ? v.authorUid : 'unknown';
  if (!id || createdAt === undefined || updatedAt === undefined || area === undefined || note === undefined || loc === null || t === null || !ai) return null;
  if (v.incidentId !== incidentId) return null;
  if (ai.status === 'done' && !t) return null;
  let verified: Report['verified'];
  if (isObj(v.verified) && time(v.verified.at) !== undefined) {
    const aiLevel = oneOf(DAMAGE_LEVELS, v.verified.aiLevel);
    verified = { by: typeof v.verified.by === 'string' && ID.test(v.verified.by) ? v.verified.by : 'unknown', at: v.verified.at as number, ...(aiLevel ? { aiLevel } : {}) };
  }
  const call = volunteerCall(v.call);
  return {
    id,
    incidentId,
    authorUid,
    createdAt,
    updatedAt,
    // Redacted on the sender's device already; run the same rules again, as nothing here is trusted.
    area: redactArea(area),
    ...(loc ? { location: loc } : {}),
    noteRedacted: redact(note).text,
    photoCount,
    ...(t ? { triage: t } : {}),
    ai,
    ...(verified ? { verified } : {}),
    ...(call ? { call } : {}),
  };
}

/** Parse and validate a hand-off file. Reports that fail validation are skipped and counted. */
export function parseHandoff(text: string): HandoffParse {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'not_json' };
  }
  if (!isObj(raw) || raw.format !== HANDOFF_FORMAT || typeof raw.version !== 'number') return { ok: false, error: 'not_handoff' };
  if (raw.version > HANDOFF_VERSION) return { ok: false, error: 'newer_version' };
  if (!Array.isArray(raw.reports)) return { ok: false, error: 'not_handoff' };
  if (raw.reports.length > MAX_REPORTS) return { ok: false, error: 'too_many' };
  const inc = raw.incident;
  if (!isObj(inc) || typeof inc.id !== 'string' || !ID.test(inc.id) || typeof inc.name !== 'string') return { ok: false, error: 'bad_incident' };
  const incident = { id: inc.id, name: inc.name.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80) || 'Shared incident' };
  const byId = new Map<string, Report>();
  let skipped = 0;
  for (const v of raw.reports) {
    const r = report(v, incident.id);
    if (!r) skipped++;
    else if ((byId.get(r.id)?.updatedAt ?? -1) < r.updatedAt) byId.set(r.id, r);
  }
  return {
    ok: true,
    skipped,
    file: {
      format: HANDOFF_FORMAT,
      version: HANDOFF_VERSION,
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt.slice(0, 40) : '',
      incident,
      ...(raw.sample === true ? { sample: true } : {}),
      reports: [...byId.values()],
    },
  };
}

/** Only the stored fields, in a stable order (drops view-only fields such as `sync`). */
function clean(r: Report): Report {
  const out: Report = {
    id: r.id,
    incidentId: r.incidentId,
    authorUid: r.authorUid,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    area: r.area,
    ...(r.location ? { location: r.location } : {}),
    noteRedacted: r.noteRedacted,
    photoCount: r.photoCount,
    ...(r.triage ? { triage: r.triage } : {}),
    ai: r.ai,
    ...(r.verified ? { verified: r.verified } : {}),
    ...(r.call ? { call: r.call } : {}),
  };
  return out;
}

/**
 * Merge imported reports into those already held: the newest version of each report wins.
 * Returns the merged list and what changed.
 */
export function mergeHandoff(held: Report[], incoming: Report[]): { reports: Report[]; added: number; updated: number; unchanged: number } {
  const map = new Map(held.map((r) => [r.id, r]));
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  for (const r of incoming) {
    const cur = map.get(r.id);
    if (!cur) added++;
    else if (r.updatedAt > cur.updatedAt) updated++;
    else {
      unchanged++;
      continue;
    }
    map.set(r.id, r);
  }
  return { reports: [...map.values()].sort((a, b) => b.createdAt - a.createdAt), added, updated, unchanged };
}

// ---------- where imported reports are kept on the receiving device ----------

/** Imported reports per incident, on this device only. */
export interface HandoffStore {
  load(incidentId: string): Promise<Report[]>;
  save(incidentId: string, reports: Report[]): Promise<void>;
}

export class MemoryHandoffStore implements HandoffStore {
  data = new Map<string, Report[]>();
  async load(id: string) {
    return this.data.get(id) ?? [];
  }
  async save(id: string, reports: Report[]) {
    this.data.set(id, reports);
  }
}

/** IndexedDB when the browser allows it, else memory (sandboxed frames, some private modes). */
export class IdbHandoffStore implements HandoffStore {
  private store: UseStore | undefined;
  private mem = new MemoryHandoffStore();
  private useMem = typeof indexedDB === 'undefined';
  private db() {
    return (this.store ??= createStore('lantern-handoff', 'byIncident'));
  }
  async load(id: string) {
    if (!this.useMem)
      try {
        return ((await get(id, this.db())) as Report[] | undefined) ?? [];
      } catch {
        this.useMem = true;
      }
    return this.mem.load(id);
  }
  async save(id: string, reports: Report[]) {
    if (!this.useMem)
      try {
        return await set(id, reports, this.db());
      } catch {
        this.useMem = true;
      }
    return this.mem.save(id, reports);
  }
}
