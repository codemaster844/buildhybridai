import { CONFIDENCE, DAMAGE_LEVELS, HAZARDS, NEEDS, STRUCTURE_TYPES, type DamageLevel, type Triage } from '../data/model';
import { parseTriage } from './parse';
import type { NoteLanguage } from './types';

/**
 * Diagnostics' on-device check: Lantern's bundled samples (fictional notes with drawings) through
 * the real triage prompt, on this device's Gemini Nano only, one at a time. It answers what the
 * availability lines cannot: does Gemini Nano on this machine return usable JSON for Lantern's
 * prompt, how long it takes, and whether it finds the names that redaction depends on.
 *
 * The reference level is what Lantern's FEMA guide gives each sample's note (and what the demo's
 * scripted model returns). A drawing is not ground truth, so a different level is reported as
 * "differs from the reference", not as wrong. Nothing is stored or queued, and the report gives
 * counts, levels and enum values, never the notes or the names.
 *
 * The check runs only where Lantern routes to Gemini Nano, which means text and image input
 * (device.ts probes both). A device with text but no image input shows up in the report's
 * capability lines instead (text (en) available, text+image (en) unavailable).
 */

export interface SampleEntry {
  file: string;
  label: string;
  label_es?: string;
  hint?: string;
  note: string;
  note_es?: string;
}

export interface SelfCheckCase {
  /** English, as the report prints it; `label_es` for the Spanish interface. */
  label: string;
  label_es?: string;
  file: string;
  hint?: string;
  note: string;
  lang: NoteLanguage;
  /** The level Lantern's damage guide gives this note. */
  reference?: DamageLevel;
  /** Person names in the note, for the names count (never printed). */
  names: string[];
}

/** Per sample file: the guide's level, and the names in its English and Spanish notes. */
export const SELF_CHECK_REFERENCE: Record<string, { level: DamageLevel; names: string[]; names_es: string[] }> = {
  'illustration-flood.jpg': { level: 'major', names: ['Maria'], names_es: ['Doña Rosa'] },
  'illustration-tree-on-roof.jpg': { level: 'major', names: [], names_es: [] },
  'illustration-roof-shingles.jpg': { level: 'minor', names: [], names_es: [] },
};

/** Every name in every sample note: taken out of any output the report quotes. */
const SAMPLE_NAMES = [...new Set(Object.values(SELF_CHECK_REFERENCE).flatMap((r) => [...r.names, ...r.names_es]))];

/** Every bundled sample in English, then the first one with a Spanish note in Spanish. */
export function selfCheckCases(samples: SampleEntry[]): SelfCheckCase[] {
  const out: SelfCheckCase[] = samples.map((s) => {
    const ref = SELF_CHECK_REFERENCE[s.file];
    return { label: s.label, label_es: s.label_es, file: s.file, hint: s.hint, note: s.note, lang: 'en', reference: ref?.level, names: ref?.names ?? [] };
  });
  const es = samples.find((s) => s.note_es);
  if (es?.note_es) {
    const ref = SELF_CHECK_REFERENCE[es.file];
    out.push({ label: es.label, label_es: es.label_es, file: es.file, hint: es.hint, note: es.note_es, lang: 'es', reference: ref?.level, names: ref?.names_es ?? [] });
  }
  return out;
}

export type JsonQuality = 'clean' | 'repaired' | 'invalid';

const short = (v: unknown) => JSON.stringify(v)?.slice(0, 28) ?? String(v);

/**
 * How usable the raw model output was: "clean" when it is a bare JSON object whose fields all use
 * the schema's values; "repaired" when Lantern's parser had to unwrap it or map or drop a value;
 * "invalid" when nothing usable came back. `issues` names what was repaired (field names and enum
 * values only, never free text).
 */
export function triageQuality(raw: string): { quality: JsonQuality; issues: string[] } {
  try {
    parseTriage(raw);
  } catch {
    return { quality: 'invalid', issues: [raw.trim() ? 'no usable JSON object' : 'empty output'] };
  }
  const issues: string[] = [];
  let obj: Record<string, unknown> | null = null;
  try {
    const v = JSON.parse(raw.trim());
    if (v && typeof v === 'object' && !Array.isArray(v)) obj = v as Record<string, unknown>;
  } catch {
    /* repaired below */
  }
  if (!obj) {
    issues.push('JSON wrapped in prose or a code fence');
    // The parser found an object inside: check its fields too.
    try {
      const inner = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1);
      const v = JSON.parse(inner);
      if (v && typeof v === 'object') obj = v as Record<string, unknown>;
    } catch {
      /* the parser's own repair found it; field checks are skipped */
    }
  }
  if (obj) {
    const inEnum = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
    if (!inEnum(DAMAGE_LEVELS, obj.damageLevel)) issues.push(`damageLevel ${short(obj.damageLevel)}`);
    if (obj.structureType !== undefined && !inEnum(STRUCTURE_TYPES, obj.structureType)) issues.push(`structureType ${short(obj.structureType)}`);
    if (!inEnum(CONFIDENCE, obj.confidence)) issues.push(`confidence ${short(obj.confidence)}`);
    if (typeof obj.summary !== 'string' || !obj.summary.trim()) issues.push('no summary');
    for (const [key, list] of [
      ['hazards', HAZARDS],
      ['needs', NEEDS],
    ] as const) {
      const v = obj[key];
      if (v === undefined) continue;
      if (!Array.isArray(v)) issues.push(`${key} not a list`);
      else for (const x of v) if (!inEnum(list, x)) issues.push(`${key} ${short(x)}`);
    }
    if (obj.personalNames !== undefined && !Array.isArray(obj.personalNames)) issues.push('personalNames not a list');
  }
  return { quality: issues.length ? 'repaired' : 'clean', issues: issues.slice(0, 6) };
}

export interface SelfCheckRun {
  ok: boolean;
  ms: number;
  /** The model's raw text, when an answer came back (parsed or not). */
  raw: string | null;
  triage?: Triage;
  cause?: string;
  detail?: string;
}

export interface SelfCheckRow {
  case: SelfCheckCase;
  photos: number;
  /** Undefined: not run (stopped first). */
  run?: SelfCheckRun;
}

export interface SelfCheckSummary {
  ran: number;
  answered: number;
  clean: number;
  matches: number;
  /** Runs with a reference level that answered. */
  compared: number;
  medianMs: number | null;
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

export function summarize(rows: SelfCheckRow[]): SelfCheckSummary {
  const ran = rows.filter((r) => r.run);
  const answered = ran.filter((r) => r.run!.ok && r.run!.triage);
  const compared = answered.filter((r) => r.case.reference);
  return {
    ran: ran.length,
    answered: answered.length,
    clean: ran.filter((r) => r.run!.raw !== null && triageQuality(r.run!.raw).quality === 'clean').length,
    matches: compared.filter((r) => r.run!.triage!.damageLevel === r.case.reference).length,
    compared: compared.length,
    medianMs: median(answered.map((r) => r.run!.ms)),
  };
}

/** How many of the note's names the model returned in personalNames (case-insensitive). */
export function namesFound(c: SelfCheckCase, t: Triage): number {
  const got = t.personalNames.map((n) => n.toLowerCase());
  return c.names.filter((n) => got.some((g) => g.includes(n.toLowerCase()) || n.toLowerCase().includes(g))).length;
}

/**
 * Whether the coordinator summary still holds a sample name. The prompt asks for none, and Lantern
 * redacts the names the model listed from its summary too (parse.ts), so this is a name the model
 * wrote but didn't list: one that would have synced.
 */
export function summaryNamesSomeone(t: Triage): boolean {
  const sum = t.summary.toLowerCase();
  return SAMPLE_NAMES.some((n) => sum.includes(n.toLowerCase()));
}

/** A short excerpt of invalid output, with the sample's names taken out. */
export function excerpt(raw: string, names: string[], max = 160): string {
  let t = raw.replace(/\s+/g, ' ').trim();
  for (const n of names) t = t.split(n).join('[name]');
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const list = (xs: readonly string[]) => (xs.length ? xs.join(',') : '-');

/** The plain-text lines Diagnostics appends to its report (`now`: when the report is built). */
export function selfCheckLines(rows: SelfCheckRow[], o: { simulated: boolean; stopped: boolean; at: number; now: number }): string[] {
  const lines: string[] = [];
  const when = Math.max(0, Math.round((o.now - o.at) / 60_000));
  lines.push(
    `On-device check (${when ? `${when} min ago` : 'just now'}): ${rows.length} bundled fictional samples, on this device only, nothing kept${o.simulated ? '. SIMULATED by the demo: scripted output, not Gemini Nano' : ''}`,
  );
  const width = Math.max(...rows.map((r) => r.case.label.length)) + 1;
  let quoted = false;
  for (const r of rows) {
    const head = `  ${`${r.case.label}`.padEnd(width)} ${r.case.lang} ${r.photos ? `${r.photos} photo` : 'no photo'}`;
    const run = r.run;
    if (!run) {
      lines.push(`${head} · not run (stopped)`);
      continue;
    }
    const q = run.raw !== null ? triageQuality(run.raw) : null;
    if (!run.ok || !run.triage) {
      const why = `FAIL ${run.cause ?? 'error'}${run.detail ? ` (${run.detail.slice(0, 120)})` : ''}`;
      let line = `${head} · ${secs(run.ms)} · ${why}`;
      if (q) line += ` · JSON ${q.quality}${q.issues.length ? ` (${q.issues.join(', ')})` : ''}`;
      lines.push(line);
      if (run.raw !== null && q?.quality === 'invalid') {
        lines.push(`    output: ${run.raw.trim() ? `"${excerpt(run.raw, SAMPLE_NAMES)}"` : '(empty)'}`);
        quoted = true;
      }
      continue;
    }
    const t = run.triage;
    const level = r.case.reference ? (t.damageLevel === r.case.reference ? `${t.damageLevel} (as the reference)` : `${t.damageLevel} (differs from the reference, ${r.case.reference})`) : t.damageLevel;
    lines.push(
      `${head} · ${secs(run.ms)} · JSON ${q?.quality ?? 'clean'}${q?.issues.length ? ` (${q.issues.join(', ')})` : ''} · ${level} · confidence ${t.confidence} · names ${namesFound(r.case, t)}/${r.case.names.length}`,
    );
    lines.push(
      `    hazards ${list(t.hazards)} · needs ${list(t.needs)} · water ${t.waterLineInches} in · occupants ${t.occupants < 0 ? '-' : t.occupants} · name left in the summary: ${summaryNamesSomeone(t) ? 'YES' : 'no'}`,
    );
  }
  const s = summarize(rows);
  lines.push(
    `  Summary: ${s.answered}/${rows.length} answered${o.stopped ? ' (stopped)' : ''} · ${s.clean} clean JSON · ${s.matches}/${s.compared} as the reference · median ${s.medianMs === null ? '-' : secs(s.medianMs)}`,
  );
  if (quoted) lines.push('  Model output is quoted only where a sample got invalid JSON (fictional notes, names taken out).');
  return lines;
}
