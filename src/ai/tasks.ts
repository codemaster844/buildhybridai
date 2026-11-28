import type { ImageInput } from './engine';
import { EXTRACT_SCHEMA, TRIAGE_SCHEMA, TRIAGE_SCHEMA_ES } from './schemas';
import { extractJsonObject, ParseError, parseExtraction, parseTriageRead, type TriageRead } from './parse';
import type { Budget, TaskKind } from './types';
import type { Extraction } from '../data/model';

/**
 * Lantern's four AI tasks. Each has a fixed prompt + schema; the router decides where it runs.
 *
 *  task           input                 output            default route
 *  triage         photos + note         JSON (Triage)     prefer on-device; cloud only with photo consent
 *  extract        note (while typing)   JSON (chips)      on-device only (instant, free, private)
 *  sitrep         de-identified lines   Markdown stream   prefer cloud; on-device when offline
 *  secondOpinion  photos + note         JSON (Triage)     cloud only, with consent
 */

export interface TaskSpec<T> {
  kind: TaskKind;
  system: string;
  schema?: Record<string, unknown>;
  parse: (text: string) => T;
  /** Run 112: what the cloud side gets in place of `system` and `schema` for a note in Spanish (never the device). */
  cloudEs?: { system: string; schema?: Record<string, unknown> };
}

const LEVELS_GUIDE = `Damage levels (FEMA's four PDA categories, then two of Lantern's own):
- destroyed: total loss; collapsed, or not economically repairable.
- major: structural damage; needs extensive repairs before it can be lived in (failed roof or walls, foundation damage, deep flood water in living areas).
- minor: non-structural, repairable damage; likely still livable (missing shingles, broken windows, shallow water in living areas).
- affected: cosmetic or minimal damage (yard debris, water only in an unfinished basement or crawlspace).
- inaccessible: could not be reached or seen clearly.
- no_damage: no damage visible.`;

const TRIAGE_RULES = `Rules:
- Use only what is visible in the photos or stated in the note. Never invent details.
- hazards: only hazards that are visible or stated. needs: only needs stated in the note or clearly visible.
- waterLineInches: estimated flood water line above the floor in inches; 0 if no flooding or unknown.
- occupants: number of people mentioned in the note; -1 if not mentioned.
- summary: one or two plain sentences for a coordinator. No personal names, phone numbers or house numbers.
- confidence: "low" if photos are unclear, missing or contradict the note; "high" only when the damage is unambiguous.
- personalNames: every person name that appears in the note, exactly as written (used only for local redaction).
- evidence: for each need and hazard the note states, its tag and the words of the note it came from, copied exactly (a few words, never a name or a phone number). Leave out tags seen only in the photos.
- The field note may be written in English or Spanish. Always write the summary in English.`;

// Run 112: the cloud side only, for a note in Spanish, in the read the volunteer said yes to. The note it gets is
// redacted already; the app redacts the English again before it is kept.
const NOTE_ENGLISH = `- noteEnglish: the field note translated into plain English, sentence by sentence, nothing added or left out. Keep [person], [phone], [email], [id] and # exactly as written, and write any other name as [person].`;
const cloudEs = (system: string) => ({ system: `${system}\n${NOTE_ENGLISH}`, schema: TRIAGE_SCHEMA_ES as unknown as Record<string, unknown> });

const TRIAGE_SYSTEM = `You are Lantern, a damage assessment assistant for disaster response volunteers. You receive photos of a structure after a disaster (flood, storm, fire or earthquake) and the volunteer's field note. Return a JSON assessment.\n${LEVELS_GUIDE}\n${TRIAGE_RULES}`;
const SECOND_SYSTEM = `You are a senior disaster damage assessor giving an independent second opinion. Assess the photos and field note on your own; do not assume any earlier assessment was right. Return a JSON assessment.\n${LEVELS_GUIDE}\n${TRIAGE_RULES}`;

export const TRIAGE: TaskSpec<TriageRead> = {
  kind: 'triage',
  system: TRIAGE_SYSTEM,
  schema: TRIAGE_SCHEMA as unknown as Record<string, unknown>,
  parse: parseTriageRead,
  cloudEs: cloudEs(TRIAGE_SYSTEM),
};

export const SECOND_OPINION: TaskSpec<TriageRead> = {
  ...TRIAGE,
  kind: 'secondOpinion',
  system: SECOND_SYSTEM,
  cloudEs: cloudEs(SECOND_SYSTEM),
};

export const EXTRACT: TaskSpec<Extraction> = {
  kind: 'extract',
  system: `Extract facts from a disaster volunteer's field note and return JSON.
- occupants: number of people mentioned; -1 if none are mentioned.
- needs: only needs the note states (trapped, medical, power_dependent_medical such as oxygen or dialysis, mobility_assistance, shelter, water, food, pets).
- hazards: only hazards the note states.
- personalNames: person names exactly as written, with any title (Sr., Doña).
The note may be in English or Spanish. Do not guess. Empty lists are fine.`,
  schema: EXTRACT_SCHEMA as unknown as Record<string, unknown>,
  parse: parseExtraction,
};

export const SITREP: TaskSpec<string> = {
  kind: 'sitrep',
  system: `You are an emergency operations assistant. Write a concise situation report (SITREP) for the incident coordinator from de-identified damage assessment data.
Format: Markdown with exactly these sections:
## Situation
## Priority actions (next 12 hours)
## Hazards
## Resource needs
## Gaps & caveats
Under "Priority actions" use a numbered list and cite report IDs like R03. Keep it under 250 words.
Use only the data provided. Do not invent places, numbers or names. Counts must match the data.`,
  parse: (text) => {
    const t = text.trim();
    if (!t) throw new Error('Empty situation report');
    return t;
  },
};

/**
 * Not a routed task: one narrow question Gemini Nano is asked again, on the device, when its own
 * assessment says someone is trapped (see trappedCheck.ts). Read with the same photos.
 */
export const TRAPPED_CHECK = {
  system: `You check one fact in a disaster volunteer's field note, in English or Spanish, and return JSON.
trapped is true only when the note (or a photo, when there is one) shows a person cannot get out or leave on their own: stuck, pinned, on a roof or in an attic to escape water, cut off by water, unable to leave, or waiting for rescue. Someone who is at home, elderly, ill, on oxygen or without power is not trapped. quote: the words of the note that say so, copied exactly; empty when trapped is false.`,
  schema: {
    type: 'object',
    properties: { trapped: { type: 'boolean' }, quote: { type: 'string' } },
    required: ['trapped', 'quote'],
  } as Record<string, unknown>,
  parse: (text: string): boolean => {
    const trapped = (extractJsonObject(text) as { trapped?: unknown } | null)?.trapped;
    if (typeof trapped !== 'boolean') throw new ParseError('No "trapped" answer', text);
    return trapped;
  },
};

export function trappedCheckText(note: string): string {
  return `Field note: ${note.trim() || '(none)'}\nIs anyone trapped?`;
}

export function triageText(note: string, area: string, photoCount: number): string {
  return [
    `Field note: ${note.trim() || '(none)'}`,
    `Area: ${area.trim() || '(not given)'}`,
    `Photos attached: ${photoCount}`,
    'Return the JSON assessment.',
  ].join('\n');
}

export function sitrepText(payload: string): string {
  return `${payload}\n\nWrite the SITREP now.`;
}

export function limitImages(images: ImageInput[], budget?: Budget): ImageInput[] {
  if (!budget?.maxImages) return images;
  return images.slice(0, budget.maxImages);
}
