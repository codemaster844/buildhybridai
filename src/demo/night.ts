import { parseTriage } from '../ai/parse';
import { TRIAGE, triageText } from '../ai/tasks';
import type { Report } from '../data/model';
import { sampleHandoffReports, seedReports, teammateReport } from '../data/sampleTeam';
import { byUrgency, urgencyScore, urgencyTier } from '../data/stats';
import manifest from '../../public/samples/manifest.json';
import { scriptedRespond } from './scripted';

/**
 * Run 106 (demo build only): "one bad night", a surge replayed from the demo's own fictional reports. Not field data.
 * The pool is every distinct report the demo shows: the two teams' seeded reports, the teammate's, the north team's
 * hand-off file, and each sample drawing whose note isn't already a seeded report's (only the flooded home, Maria's),
 * read by the demo's scripted AI through the app's own prompt and parser. Five copies of each arrive in an order shuffled
 * by a seeded generator (fixed seed, so every run gives the same night), one a minute. First-come is that order; Lantern's
 * is `byUrgency`, the code Command's queue uses. Urgent means Lantern's Critical tier (score 9 or more): see
 * docs/SOURCES.md, part 6, and tests/unit/night.test.ts, which pins every number here.
 */
export const COPIES = 5;
export const SEED = 1;

const T0 = Date.UTC(2026, 0, 1);

/** The demo's distinct reports, each once. */
export function nightPool(): Report[] {
  const team = [...seedReports('night', T0), teammateReport('night', T0), ...sampleHandoffReports('night', T0)];
  const notes = new Set(team.map((r) => r.noteRedacted));
  const own = manifest.samples
    .filter((s) => !notes.has(s.note))
    .map((s, i): Report => {
      const text = [triageText(s.note, s.area, 1), `Photo 1 shows: ${s.hint}`].join('\n');
      return { ...team[0], id: `own${i}`, authorUid: 'demo-you', area: s.area, noteRedacted: s.note, triage: parseTriage(scriptedRespond(TRIAGE.system, text)), verified: undefined, secondOpinion: undefined };
    });
  return [...team, ...own];
}

/** mulberry32: a small seeded generator, so the order is the same on every load and in the tests. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Night {
  /** Reports in the night, and how many distinct ones they were built from. */
  n: number;
  pool: number;
  /** Reports in Lantern's Critical tier. */
  critical: number;
  /** The place of the last Critical report: first-come, and on Lantern's list. */
  fifoLast: number;
  lanternLast: number;
  /** Run 107: where Lantern lists the Critical report that arrived last (place fifoLast), and that report. */
  lastPlace: number;
  last: Report;
  /** Critical reports among the first 10: first-come, and on Lantern's list. */
  fifoTop10: number;
  lanternTop10: number;
  /** The night in arrival order, and as Lantern lists it. */
  arrivals: Report[];
  ranked: Report[];
}

export const isCritical = (r: Report) => urgencyTier(urgencyScore(r)) === 'critical';

export function badNight(seed = SEED, copies = COPIES): Night {
  const pool = nightPool();
  const order = Array.from({ length: pool.length * copies }, (_, i) => pool[i % pool.length]);
  const next = random(seed);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const arrivals = order.map((r, i) => ({ ...r, id: `night${i + 1}`, createdAt: T0 + i * 60_000, updatedAt: T0 + i * 60_000 }));
  const ranked = byUrgency(arrivals);
  const last = (list: Report[]) => list.reduce((at, r, i) => (isCritical(r) ? i + 1 : at), 0);
  const top10 = (list: Report[]) => list.slice(0, 10).filter(isCritical).length;
  const fifoLast = last(arrivals);
  return {
    n: arrivals.length,
    pool: pool.length,
    critical: arrivals.filter(isCritical).length,
    fifoLast,
    lanternLast: last(ranked),
    lastPlace: ranked.indexOf(arrivals[fifoLast - 1]) + 1,
    last: arrivals[fifoLast - 1],
    fifoTop10: top10(arrivals),
    lanternTop10: top10(ranked),
    arrivals,
    ranked,
  };
}
