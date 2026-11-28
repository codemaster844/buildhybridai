import type { DamageLevel, GeoPoint, Hazard, Need, StructureType } from './model';
import type { ReportView } from './repoCore';

/**
 * Two fictional volunteer teams' reports from one flood, already de-identified the way Lantern
 * stores them (no names, no house numbers, no photos).
 * - The phone demo seeds its incident with them (src/demo/seed.ts).
 * - The hosted app offers them as practice reports on an incident where no other team has
 *   reported yet (Command → "Add sample reports"), so a coordinator's view and a situation report
 *   can be tried by one person. Those copies are marked `sample`, live only in that browser and
 *   are never uploaded.
 */

const HOME: GeoPoint = { lat: 40.8506, lng: -74.1365 };

interface SeedSpec {
  min: number; // minutes ago
  team: string;
  area: string;
  d: [number, number]; // lat/lng offset
  level: DamageLevel;
  structure: StructureType;
  needs?: Need[];
  hazards?: Hazard[];
  water?: number;
  people?: number;
  summary: string;
  note: string;
  photos: number;
  source?: 'on_device' | 'in_cloud';
  confidence?: 'low' | 'medium' | 'high';
  verified?: boolean;
  second?: DamageLevel;
}

const SEED: SeedSpec[] = [
  {
    min: 14, team: 'team-2', area: 'Oak Avenue', d: [0.004, -0.006], level: 'destroyed', structure: 'single_family',
    needs: ['trapped'], hazards: ['structural_collapse', 'gas_leak'], people: 1,
    summary: 'Roof and back wall caved in over the bedroom; an older man is stuck there and answers neighbors; gas meter hissing.',
    note: 'Roof and back wall caved in over the bedroom. Older man stuck in there, neighbors can hear him. Gas meter hissing by the porch.', photos: 2,
  },
  {
    min: 22, team: 'team-3', area: 'Garden Court Apartments', d: [-0.0012, 0.0041], level: 'major', structure: 'multi_family',
    needs: ['power_dependent_medical', 'shelter'], hazards: ['standing_water', 'sewage'], water: 18, people: 14,
    summary: 'Ground-floor units flooded about 18 in; elevator out; two residents rely on oxygen and have no power.',
    note: 'Ground floor units flooded ~18 in, sewage smell. Elevator out. Two residents on oxygen, no power. 14 residents still inside.', photos: 3,
    verified: true,
  },
  {
    min: 31, team: 'team-2', area: 'Mill Street', d: [0.0021, 0.0012], level: 'major', structure: 'single_family',
    needs: ['mobility_assistance'], hazards: ['standing_water'], water: 36, people: 3,
    summary: 'About 3 ft of water on the first floor; family of 3 sheltering upstairs, one uses a wheelchair.',
    note: 'About 3 ft of water on the first floor. Family of 3 upstairs, [person] uses a wheelchair. Call [phone] for the daughter.', photos: 2,
    source: 'in_cloud', second: 'major',
  },
  {
    min: 38, team: 'team-3', area: 'Maple Court', d: [-0.005, -0.003], level: 'major', structure: 'single_family',
    needs: ['mobility_assistance'], hazards: ['downed_power_lines', 'debris'], people: 3,
    summary: 'Large tree on the roof and a cracked kitchen wall; downed power line in the driveway.',
    note: 'Large oak fell on the roof, kitchen wall cracked. 3 people inside, one uses a wheelchair. Downed power line in the driveway.', photos: 1,
  },
  {
    min: 47, team: 'team-2', area: 'Cedar Park mobile homes', d: [0.0058, 0.0052], level: 'destroyed', structure: 'mobile_home',
    hazards: ['chemical', 'structural_collapse'],
    summary: 'Mobile home pushed off its foundation; propane tank leaking; nobody home.',
    note: 'Trailer pushed off its piers, frame bent. Propane tank leaking. Nobody home per neighbor.', photos: 2,
  },
  {
    min: 56, team: 'team-3', area: 'Passaic Avenue', d: [-0.0028, 0.0068], level: 'minor', structure: 'commercial',
    hazards: ['debris'], water: 4,
    summary: 'Storefront glass broken and about 4 in of water at the entrance; no one inside.',
    note: 'Corner store, front glass broken, about 4 inches of water at the door. Closed, no one inside.', photos: 1,
    confidence: 'medium',
  },
  {
    min: 63, team: 'team-2', area: 'Birch Lane', d: [0.001, 0.007], level: 'minor', structure: 'single_family', people: 4,
    summary: 'Missing shingles on the north side and two broken windows; family of 4 safe with neighbors.',
    note: 'Shingles missing on the north side and two broken windows. Family of 4 is fine, staying with neighbors.', photos: 2,
    verified: true,
  },
  {
    min: 71, team: 'team-3', area: 'River Road', d: [-0.003, 0.002], level: 'affected', structure: 'single_family',
    hazards: ['standing_water', 'debris'], water: 0,
    summary: 'Water in the unfinished basement only, about 6 in; yard full of debris.',
    note: 'Water in the unfinished basement only, about 6 inches. Yard full of debris.', photos: 1,
  },
  {
    min: 84, team: 'team-2', area: 'Elm Street near the school', d: [0.0068, -0.0018], level: 'inaccessible', structure: 'single_family',
    hazards: ['blocked_access', 'debris'],
    summary: 'Road blocked by downed trees; the house could not be reached.',
    note: 'Road blocked by two downed trees, could not reach the house. Lights on upstairs.', photos: 1,
    confidence: 'low',
  },
];

/**
 * A third fictional team on the north side, cut off from the network: its reports arrive as a
 * hand-off file (Command → Hand off → "Try a sample file"), the way a team leader would collect
 * them by Quick Share or Bluetooth when there is no signal at all.
 */
const NORTH_TEAM: SeedSpec[] = [
  {
    min: 95, team: 'team-4', area: 'Ridge Road', d: [0.0092, -0.0046], level: 'destroyed', structure: 'single_family',
    needs: ['medical', 'shelter'], hazards: ['structural_collapse', 'downed_power_lines'], people: 2,
    summary: 'House slid off its foundation on the slope; an older couple got out, one with a leg injury; lines down across the road.',
    note: 'House slid off the foundation on the slope. Older couple got out, [person] hurt her leg. Power lines down across Ridge Road.', photos: 2,
    verified: true,
  },
  {
    min: 102, team: 'team-4', area: 'Ridge Road', d: [0.0087, -0.0038], level: 'major', structure: 'single_family',
    needs: ['power_dependent_medical'], hazards: ['debris'], people: 1,
    summary: 'Roof torn open over the bedrooms; the resident uses a home dialysis machine and has had no power since last night.',
    note: 'Roof torn open over the bedrooms. Resident on home dialysis, no power since last night.', photos: 2,
  },
  {
    min: 110, team: 'team-4', area: 'Hilltop Church', d: [0.0101, -0.0021], level: 'affected', structure: 'public_building',
    needs: ['water', 'food'], people: 23,
    summary: 'Church hall in use as an informal shelter for 23 people; minor wind damage; running low on water and food.',
    note: 'Church hall is an informal shelter, 23 people. Some siding off. Low on water and food.', photos: 1,
  },
  {
    min: 118, team: 'team-4', area: 'Quarry Lane bridge', d: [0.0079, -0.0058], level: 'inaccessible', structure: 'road_or_bridge',
    hazards: ['blocked_access', 'standing_water'],
    summary: 'Bridge approach washed out; Quarry Lane cut off; at least four homes beyond it not reached.',
    note: 'Bridge approach washed out. Quarry Lane cut off, at least 4 homes past it we could not reach.', photos: 1,
    confidence: 'medium',
  },
  {
    min: 126, team: 'team-4', area: 'Summit Avenue', d: [0.0096, -0.0012], level: 'minor', structure: 'mobile_home',
    needs: ['pets'], hazards: ['debris'], people: 1,
    summary: 'Skirting and an awning torn off; the owner is staying, with three cats.',
    note: 'Skirting and awning torn off. Owner staying put with 3 cats.', photos: 1,
  },
];

/** How many reports the sample hand-off file holds. */
export const SAMPLE_HANDOFF_COUNT = NORTH_TEAM.length;

/**
 * The north team's reports for a sample hand-off file: practice copies (ids and authors marked
 * sample-), timed relative to `now` and placed around `center` like the practice reports.
 */
export function sampleHandoffReports(incidentId: string, now: number, center?: GeoPoint): ReportView[] {
  return NORTH_TEAM.map((s, i) => toReport(s, incidentId, now, 51 + i, true, center ?? HOME));
}

/** The teammate report that arrives a little after the demo opens (shows realtime sync). */
const TEAMMATE: SeedSpec = {
  min: 0, team: 'team-3', area: 'Willow Street', d: [-0.0042, 0.0009], level: 'major', structure: 'single_family',
  needs: ['medical', 'pets'], hazards: ['standing_water', 'mold'], water: 30, people: 2,
  summary: 'About 30 in of water inside; an older resident needs insulin kept cold; two dogs on the porch.',
  note: 'About 30 in of water inside, mold starting. [person] needs insulin kept cold, fridge is out. Two dogs on the porch.', photos: 2,
};

function toReport(s: SeedSpec, incidentId: string, now: number, i: number, practice = false, center = HOME): ReportView {
  const at = now - s.min * 60_000;
  const source = s.source ?? 'on_device';
  const triage = {
    damageLevel: s.level,
    structureType: s.structure,
    hazards: s.hazards ?? [],
    needs: s.needs ?? [],
    waterLineInches: s.water ?? 0,
    occupants: s.people ?? -1,
    summary: s.summary,
    confidence: s.confidence ?? 'high',
    personalNames: [],
  };
  return {
    id: `${practice ? 'sample-' : ''}seed${String(i).padStart(2, '0')}${s.team.slice(-1)}`,
    incidentId,
    authorUid: practice ? `sample-${s.team}` : s.team,
    createdAt: at,
    updatedAt: at,
    area: s.area,
    location: { lat: +(center.lat + s.d[0]).toFixed(5), lng: +(center.lng + s.d[1]).toFixed(5), accuracyM: 6 + (i % 4) * 3 },
    noteRedacted: s.note,
    photoCount: s.photos,
    triage,
    ai:
      source === 'on_device'
        ? { status: 'done', source, ms: 900 + ((i * 137) % 600), reason: 'On-device model ready; photos stay on this device.' }
        : { status: 'done', source, ms: 1800 + ((i * 211) % 700), reason: 'Using the cloud because Gemini Nano is not set up on this device (photo consent given).' },
    verified: s.verified ? { by: s.team, at: at + 120_000, aiLevel: s.level } : undefined,
    secondOpinion: s.second ? { triage: { ...triage, damageLevel: s.second }, ms: 2300, agrees: s.second === s.level } : undefined,
    sync: 'synced',
    ...(practice ? { sample: true } : {}),
  };
}


/** The demo's seeded team reports. */
export function seedReports(incidentId: string, now: number): ReportView[] {
  return SEED.map((s, i) => toReport(s, incidentId, now, i + 1));
}

/** The teammate report that arrives a little after the demo opens (shows realtime sync). */
export function teammateReport(incidentId: string, now: number): ReportView {
  return toReport(TEAMMATE, incidentId, now, 99);
}

/** How many practice reports `practiceReports` returns. */
export const PRACTICE_COUNT = SEED.length;

/**
 * Practice copies for the hosted app, timed relative to `now` and placed around `center` (the
 * volunteer's own last GPS fix, so the relative map keeps a sensible scale).
 */
export function practiceReports(incidentId: string, now: number, center?: GeoPoint): ReportView[] {
  // Run 54: in this browser's queue from when they were added (`now`), not from their fictional times, so a
  // report of the visitor's that reached the team earlier never reads as arriving after them. As samples,
  // they are never the latest arrival themselves (`latestArrival`).
  return SEED.map((s, i) => ({ ...toReport(s, incidentId, now, i + 1, true, center ?? HOME), reachedAt: now }));
}
