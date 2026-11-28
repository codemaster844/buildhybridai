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

export type TeamFileError = 'not_json' | 'not_team_file' | 'newer_version' | 'too_big' | 'bad_file';
export type TeamFileParse = { ok: true; kind: 'request'; file: TeamRequest } | { ok: true; kind: 'result'; file: TeamResult } | { ok: false; error: TeamFileError };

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
  const head = text.slice(0, 200);
  return head.includes(TEAM_REQUEST_FORMAT) || head.includes(TEAM_RESULT_FORMAT);
}

export function parseTeamFile(text: string): TeamFileParse {
  if (text.length > HANDOFF_MAX_BYTES) return { ok: false, error: 'too_big' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'not_json' };
  }
  if (!isObj(raw) || (raw.format !== TEAM_REQUEST_FORMAT && raw.format !== TEAM_RESULT_FORMAT) || typeof raw.version !== 'number') return { ok: false, error: 'not_team_file' };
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
