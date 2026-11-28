import type { NoteLanguage } from '../ai/types';
import { HANDOFF_MAX_BYTES, parseTriage } from './handoff';
import { withoutQuotes } from './evidence';
import type { Triage } from './model';
import { cutForRedaction, redactArea } from './redact';
import { fitText } from './repoCore';

/**
 * Assess on a team laptop: a phone with no built-in AI hands one saved report's photos and full
 * note, as a file, to a teammate's laptop that runs Gemini Nano. The laptop assesses it on its own
 * device (never in the cloud) and hands back a result file with the assessment only. The report
 * stays with its author: the phone applies the result, redacts its own note and syncs as usual.
 *
 * The request file holds what the cloud would never get: the photos and the note as typed. It goes
 * only where the volunteer sends it (Quick Share, AirDrop, Bluetooth, a cable), after a yes.
 * Both files come from another device, so parsing rebuilds every field, as hand-off files do.
 */

export const TEAM_REQUEST_FORMAT = 'lantern-assess-request';
export const TEAM_RESULT_FORMAT = 'lantern-assess-result';
export const TEAM_FILE_VERSION = 1;
export const TEAM_MAX_PHOTOS = 3;
/** One photo's base64 (Lantern's own photos are 1024 px JPEGs, about 100–300 KB). */
const MAX_PHOTO_BASE64 = 3_000_000;
const MAX_NOTE = 4000;
const MAX_AREA = 200;

/**
 * The note as a request file carries it: at most MAX_NOTE, cut with a mark at a space and outside
 * anything the redaction patterns match. The phone redacts this same text when the result comes
 * back, so what it stores is only what the laptop's Gemini Nano read for names (a longer note's
 * tail is never shared), and no phone number, email or "Name (age)" is cut in half first.
 */
export const teamNote = (note: string) => cutForRedaction(note, MAX_NOTE);
const MAX_NAMES = 20;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface TeamPhoto {
  /** A JPEG, base64 without the data: prefix. */
  base64: string;
  width: number;
  height: number;
  /** A bundled sample's description (the demo's scripted model reads it; real models never see it). */
  hint?: string;
}

export interface TeamRequest {
  format: typeof TEAM_REQUEST_FORMAT;
  version: typeof TEAM_FILE_VERSION;
  exportedAt: string;
  incident: { id: string; name: string };
  reportId: string;
  createdAt: number;
  /** Street or landmark, house numbers already removed. */
  area: string;
  /** The note as typed: the laptop's Gemini Nano finds the names in it, as the phone's would. */
  note: string;
  lang?: NoteLanguage;
  photos: TeamPhoto[];
}

export interface TeamResult {
  format: typeof TEAM_RESULT_FORMAT;
  version: typeof TEAM_FILE_VERSION;
  assessedAt: string;
  incidentId: string;
  reportId: string;
  /** The assessment, without names. */
  triage: Triage;
  /** Names Gemini Nano found in the note, so the author's phone can redact its own copy. Never stored. */
  names: string[];
  /** How long the on-device run took on the laptop. */
  ms: number;
}

/**
 * A day's waiting reports in one file (run on the Mac, Nov 26): the phone collects homes with no signal and no
 * built-in AI, and at the end of a shift hands them all to a team laptop at once (AirDrop, Quick Share, a
 * cable). The laptop's Gemini Nano works through the queue on its own device, offline, and hands back one
 * file of results. Each item is a whole request or result, parsed exactly as a single file is.
 */
export const TEAM_BATCH_FORMAT = 'lantern-assess-batch';
export const TEAM_BATCH_RESULT_FORMAT = 'lantern-assess-batch-result';
/** At most this many reports per file (about 0.3 to 1 MB each with photos); the rest go in the next file. */
export const TEAM_BATCH_MAX = 30;
/** Up to 40 MB of photos and, beside them, up to 30 MB of saved street maps (base64 makes both a third bigger). */
export const TEAM_BATCH_MAX_BYTES = 100 * 1024 * 1024;

/** [west, south, east, north], as src/map/tiles.ts has it. */
type Bbox = [number, number, number, number];
/**
 * Street maps travel with the reports (src/map/pack.ts): `pack` is the sender's saved maps (a lantern-map-pack,
 * checked in full when it is imported, not here); `have` is the areas the phone already has, there when it asks
 * for the laptop's other saved maps to come back with the results.
 */
export interface TeamMaps {
  pack?: unknown;
  have?: Bbox[];
}

export interface TeamBatch {
  format: typeof TEAM_BATCH_FORMAT;
  version: typeof TEAM_FILE_VERSION;
  exportedAt: string;
  incident: { id: string; name: string };
  requests: TeamRequest[];
  maps?: TeamMaps;
}
export interface TeamBatchResult {
  format: typeof TEAM_BATCH_RESULT_FORMAT;
  version: typeof TEAM_FILE_VERSION;
  assessedAt: string;
  incidentId: string;
  results: TeamResult[];
  maps?: { pack: unknown };
}

export type TeamFileError = 'not_json' | 'not_team_file' | 'newer_version' | 'too_big' | 'bad_file';
export type TeamFileParse =
  | { ok: true; kind: 'request'; file: TeamRequest }
  | { ok: true; kind: 'result'; file: TeamResult }
  /** `skipped`: items that weren't valid (or were for another incident), left out. */
  | { ok: true; kind: 'batch'; file: TeamBatch; skipped: number }
  | { ok: true; kind: 'batch_result'; file: TeamBatchResult; skipped: number }
  | { ok: false; error: TeamFileError };

export function buildTeamBatch(incident: { id: string; name: string }, requests: TeamRequest[], now = new Date(), maps?: TeamMaps): TeamBatch {
  return {
    format: TEAM_BATCH_FORMAT,
    version: TEAM_FILE_VERSION,
    exportedAt: now.toISOString(),
    incident: { id: incident.id, name: incident.name },
    requests: requests.slice(0, TEAM_BATCH_MAX),
    ...(maps && (maps.pack || maps.have) ? { maps } : {}),
  };
}

export function buildTeamBatchResult(incidentId: string, results: TeamResult[], now = new Date(), mapPack?: unknown): TeamBatchResult {
  return {
    format: TEAM_BATCH_RESULT_FORMAT,
    version: TEAM_FILE_VERSION,
    assessedAt: now.toISOString(),
    incidentId,
    results: results.slice(0, TEAM_BATCH_MAX),
    ...(mapPack ? { maps: { pack: mapPack } } : {}),
  };
}

const isBbox = (b: unknown): b is Bbox => Array.isArray(b) && b.length === 4 && b.every((n) => typeof n === 'number' && Number.isFinite(n));
/** The maps part: a map pack is passed on as it came, to be checked in full when imported (src/map/pack.ts). */
function parseMaps(v: unknown): TeamMaps | undefined {
  if (!isObj(v)) return undefined;
  const pack = isObj(v.pack) && v.pack.format === 'lantern-map-pack' ? v.pack : undefined;
  const have = Array.isArray(v.have) ? v.have.filter(isBbox).slice(0, 50).map((b) => [...b] as Bbox) : undefined;
  return pack || have ? { ...(pack ? { pack } : {}), ...(have ? { have } : {}) } : undefined;
}

/** "lantern-assess-batch-12-0926-1840.json": what it is, how many, when; nothing about the houses. */
export function teamBatchFileName(kind: 'request' | 'result', n: number, now = new Date()): string {
  const p = (v: number) => String(v).padStart(2, '0');
  const at = `${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
  return `lantern-${kind === 'request' ? 'assess' : 'result'}-batch-${n}-${at}.json`;
}

export function buildTeamRequest(
  incident: { id: string; name: string },
  report: { id: string; createdAt: number },
  evidence: { note: string; area: string; lang?: NoteLanguage; photos: TeamPhoto[] },
  now = new Date(),
): TeamRequest {
  return {
    format: TEAM_REQUEST_FORMAT,
    version: TEAM_FILE_VERSION,
    exportedAt: now.toISOString(),
    incident: { id: incident.id, name: incident.name },
    reportId: report.id,
    createdAt: report.createdAt,
    area: fitText(redactArea(evidence.area), MAX_AREA),
    note: teamNote(evidence.note),
    ...(evidence.lang && evidence.lang !== 'en' ? { lang: evidence.lang } : {}),
    photos: evidence.photos.slice(0, TEAM_MAX_PHOTOS).map((p) => ({ base64: p.base64, width: p.width, height: p.height, ...(p.hint ? { hint: p.hint } : {}) })),
  };
}

export function buildTeamResult(req: Pick<TeamRequest, 'incident' | 'reportId'>, triage: Triage, ms: number, now = new Date()): TeamResult {
  const names = [...new Set(triage.personalNames.map((n) => n.trim()).filter(Boolean))].slice(0, MAX_NAMES);
  return {
    format: TEAM_RESULT_FORMAT,
    version: TEAM_FILE_VERSION,
    assessedAt: now.toISOString(),
    incidentId: req.incident.id,
    reportId: req.reportId,
    // The laptop read the note before redaction: its quotes stay there (the phone shows this note plain).
    triage: { ...withoutQuotes(triage), personalNames: [] },
    names,
    ms: Math.max(0, Math.round(ms)),
  };
}

/** "Try a sample request" (Command → Hand off): a fictional teammate's report. Never a file field: the UI knows. */
export const SAMPLE_REQUEST_ID = 'sample-request';

/**
 * A request made from one of the bundled samples (its drawing, note and hint), so a person with
 * Gemini Nano can try the laptop's side without a phone. The UI opens its text like a real file.
 */
export function sampleTeamRequest(
  sample: { note: string; note_es?: string; hint?: string },
  photo: { base64: string; width: number; height: number },
  lang: NoteLanguage,
  now = new Date(),
): TeamRequest {
  const es = lang === 'es' && !!sample.note_es;
  return buildTeamRequest(
    { id: 'sample-team', name: es ? 'Solicitud de ejemplo' : 'Sample request' },
    { id: SAMPLE_REQUEST_ID, createdAt: now.getTime() - 20 * 60_000 },
    { note: (es ? sample.note_es : sample.note) ?? sample.note, area: 'Juniper Lane', lang: es ? 'es' : 'en', photos: [{ ...photo, ...(sample.hint ? { hint: sample.hint } : {}) }] },
    now,
  );
}

/** File names say what a file is and which report, nothing about the house. */
export function teamFileName(kind: 'request' | 'result', reportId: string): string {
  const id = reportId.replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || 'report';
  return `lantern-${kind === 'request' ? 'assess' : 'result'}-${id}.json`;
}

// ---------- parsing an untrusted file ----------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length <= max ? v : undefined);
const int = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);
const MIN_T = Date.UTC(2020, 0, 1);
const MAX_T = Date.UTC(2100, 0, 1);

/** A JPEG in base64 starts with FF D8 FF, which encodes as "/9j/". */
function photo(v: unknown): TeamPhoto | null {
  if (!isObj(v)) return null;
  const base64 = str(v.base64, MAX_PHOTO_BASE64);
  const width = int(v.width, 1, 8192);
  const height = int(v.height, 1, 8192);
  if (!base64 || !base64.startsWith('/9j/') || !BASE64.test(base64) || !width || !height) return null;
  const hint = str(v.hint, 400);
  return { base64, width, height, ...(hint ? { hint } : {}) };
}

/** Is this text a team-laptop file at all? (Cheap: lets the hand-off import route it.) */
export function looksLikeTeamFile(text: string): boolean {
  return /"lantern-assess-(request|result|batch|batch-result)"/.test(text.slice(0, 200));
}

const isBatch = (text: string) => /"lantern-assess-batch(-result)?"/.test(text.slice(0, 200));

export function parseTeamFile(text: string): TeamFileParse {
  // A batch holds many reports' photos: it may be larger than one hand-off file.
  if (text.length > (isBatch(text) ? TEAM_BATCH_MAX_BYTES : HANDOFF_MAX_BYTES)) return { ok: false, error: 'too_big' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'not_json' };
  }
  if (!isObj(raw) || typeof raw.version !== 'number') return { ok: false, error: 'not_team_file' };
  if (raw.format === TEAM_BATCH_FORMAT || raw.format === TEAM_BATCH_RESULT_FORMAT) {
    if (raw.version > TEAM_FILE_VERSION) return { ok: false, error: 'newer_version' };
    return parseBatch(raw);
  }
  return parseOne(raw);
}

function parseBatch(raw: Record<string, unknown>): TeamFileParse {
  const items = raw.format === TEAM_BATCH_FORMAT ? raw.requests : raw.results;
  if (!Array.isArray(items) || items.length > TEAM_BATCH_MAX) return { ok: false, error: 'bad_file' };
  if (raw.format === TEAM_BATCH_FORMAT) {
    const inc = raw.incident;
    if (!isObj(inc) || typeof inc.id !== 'string' || !ID.test(inc.id) || typeof inc.name !== 'string') return { ok: false, error: 'bad_file' };
    const requests: TeamRequest[] = [];
    const maps = parseMaps(raw.maps);
    for (const it of items) {
      const p = isObj(it) ? parseOne(it) : null;
      // One report per id, all in the batch's incident.
      if (p?.ok && p.kind === 'request' && p.file.incident.id === inc.id && !requests.some((r) => r.reportId === p.file.reportId)) requests.push(p.file);
    }
    if (!requests.length) return { ok: false, error: 'bad_file' };
    return {
      ok: true,
      kind: 'batch',
      file: {
        format: TEAM_BATCH_FORMAT,
        version: TEAM_FILE_VERSION,
        exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt.slice(0, 40) : '',
        incident: requests[0]!.incident,
        requests,
        ...(maps ? { maps } : {}),
      },
      skipped: items.length - requests.length,
    };
  }
  const incidentId = typeof raw.incidentId === 'string' && ID.test(raw.incidentId) ? raw.incidentId : undefined;
  if (!incidentId) return { ok: false, error: 'bad_file' };
  const results: TeamResult[] = [];
  const pack = parseMaps(raw.maps)?.pack;
  for (const it of items) {
    const p = isObj(it) ? parseOne(it) : null;
    if (p?.ok && p.kind === 'result' && p.file.incidentId === incidentId && !results.some((r) => r.reportId === p.file.reportId)) results.push(p.file);
  }
  return {
    ok: true,
    kind: 'batch_result',
    file: {
      format: TEAM_BATCH_RESULT_FORMAT,
      version: TEAM_FILE_VERSION,
      assessedAt: typeof raw.assessedAt === 'string' ? raw.assessedAt.slice(0, 40) : '',
      incidentId,
      results,
      ...(pack ? { maps: { pack } } : {}),
    },
    skipped: items.length - results.length,
  };
}

function parseOne(raw: Record<string, unknown>): TeamFileParse {
  if ((raw.format !== TEAM_REQUEST_FORMAT && raw.format !== TEAM_RESULT_FORMAT) || typeof raw.version !== 'number') return { ok: false, error: 'not_team_file' };
  if (raw.version > TEAM_FILE_VERSION) return { ok: false, error: 'newer_version' };

  if (raw.format === TEAM_REQUEST_FORMAT) {
    const inc = raw.incident;
    const reportId = typeof raw.reportId === 'string' && ID.test(raw.reportId) ? raw.reportId : undefined;
    const createdAt = typeof raw.createdAt === 'number' && raw.createdAt >= MIN_T && raw.createdAt <= MAX_T ? raw.createdAt : undefined;
    const area = str(raw.area, MAX_AREA);
    const note = str(raw.note, MAX_NOTE);
    const lang = raw.lang === 'es' ? 'es' : undefined;
    if (!isObj(inc) || typeof inc.id !== 'string' || !ID.test(inc.id) || typeof inc.name !== 'string') return { ok: false, error: 'bad_file' };
    if (!reportId || createdAt === undefined || area === undefined || note === undefined || !Array.isArray(raw.photos)) return { ok: false, error: 'bad_file' };
    if (raw.photos.length > TEAM_MAX_PHOTOS || (raw.photos.length === 0 && !note.trim())) return { ok: false, error: 'bad_file' };
    const photos = raw.photos.map(photo);
    if (photos.some((p) => !p)) return { ok: false, error: 'bad_file' };
    return {
      ok: true,
      kind: 'request',
      file: {
        format: TEAM_REQUEST_FORMAT,
        version: TEAM_FILE_VERSION,
        exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt.slice(0, 40) : '',
        incident: { id: inc.id, name: inc.name.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80) || 'Shared incident' },
        reportId,
        createdAt,
        // Runs the same rules again: nothing in the file is trusted.
        area: redactArea(area),
        note,
        ...(lang ? { lang } : {}),
        photos: photos as TeamPhoto[],
      },
    };
  }

  const incidentId = typeof raw.incidentId === 'string' && ID.test(raw.incidentId) ? raw.incidentId : undefined;
  const reportId = typeof raw.reportId === 'string' && ID.test(raw.reportId) ? raw.reportId : undefined;
  const triage = parseTriage(raw.triage);
  const ms = typeof raw.ms === 'number' && Number.isFinite(raw.ms) && raw.ms >= 0 && raw.ms < 3_600_000 ? Math.round(raw.ms) : undefined;
  const names = Array.isArray(raw.names) && raw.names.length <= MAX_NAMES && raw.names.every((n) => typeof n === 'string' && n.length <= 60) ? (raw.names as string[]) : undefined;
  if (!incidentId || !reportId || !triage || ms === undefined || !names) return { ok: false, error: 'bad_file' };
  return {
    ok: true,
    kind: 'result',
    file: {
      format: TEAM_RESULT_FORMAT,
      version: TEAM_FILE_VERSION,
      assessedAt: typeof raw.assessedAt === 'string' ? raw.assessedAt.slice(0, 40) : '',
      incidentId,
      reportId,
      triage,
      names: names.map((n) => n.trim()).filter(Boolean),
      ms,
    },
  };
}
