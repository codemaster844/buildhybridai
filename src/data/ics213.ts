import { DAMAGE_LEVELS, HAZARDS, LABELS, NEEDS, type Report } from './model';
import { byUrgency, calledOnly, computeStats, isRanked, rankedTriage, urgencyScore, urgencyTier } from './stats';

/**
 * The team leader's report to the EOC, without AI.
 *
 * CERT field forms go to the team leader, who totals them and passes the totals on by phone, by
 * radio or by Winlink, usually on an ICS 213 General Message. These numbers have to be exact, so
 * they come from code, never from a model: the same counts the Command view shows. The text uses
 * the ICS 213 field numbers so a radio operator can read it out or paste it into a Winlink form.
 *
 * Like the SITREP, it holds no names and no house numbers. Unlike the SITREP (which goes to a
 * cloud model), it may give GPS fixes for the most urgent structures: it goes to responders.
 */

export interface Ics213Input {
  incidentName: string;
  reports: Report[];
  to: string;
  from: string;
  now?: Date;
  /** Practice reports are mixed in: the message says so in its subject and first line. */
  practice?: boolean;
  /** How many most-urgent structures to list (default 5). */
  top?: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** ICS forms: date as month/day/year, time on the 24-hour clock (local). */
export function icsDate(d: Date): string {
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
}
export function icsTime(d: Date): string {
  return `${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function counts<K extends string>(keys: readonly K[], by: Record<K, number>, label: (k: K) => string): string {
  return keys
    .filter((k) => by[k] > 0)
    .map((k) => `${label(k)} ${by[k]}`)
    .join(', ');
}

/** The message body (field 7). */
export function ics213Body(input: Omit<Ics213Input, 'to' | 'from'>): string {
  const now = input.now ?? new Date();
  // With the volunteers' own calls on reports still waiting for AI (run 39), as Command counts them.
  const s = computeStats(input.reports, true);
  const lines: string[] = [];
  if (input.practice) lines.push('PRACTICE: includes fictional sample reports. Not a real incident.');
  lines.push(`Damage assessment summary as of ${icsDate(now)} ${icsTime(now)}.`);
  const waiting = s.total - s.assessed - s.called;
  lines.push(
    `Structures reported: ${s.total}. Assessed: ${s.assessed}.${s.called ? ` Called on site by a volunteer, awaiting AI: ${s.called}.` : ''}${waiting ? ` Awaiting assessment: ${waiting}.` : ''}`,
  );
  if (s.assessed + s.called) {
    lines.push(`${DAMAGE_LEVELS.map((l) => `${LABELS[l]} ${s.byLevel[l]}`).join(', ')}.${s.called ? ` Includes the ${s.called} called on site.` : ''}`);
    lines.push(`Verified on site by a volunteer: ${s.verified} of ${s.assessed}.`);
    const needs = counts(NEEDS, s.byNeed, (n) => LABELS[n]);
    lines.push(`People reported on site: ${s.peopleReported}.${needs ? ` Needs: ${needs}.` : ''}`);
    const hazards = counts(HAZARDS, s.byHazard, (h) => LABELS[h]);
    lines.push(`Hazards: ${hazards || 'none reported'}.`);
    const urgent = byUrgency(input.reports.filter((r) => isRanked(r) && urgencyTier(urgencyScore(r)) !== 'low')).slice(0, input.top ?? 5);
    if (urgent.length) {
      lines.push('Most urgent:');
      urgent.forEach((r, i) => {
        const t = rankedTriage(r)!;
        const what = [...t.needs.map((n) => LABELS[n].toLowerCase()), ...t.hazards.map((h) => LABELS[h].toLowerCase())].slice(0, 4);
        const at = r.location ? ` (${r.location.lat.toFixed(5)}, ${r.location.lng.toFixed(5)})` : '';
        const who = calledOnly(r) ? " (volunteer's call, awaiting AI)" : '';
        lines.push(`${i + 1}. ${r.area || 'Unspecified area'}${at}: ${LABELS[t.damageLevel]}${who}${what.length ? `; ${what.join(', ')}` : ''}.`);
      });
    }
    const areas = new Map<string, number>();
    for (const r of input.reports) if (isRanked(r)) areas.set(r.area || 'unspecified', (areas.get(r.area || 'unspecified') ?? 0) + 1);
    const top = [...areas.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const shown = top.slice(0, 6);
    const rest = top.slice(6).reduce((n, [, c]) => n + c, 0);
    lines.push(`By street: ${shown.map(([a, c]) => `${a} ${c}`).join(', ')}${rest ? `, other ${rest}` : ''}.`);
  }
  lines.push('De-identified: no names or house numbers. Full list on request (CSV, KML).');
  return lines.join('\n');
}

/** The whole message, ICS 213 fields numbered, as plain text for radio, Winlink or e-mail. */
export function ics213Text(input: Ics213Input): string {
  const now = input.now ?? new Date();
  const s = computeStats(input.reports, true);
  const n = s.assessed + s.called;
  const subject = `${input.practice ? 'PRACTICE: ' : ''}Damage assessment, ${n} structure${n === 1 ? '' : 's'} (${s.byLevel.destroyed} destroyed, ${s.byLevel.major} major)`;
  return [
    'GENERAL MESSAGE (ICS 213)',
    `1. Incident Name: ${input.incidentName}`,
    `2. To (Name and Position): ${input.to.trim() || '____'}`,
    `3. From (Name and Position): ${input.from.trim() || '____'}`,
    `4. Subject: ${subject}`,
    `5. Date: ${icsDate(now)}`,
    `6. Time: ${icsTime(now)}`,
    '7. Message:',
    ics213Body({ ...input, now }),
    '8. Approved by: Name: ____  Signature: ____  Position/Title: ____',
    '',
  ].join('\n');
}

/**
 * One text message (160 characters or fewer): a text often gets through when calls and data
 * don't. Abbreviations follow the damage levels: DES, MAJ, MIN, AFF, INAC.
 */
export function smsSummary(input: Omit<Ics213Input, 'to' | 'from' | 'top'>, max = 160): string {
  const now = input.now ?? new Date();
  const s = computeStats(input.reports, true);
  const name = input.incidentName.replace(/\s+/g, ' ').trim();
  const levels = `DES ${s.byLevel.destroyed} MAJ ${s.byLevel.major} MIN ${s.byLevel.minor} AFF ${s.byLevel.affected}${s.byLevel.inaccessible ? ` INAC ${s.byLevel.inaccessible}` : ''}`;
  const people = [
    s.byNeed.trapped && `trapped ${s.byNeed.trapped}`,
    s.withMedical && `medical ${s.withMedical}`, // sites, like "trapped": one site with both medical needs counts once
  ].filter(Boolean);
  const hazards = [s.byHazard.gas_leak && `gas ${s.byHazard.gas_leak}`, s.byHazard.downed_power_lines && `lines down ${s.byHazard.downed_power_lines}`, s.byHazard.fire_or_smoke && `fire ${s.byHazard.fire_or_smoke}`].filter(
    Boolean,
  );
  const tail = [`${s.assessed} assessed${s.called ? ` +${s.called} called` : ''}: ${levels}.`, people.length ? `${people.join(', ')}.` : '', hazards.length ? `${hazards.join(', ')}.` : ''].filter(Boolean).join(' ');
  const head = `${input.practice ? 'PRACTICE ' : ''}${icsDate(now).slice(0, 5)} ${icsTime(now)}`;
  // The incident name gives way first if the message is too long.
  const room = max - head.length - tail.length - 3;
  const shortName = room >= 4 ? (name.length > room ? `${name.slice(0, room - 1)}…` : name) : '';
  return (shortName ? `${shortName} ${head}: ${tail}` : `${head}: ${tail}`).slice(0, max);
}
