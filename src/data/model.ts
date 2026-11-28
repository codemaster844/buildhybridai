/**
 * Lantern's domain model.
 *
 * Damage levels: the four categories in FEMA's Preliminary Damage Assessment pocket guide (destroyed,
 * major, minor, affected), then two of Lantern's own: "inaccessible" (the guide describes homes whose
 * damage can't be seen for loss of access, but not as a fifth category) and "no_damage".
 */

export const DAMAGE_LEVELS = ['destroyed', 'major', 'minor', 'affected', 'inaccessible', 'no_damage'] as const;
export type DamageLevel = (typeof DAMAGE_LEVELS)[number];

export const STRUCTURE_TYPES = [
  'single_family',
  'multi_family',
  'mobile_home',
  'commercial',
  'public_building',
  'road_or_bridge',
  'vehicle',
  'utility',
  'other',
] as const;
export type StructureType = (typeof STRUCTURE_TYPES)[number];

export const HAZARDS = [
  'downed_power_lines',
  'gas_leak',
  'standing_water',
  'structural_collapse',
  'fire_or_smoke',
  'debris',
  'sewage',
  'mold',
  'chemical',
  'blocked_access',
] as const;
export type Hazard = (typeof HAZARDS)[number];

export const NEEDS = [
  'trapped',
  'medical',
  'power_dependent_medical',
  'mobility_assistance',
  'shelter',
  'water',
  'food',
  'pets',
] as const;
export type Need = (typeof NEEDS)[number];

export const CONFIDENCE = ['low', 'medium', 'high'] as const;
export type Confidence = (typeof CONFIDENCE)[number];

export const LABELS: Record<DamageLevel | StructureType | Hazard | Need, string> = {
  destroyed: 'Destroyed',
  major: 'Major',
  minor: 'Minor',
  affected: 'Affected',
  inaccessible: 'Inaccessible',
  no_damage: 'No visible damage',
  single_family: 'Single-family home',
  multi_family: 'Multi-family',
  mobile_home: 'Mobile home',
  commercial: 'Commercial',
  public_building: 'Public building',
  road_or_bridge: 'Road / bridge',
  vehicle: 'Vehicle',
  utility: 'Utility',
  other: 'Other',
  downed_power_lines: 'Downed power lines',
  gas_leak: 'Gas leak',
  standing_water: 'Standing water',
  structural_collapse: 'Structural collapse',
  fire_or_smoke: 'Fire / smoke',
  debris: 'Debris',
  sewage: 'Sewage',
  mold: 'Mold',
  chemical: 'Chemical',
  blocked_access: 'Blocked access',
  trapped: 'Person trapped',
  medical: 'Medical need',
  power_dependent_medical: 'Power-dependent medical',
  mobility_assistance: 'Mobility assistance',
  shelter: 'Needs shelter',
  water: 'Needs water',
  food: 'Needs food',
  pets: 'Pets need help',
};

export const DAMAGE_HINT: Record<DamageLevel, string> = {
  destroyed: 'Total loss or not economically repairable',
  major: 'Structural damage; extensive repairs before it is livable',
  minor: 'Non-structural damage; repairable, likely livable',
  affected: 'Cosmetic or minimal damage',
  inaccessible: 'Could not be reached or assessed',
  no_damage: 'No damage visible',
};

/** Structured output of the triage task (same shape whether it ran on-device or in the cloud). */
export interface Triage {
  damageLevel: DamageLevel;
  structureType: StructureType;
  hazards: Hazard[];
  needs: Need[];
  /** Estimated flood water line above floor, in inches (0 if none/unknown). */
  waterLineInches: number;
  /** Number of people mentioned on site (-1 if unknown). */
  occupants: number;
  summary: string;
  confidence: Confidence;
  /** Person names found in the note — used locally for redaction, never stored. */
  personalNames: string[];
  /**
   * Run 87: for each need and hazard, the note's words the model read it from. Kept only where they are in the
   * stored note word for word (src/data/evidence.ts), so the card can mark them; absent when none are.
   */
  evidence?: { tag: string; quote: string }[];
}

/** Output of the live note-extraction task (chips shown while typing). */
export interface Extraction {
  occupants: number;
  needs: Need[];
  hazards: Hazard[];
  personalNames: string[];
}

export type SyncState = 'local' | 'pending' | 'synced' | 'error';

export type AiState =
  /** `via`: run on a teammate's laptop (its Gemini Nano), from photos this device sent it by file. */
  | { status: 'done'; source: 'on_device' | 'in_cloud'; ms: number; reason: string; via?: 'team_laptop' }
  | { status: 'awaiting'; reason: string }
  | { status: 'running' }
  | { status: 'failed'; error: string };

export interface GeoPoint {
  lat: number;
  lng: number;
  accuracyM?: number;
}

/** A damage report as stored in Firestore. Contains no photos and no personal names. */
export interface Report {
  id: string;
  incidentId: string;
  authorUid: string;
  createdAt: number;
  updatedAt: number;
  /** Street or landmark without house numbers (redacted locally before storage). */
  area: string;
  location?: GeoPoint;
  /** The volunteer's note after local PII redaction. */
  noteRedacted: string;
  photoCount: number;
  triage?: Triage;
  ai: AiState;
  /** Set when a volunteer confirmed or corrected the AI's damage level. */
  verified?: { by: string; at: number; aiLevel?: DamageLevel };
  /** The volunteer's own call on site, made while the report waits for AI (run 39). */
  call?: VolunteerCall;
  /**
   * Saved while this device had no signal (run 54). With the time it reached the team, the queue says on
   * its row that it was made at the door with no signal and how many reports reached the team before it.
   */
  madeOffline?: boolean;
  secondOpinion?: { triage: Triage; ms: number; agrees: boolean };
  /** Run 112: the volunteer wrote the note in Spanish. */
  noteLang?: 'es';
  /**
   * Run 112: that note in English, machine translated by Gemini in the cloud, in the same request as a read the
   * volunteer said yes to (never from the device), redacted like the note. Shown beside it; never used to rank.
   */
  noteEnglish?: string;
}

/**
 * A volunteer's own call at the door, made while the report waits for AI (a phone with no built-in model
 * and no signal): a level and needs, enums only, so it syncs at once and carries no names. The team ranks
 * the report on it. When the AI's assessment lands, the volunteer's level stands as a verification (the
 * model's kept as `verified.aiLevel`), the needs are the union, and the call stays only as a record.
 */
export interface VolunteerCall {
  level: DamageLevel;
  needs: Need[];
  by: string;
  at: number;
}

export interface Incident {
  id: string;
  name: string;
  createdAt: number;
  createdBy: string;
}

export interface Sitrep {
  id: string;
  incidentId: string;
  createdAt: number;
  markdown: string;
  source: 'on_device' | 'in_cloud';
  reportCount: number;
  includedCount: number;
  ms: number;
}
