import { DAMAGE_LEVELS, HAZARDS, LABELS, NEEDS, type DamageLevel, type Hazard, type Need, type Report, type Triage, type VolunteerCall } from './model';

/**
 * Deterministic, local triage math. Never needs AI or network, so the Command view always
 * shows accurate counts and a priority queue, even fully offline.
 */

/** Reports with a GPS fix; the others can't be placed on a map (they are in the CSV). */
export function located(reports: Report[]): Report[] {
  return reports.filter((r) => r.location && Number.isFinite(r.location.lat) && Number.isFinite(r.location.lng));
}

const LEVEL_WEIGHT: Record<DamageLevel, number> = {
  destroyed: 5,
  major: 4,
  inaccessible: 3,
  minor: 2,
  affected: 1,
  no_damage: 0,
};

const NEED_WEIGHT: Record<Need, number> = {
  trapped: 7,
  medical: 5,
  power_dependent_medical: 5,
  mobility_assistance: 2,
  shelter: 2,
  water: 1,
  food: 1,
  pets: 0.5,
};

const HAZARD_WEIGHT: Record<Hazard, number> = {
  fire_or_smoke: 4,
  gas_leak: 3,
  downed_power_lines: 3,
  structural_collapse: 3,
  chemical: 3,
  sewage: 1,
  standing_water: 1,
  blocked_access: 1,
  debris: 0.5,
  mold: 0.5,
};

export type UrgencyTier = 'critical' | 'high' | 'medium' | 'low';

/**
 * The volunteer's call as the shape the team ranks by. For ranking and counts only: it is never shown as
 * the AI's output (no structure type, summary or confidence of its own).
 */
export function callTriage(call: VolunteerCall): Triage {
  return { damageLevel: call.level, structureType: 'other', hazards: [], needs: call.needs, waterLineInches: 0, occupants: -1, summary: '', confidence: 'low', personalNames: [] };
}

/**
 * What the team ranks a report by: the AI's assessment, else the volunteer's own call at the door. Run 92: a
 * cloud second opinion (sent only with a yes or the team's policy) adds the needs and hazards it found; its
 * level never replaces the first read's (a different one asks for a check on site).
 */
export function rankedTriage(r: Pick<Report, 'triage' | 'call' | 'secondOpinion'>): Triage | undefined {
  const t = r.triage;
  const s = r.secondOpinion?.triage;
  if (!t) return r.call ? callTriage(r.call) : undefined;
  return s ? { ...t, needs: [...t.needs, ...s.needs.filter((n) => !t.needs.includes(n))], hazards: [...t.hazards, ...s.hazards.filter((h) => !t.hazards.includes(h))] } : t;
}

/** A report the team can rank: assessed by AI, or called by its volunteer while it waits. */
export function isRanked(r: Pick<Report, 'triage' | 'call'>): boolean {
  return !!(r.triage || r.call);
}

/** Only the volunteer's call so far: no AI assessment yet. */
export function calledOnly(r: Pick<Report, 'triage' | 'call'>): boolean {
  return !r.triage && !!r.call;
}

/**
 * The AI's assessment landing on a report its volunteer already called: their level stands, as a
 * verification on site (the model's kept, as a correction is), and the needs are the union.
 */
export function foldCall(call: VolunteerCall, ai: Triage): Pick<Report, 'triage' | 'verified'> {
  return {
    triage: { ...ai, damageLevel: call.level, needs: NEEDS.filter((n) => ai.needs.includes(n) || call.needs.includes(n)) },
    verified: { by: call.by, at: call.at, aiLevel: ai.damageLevel },
  };
}

/** The critical tier's floor. Someone trapped is a rescue whatever the house looks like, so never below it. */
const CRITICAL = 9;

/** `floor` off scores without Rick's trapped floor below (run 108's line must hold without it). */
export function urgencyScore(r: Pick<Report, 'triage' | 'call' | 'secondOpinion'>, floor = true): number {
  const t = rankedTriage(r);
  if (!t) return 0;
  let s = LEVEL_WEIGHT[t.damageLevel];
  for (const n of t.needs) s += NEED_WEIGHT[n] ?? 0;
  for (const h of t.hazards) s += HAZARD_WEIGHT[h] ?? 0;
  // RICK'S DEFAULT (keep or change on Nov 20): someone reported trapped is always ranked Critical,
  // whatever the damage level. A change reverts this line and the copy that states it.
  if (floor && t.needs.includes('trapped')) s = Math.max(s, CRITICAL);
  return Math.round(s * 10) / 10;
}

/** The score's three heaviest parts, heaviest first: what the result card's *Why* line names (run 83). */
export function urgencyFactors(t: Triage): (DamageLevel | Need | Hazard)[] {
  const parts: [DamageLevel | Need | Hazard, number][] = [[t.damageLevel, LEVEL_WEIGHT[t.damageLevel]]];
  for (const n of t.needs) parts.push([n, NEED_WEIGHT[n] ?? 0]);
  for (const h of t.hazards) parts.push([h, HAZARD_WEIGHT[h] ?? 0]);
  return parts
    .filter((p) => p[1] > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map((p) => p[0]);
}

export function urgencyTier(score: number): UrgencyTier {
  if (score >= CRITICAL) return 'critical';
  if (score >= 6) return 'high';
  if (score >= 3) return 'medium';
  return 'low';
}

export function byUrgency<R extends Report>(reports: R[], floor = true): R[] {
  return [...reports].sort((a, b) => urgencyScore(b, floor) - urgencyScore(a, floor) || b.createdAt - a.createdAt);
}

/** Run 103 (demo): a report's place on the incident's list (Command's R-number), and of how many ranked reports. */
export function queueAt<R extends Report>(reports: R[], id: string): [number, number] | undefined {
  const list = byUrgency(reports.filter(isRanked));
  const i = list.findIndex((r) => r.id === id) + 1;
  return i ? [i, list.length] : undefined;
}

/** What `latestArrival` reads of a report: the queue's views carry these. */
type Arriving = Pick<Report, 'id' | 'createdAt' | 'triage' | 'call' | 'madeOffline'> & {
  reachedAt?: number;
  sync?: string;
  sample?: boolean;
  handoff?: boolean;
};

/**
 * Run 108: the line over Command's queue, from the queue itself. First come, first served is the order the ranked reports
 * reached the team (`latestArrival`'s reading: `reachedAt`, or when made if that isn't known), then those still waiting
 * on this device, in the order saved; a report's place there counts only those strictly before it. Of the rows shown
 * (Lantern's first 25), the team's own reports (not practice or handed off) that are Critical, and still Critical and in
 * the same place with Rick's trapped floor taken out: the one Lantern moves up most (a tie: the one first come puts further back), as
 * [report, place first come, place on Lantern's list]. Nothing under 5 ranked reports, or when none moves up.
 */
export function firstCome<R extends Report & Arriving>(reports: R[]): [R, number, number] | undefined {
  const list = reports.filter(isRanked);
  const at = (r: R) => (r.sync == 'pending' ? 1e13 : 0) + (r.reachedAt ?? r.createdAt);
  const raw = byUrgency(list, false);
  let best: [R, number, number] | undefined;
  let most = 0;
  if (list.length > 4)
    byUrgency(list)
      .slice(0, 25)
      .forEach((r, i) => {
        const n = list.filter((o) => at(o) < at(r)).length + 1;
        // Places moved up, then (a tie) the place first come gives it; n stays far under 10,000 (the queue holds about 500).
        const k = (n - i - 1) * 1e4 + n;
        if (n > i + 1 && k > most && !r.sample && !r.handoff && raw[i] == r && urgencyScore(r, false) >= CRITICAL) (most = k), (best = [r, n, i + 1]);
      });
  return best;
}

/**
 * Run 54: the latest report to reach the team, and how many reports in the queue reached it before.
 * Measured from the report's own record, not told: only a report with a time it reached the team
 * (`reachedAt`, from the sync) is a candidate, so seeded, sample and handed-off reports never are, and
 * nothing fictional is read as when something arrived. The others count by when they reached the team,
 * or were made if that isn't known (a seeded report was already there); one still waiting on its device
 * hasn't arrived. Undefined when no report has arrived, or none was in the queue before it.
 */
export function latestArrival(reports: readonly Arriving[]): { id: string; before: number; noSignal: boolean } | undefined {
  let latest: (Arriving & { reachedAt: number }) | undefined;
  for (const r of reports)
    if (r.reachedAt !== undefined && !r.sample && !r.handoff && isRanked(r) && (!latest || r.reachedAt > latest.reachedAt)) latest = r as Arriving & { reachedAt: number };
  if (!latest) return undefined;
  const { id, reachedAt } = latest;
  const before = reports.filter((r) => r.id !== id && isRanked(r) && r.sync !== 'pending' && (r.reachedAt ?? r.createdAt) < reachedAt).length;
  return before ? { id, before, noSignal: !!latest.madeOffline } : undefined;
}

/**
 * Next 17 (run 58): how many ranked reports the list has now beyond those a situation report was written
 * from (`total`, its payload's count of the same reports), so a coordinator doesn't act on a report that
 * leaves the latest arrivals out. Practice reports count only for a practice report, so turning the
 * sample teams on doesn't make a real report look behind. 0 when there is nothing to compare.
 */
export function reportsSince(reports: readonly (Report & { sample?: boolean })[], total: number | undefined, practice: boolean): number {
  if (total === undefined) return 0;
  return Math.max(0, reports.filter((r) => isRanked(r) && (practice || !r.sample)).length - total);
}

export interface IncidentStats {
  total: number;
  assessed: number;
  awaitingAi: number;
  byLevel: Record<DamageLevel, number>;
  byNeed: Record<Need, number>;
  byHazard: Record<Hazard, number>;
  peopleReported: number;
  /** Reports (sites) with a medical or power-dependent medical need: one site counts once, whatever it lists. */
  withMedical: number;
  critical: number;
  onDevice: number;
  inCloud: number;
  verified: number;
  corrected: number;
  /** Reports with only their volunteer's call so far (no AI assessment yet): counted only with `withCalls`. */
  called: number;
  /**
   * Ranked reports (`assessed + called`) whose level came with no cloud AI (run 44): Gemini Nano on a
   * device, a team laptop's included, or the volunteer's own call. Positive evidence only: a report with
   * a cloud second opinion, or with an assessment but no finished on-device run, is not counted.
   */
  rankedNoCloud: number;
}

/**
 * Counts for a set of reports. `assessed`, the routes and the verifications are the AI's assessments only.
 * With `withCalls`, a report its volunteer called at the door while it waits for AI counts too, by its
 * call, in the levels, needs, medical sites and the critical tier (so someone called trapped is counted
 * critical with no AI), and in `called`; it adds no hazards, people or structure type.
 */
export function computeStats(reports: Report[], withCalls = false): IncidentStats {
  const zero = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
  const s: IncidentStats = {
    total: reports.length,
    assessed: 0,
    awaitingAi: 0,
    byLevel: zero(DAMAGE_LEVELS),
    byNeed: zero(NEEDS),
    byHazard: zero(HAZARDS),
    peopleReported: 0,
    withMedical: 0,
    critical: 0,
    onDevice: 0,
    inCloud: 0,
    verified: 0,
    corrected: 0,
    called: 0,
    rankedNoCloud: 0,
  };
  for (const r of reports) {
    if (r.ai.status === 'awaiting' || r.ai.status === 'failed') s.awaitingAi++;
    if (r.ai.status === 'done') {
      if (r.ai.source === 'on_device') s.onDevice++;
      else s.inCloud++;
    }
    const t = r.triage ? rankedTriage(r) : withCalls && r.call ? callTriage(r.call) : undefined;
    if (!t) continue;
    if (r.triage) s.assessed++;
    else s.called++;
    if (!r.secondOpinion && (r.triage ? r.ai.status === 'done' && r.ai.source === 'on_device' : true)) s.rankedNoCloud++;
    s.byLevel[t.damageLevel]++;
    for (const n of t.needs) s.byNeed[n]++;
    for (const h of t.hazards) s.byHazard[h]++;
    if (t.occupants > 0) s.peopleReported += t.occupants;
    if (t.needs.includes('medical') || t.needs.includes('power_dependent_medical')) s.withMedical++;
    if (urgencyTier(urgencyScore(r)) === 'critical') s.critical++;
    if (r.triage && r.verified) {
      s.verified++;
      if (r.verified.aiLevel && r.verified.aiLevel !== t.damageLevel) s.corrected++;
    }
  }
  return s;
}

/** One compact, de-identified line per report for the situation-report prompt. */
export function reportLine(r: Report, index: number): string {
  const id = `R${String(index + 1).padStart(2, '0')}`;
  const area = `area: ${r.area || 'unspecified'}`;
  if (!r.triage && r.call) {
    // Same positions as an assessed line (id, level, structure, area), so a reader of either parses both.
    const needs = r.call.needs.length ? [`needs: ${r.call.needs.join(', ')}`] : [];
    return [id, r.call.level, 'structure_unknown', area, ...needs, `"volunteer's call on site; not yet assessed by AI"`].join(' | ');
  }
  const t = rankedTriage(r)!;
  const parts = [id, t.damageLevel, t.structureType, area];
  if (t.needs.length) parts.push(`needs: ${t.needs.join(', ')}`);
  if (t.hazards.length) parts.push(`hazards: ${t.hazards.join(', ')}`);
  if (t.waterLineInches > 0) parts.push(`water ~${t.waterLineInches}in`);
  if (t.occupants > 0) parts.push(`people: ${t.occupants}`);
  if (r.verified) parts.push('volunteer-verified');
  const note = t.summary.replace(/\s+/g, ' ').slice(0, 160);
  return `${parts.join(' | ')} | "${note}"`;
}

export interface SitrepPayload {
  /** Exactly what will be sent to the model (shown to the user before sending). */
  text: string;
  included: number;
  total: number;
  bytes: number;
  /** The report behind each detail line, in order (never sent: the preview marks the viewer's own). */
  ids: string[];
}

/**
 * A payload's text in pieces, its detail lines apart, so a view can mark some of them (the viewer's own
 * reports) without changing a byte: the pieces joined are the text. The detail lines follow the header's
 * blank line, one per id; a marked line carries its report's id. Anything after the next blank line (the
 * request's last line) stays unmarked. If the lines don't match the ids one to one, the text comes back
 * whole and unmarked.
 */
export function payloadPieces(text: string, ids: readonly string[], marked: (id: string) => boolean): { text: string; id?: string }[] {
  const whole = [{ text }];
  const start = text.indexOf('\n\n');
  if (start < 0 || !ids.length) return whole;
  const from = start + 2;
  const stop = text.indexOf('\n\n', from);
  const end = stop < 0 ? text.length : stop;
  const lines = text.slice(from, end).split('\n');
  if (lines.length !== ids.length) return whole;
  const pieces: { text: string; id?: string }[] = [{ text: text.slice(0, from) }];
  const plain = (t: string) => {
    const last = pieces[pieces.length - 1];
    if (last.id === undefined) last.text += t;
    else pieces.push({ text: t });
  };
  lines.forEach((line, i) => {
    if (i > 0) plain('\n');
    if (marked(ids[i])) pieces.push({ text: line, id: ids[i] });
    else plain(line);
  });
  if (end < text.length) plain(text.slice(end));
  return pieces;
}

/**
 * Which of the viewer's own reports the payload box opens at: the newest whose note had a name taken out
 * (its stored note says [person]), as its line shows the need without the name; else the newest. Only
 * reports in the payload count.
 */
export function payloadOpensAt(mine: readonly Pick<Report, 'id' | 'createdAt' | 'noteRedacted'>[], ids: readonly string[]): string | undefined {
  const inPayload = mine.filter((r) => ids.includes(r.id)).sort((a, b) => b.createdAt - a.createdAt);
  return (inPayload.find((r) => r.noteRedacted.includes('[person]')) ?? inPayload[0])?.id;
}

/**
 * Build the situation-report input: aggregate counts for ALL assessed reports, plus detail
 * lines for the most urgent `maxItems`. Contains no photos, no names, no house numbers,
 * no coordinates — only what a coordinator needs.
 */
export function buildSitrepPayload(incidentName: string, reports: Report[], maxItems: number, now = Date.now()): SitrepPayload {
  // Assessed by AI, or called at the door by the volunteer while it waits (run 39): both are ranked.
  const assessed = reports.filter(isRanked);
  const stats = computeStats(assessed, true);
  const ranked = byUrgency(assessed).slice(0, Math.max(0, maxItems));
  const levelLine = DAMAGE_LEVELS.filter((l) => stats.byLevel[l] > 0)
    .map((l) => `${LABELS[l]}: ${stats.byLevel[l]}`)
    .join(', ');
  const needLine = NEEDS.filter((n) => stats.byNeed[n] > 0)
    .map((n) => `${LABELS[n]}: ${stats.byNeed[n]}`)
    .join(', ');
  const hazardLine = HAZARDS.filter((h) => stats.byHazard[h] > 0)
    .map((h) => `${LABELS[h]}: ${stats.byHazard[h]}`)
    .join(', ');
  const header = [
    `Incident: ${incidentName}`,
    `Generated: ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    `Assessed structures: ${stats.assessed} (awaiting AI: ${reports.length - stats.assessed})`,
    ...(stats.called ? [`Called on site, awaiting AI: ${stats.called} (the volunteer's own level and needs; in the counts below)`] : []),
    `By damage level: ${levelLine || 'none'}`,
    `Needs reported: ${needLine || 'none'}`,
    `Hazards reported: ${hazardLine || 'none'}`,
    `People reported on site: ${stats.peopleReported}`,
    ranked.length < assessed.length
      ? `Detail lines: the ${ranked.length} most urgent of ${assessed.length} reports (counts above cover all).`
      : assessed.length === 1
        ? 'Detail lines: the one report.'
        : `Detail lines: all ${assessed.length} reports.`,
  ].join('\n');
  const text = `${header}\n\n${ranked.map((r, i) => reportLine(r, i)).join('\n')}`;
  return { text, included: ranked.length, total: assessed.length, bytes: new TextEncoder().encode(text).length, ids: ranked.map((r) => r.id) };
}
