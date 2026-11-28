import {
  CONFIDENCE,
  DAMAGE_LEVELS,
  HAZARDS,
  NEEDS,
  STRUCTURE_TYPES,
  type Confidence,
  type DamageLevel,
  type Extraction,
  type Hazard,
  type Need,
  type StructureType,
  type Triage,
} from '../data/model';
import { redact } from '../data/redact';

/**
 * Defensive parsing of model output.
 *
 * Both engines are asked for schema-constrained JSON, but small models occasionally wrap JSON in
 * prose or code fences, use a synonym instead of an enum value, or drop a field. We repair what is
 * safely repairable and lower confidence when we had to guess, so the router can suggest a
 * second opinion.
 */

export class ParseError extends Error {
  constructor(message: string, readonly raw: string) {
    super(message);
    this.name = 'ParseError';
  }
}

/** Extract the first top-level JSON object from text (handles ```json fences and leading prose). */
export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through */
  }
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    try {
      return JSON.parse(fence[1].trim());
    } catch {
      /* fall through */
    }
  }
  const start = trimmed.indexOf('{');
  if (start === -1) throw new ParseError('No JSON object in model output', text);
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const candidate = trimmed.slice(start, i + 1);
        try {
          return JSON.parse(candidate);
        } catch {
          // Last resort: remove trailing commas.
          try {
            return JSON.parse(candidate.replace(/,\s*([}\]])/g, '$1'));
          } catch {
            throw new ParseError('Malformed JSON in model output', text);
          }
        }
      }
    }
  }
  throw new ParseError('Unterminated JSON in model output', text);
}

const norm = (s: unknown) =>
  String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-/]+/g, '_');

const DAMAGE_SYNONYMS: Record<string, DamageLevel> = {
  total_loss: 'destroyed',
  collapsed: 'destroyed',
  severe: 'major',
  significant: 'major',
  moderate: 'minor',
  light: 'affected',
  minimal: 'affected',
  cosmetic: 'affected',
  none: 'no_damage',
  no: 'no_damage',
  undamaged: 'no_damage',
  unknown: 'inaccessible',
  not_accessible: 'inaccessible',
};

const HAZARD_SYNONYMS: Record<string, Hazard> = {
  power_lines: 'downed_power_lines',
  live_wires: 'downed_power_lines',
  electrical: 'downed_power_lines',
  gas: 'gas_leak',
  flooding: 'standing_water',
  flood: 'standing_water',
  water: 'standing_water',
  collapse: 'structural_collapse',
  fire: 'fire_or_smoke',
  smoke: 'fire_or_smoke',
  blocked_road: 'blocked_access',
};

const NEED_SYNONYMS: Record<string, Need> = {
  oxygen: 'power_dependent_medical',
  dialysis: 'power_dependent_medical',
  medication: 'medical',
  injury: 'medical',
  injured: 'medical',
  housing: 'shelter',
  wheelchair: 'mobility_assistance',
  elderly: 'mobility_assistance',
  animals: 'pets',
};

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], synonyms: Record<string, T> = {}): T | undefined {
  const v = norm(value);
  if ((allowed as readonly string[]).includes(v)) return v as T;
  if (synonyms[v]) return synonyms[v];
  return undefined;
}

function pickEnumList<T extends string>(value: unknown, allowed: readonly T[], synonyms: Record<string, T> = {}): T[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' && value ? value.split(',') : [];
  const out: T[] = [];
  for (const item of list) {
    const v = pickEnum(item, allowed, synonyms);
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

function pickInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function pickNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => String(v ?? '').trim())
    .filter((v) => v.length >= 2 && v.length <= 60)
    .slice(0, 20);
}

const lower = (c: Confidence): Confidence => (c === 'high' ? 'medium' : 'low');

/** Run 87: each tag's quote from the note (checked against the stored note later). Anything malformed drops. */
function pickEvidence(value: unknown): { tag: string; quote: string }[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((v) => {
      const e = (v ?? {}) as { tag?: unknown; quote?: unknown };
      const tag = pickEnum(e.tag, NEEDS, NEED_SYNONYMS) ?? pickEnum(e.tag, HAZARDS, HAZARD_SYNONYMS);
      const quote = typeof e.quote === 'string' ? e.quote.trim() : '';
      return tag && quote && quote.length <= 80 ? [{ tag, quote }] : [];
    })
    .slice(0, 12);
}

export function parseTriage(text: string): Triage {
  const obj = extractJsonObject(text) as Record<string, unknown>;
  if (!obj || typeof obj !== 'object') throw new ParseError('Model output is not an object', text);
  let repaired = false;

  let damageLevel = pickEnum(obj.damageLevel, DAMAGE_LEVELS, DAMAGE_SYNONYMS);
  if (!damageLevel) {
    damageLevel = 'inaccessible';
    repaired = true;
  }
  let structureType: StructureType | undefined = pickEnum(obj.structureType, STRUCTURE_TYPES, {
    house: 'single_family',
    home: 'single_family',
    apartment: 'multi_family',
    trailer: 'mobile_home',
    business: 'commercial',
    road: 'road_or_bridge',
    bridge: 'road_or_bridge',
    car: 'vehicle',
  });
  if (!structureType) {
    structureType = 'other';
    if (obj.structureType !== undefined) repaired = true;
  }
  const summaryRaw = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  if (!summaryRaw) repaired = true;
  const personalNames = pickNames(obj.personalNames);
  let confidence = pickEnum(obj.confidence, CONFIDENCE) ?? 'low';
  if (repaired) confidence = lower(confidence);
  const evidence = pickEvidence(obj.evidence);

  return {
    damageLevel,
    structureType,
    hazards: pickEnumList(obj.hazards, HAZARDS, HAZARD_SYNONYMS),
    needs: pickEnumList(obj.needs, NEEDS, NEED_SYNONYMS),
    waterLineInches: pickInt(obj.waterLineInches, 0, 0, 240),
    occupants: pickInt(obj.occupants, -1, -1, 500),
    // The summary is the model's own words, and on the device it read the note's names: it gets the
    // note's redaction too, since it syncs and goes into the cloud's situation report ("no names").
    summary: (summaryRaw ? redact(summaryRaw, personalNames).text : 'No summary returned.').slice(0, 600),
    confidence,
    personalNames,
    ...(evidence.length ? { evidence } : {}),
  };
}

/** Run 112: a read and, from the cloud for a Spanish note (TRIAGE_SCHEMA_ES), the note in English. Never stored inside a triage. */
export type TriageRead = Triage & { noteEnglish?: string };

export function parseTriageRead(text: string): TriageRead {
  const t = parseTriage(text);
  const e = (extractJsonObject(text) as Record<string, unknown>).noteEnglish;
  return typeof e === 'string' && e.trim() ? { ...t, noteEnglish: e.trim().slice(0, 4000) } : t;
}

export function parseExtraction(text: string): Extraction {
  const obj = extractJsonObject(text) as Record<string, unknown>;
  if (!obj || typeof obj !== 'object') throw new ParseError('Model output is not an object', text);
  return {
    occupants: pickInt(obj.occupants, -1, -1, 500),
    needs: pickEnumList(obj.needs, NEEDS, NEED_SYNONYMS),
    hazards: pickEnumList(obj.hazards, HAZARDS, HAZARD_SYNONYMS),
    personalNames: pickNames(obj.personalNames),
  };
}
