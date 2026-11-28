import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Report } from '../../src/data/model';
import { seedReports } from '../../src/data/sampleTeam';
import { byUrgency, isRanked, queueAt, urgencyFactors, urgencyScore, urgencyTier } from '../../src/data/stats';
import { badNight, COPIES, isCritical, nightPool, SEED } from '../../src/demo/night';
import { nth } from '../../src/i18n';

// Run 106: the demo's "one bad night" (src/demo/night.ts). Every number the demo and the write-ups quote is pinned here,
// so a change to the seeded reports, the scripted AI or the ranking shows up as a failing test, not a stale figure.

const night = badNight();

describe('one bad night (demo only, simulated from the demo’s scripted reports)', () => {
  it('gives the figures the demo shows, from seed 1 with five copies of each report', () => {
    expect([SEED, COPIES]).toEqual([1, 5]);
    const { arrivals, ranked, last, ...figures } = night;
    expect(figures).toEqual({ n: 80, pool: 16, critical: 40, fifoLast: 79, lanternLast: 40, fifoTop10: 4, lanternTop10: 10, lastPlace: 1 });
    expect(last).toBe(arrivals[78]);
    expect(arrivals).toHaveLength(80);
    expect(ranked).toHaveLength(80);
  });

  it('is the same night on every run', () => {
    const again = badNight();
    expect(again.arrivals.map((r) => `${r.id} ${r.area}`)).toEqual(night.arrivals.map((r) => `${r.id} ${r.area}`));
    expect(again.ranked.map((r) => r.id)).toEqual(night.ranked.map((r) => r.id));
  });

  it('pools each distinct report the demo shows once, and repeats each the same number of times', () => {
    const pool = nightPool();
    const notes = pool.map((r) => r.noteRedacted);
    expect(new Set(notes).size).toBe(pool.length);
    // The two teams' nine seeded reports, the teammate's, the north team's five, and the flooded-home drawing (Maria's):
    // the tree and shingles drawings carry the same notes as Maple Court and Birch Lane, so they aren't counted twice.
    expect(pool).toHaveLength(16);
    expect(pool.filter((r) => r.id.startsWith('own')).map((r) => r.noteRedacted)).toEqual([expect.stringMatching(/^Maria \(78\) on oxygen/)]);
    const counts = new Map<string, number>();
    for (const r of night.arrivals) counts.set(r.noteRedacted ?? '', (counts.get(r.noteRedacted ?? '') ?? 0) + 1);
    expect([...counts.values()]).toEqual(Array(16).fill(COPIES));
    // Half the pool is Critical, as in the demo's own mix: the night's share is the pool's, not a choice. SOURCES lists them.
    expect(pool.filter(isCritical).map((r) => `${r.id.startsWith('own') ? 'Maria' : r.area} ${urgencyScore(r)}`)).toEqual([
      'Oak Avenue 18',
      'Garden Court Apartments 13',
      'Maple Court 9.5',
      'Cedar Park mobile homes 11',
      'Willow Street 11',
      'Ridge Road 18',
      'Ridge Road 9.5',
      'Maria 13',
    ]);
  });

  it('ranks with the code Command uses: every report ranked, one a minute, unique ids', () => {
    expect(night.arrivals.every(isRanked)).toBe(true);
    expect(new Set(night.arrivals.map((r) => r.id)).size).toBe(80);
    expect(night.arrivals.every((r, i) => i === 0 || r.createdAt > night.arrivals[i - 1].createdAt)).toBe(true);
    expect(night.ranked.map((r) => r.id)).toEqual(byUrgency(night.arrivals.filter(isRanked)).map((r) => r.id));
    // Lantern's half is true by construction: Critical is its own top tier, so its list starts with all of them.
    expect(night.ranked.slice(0, night.critical).every(isCritical)).toBe(true);
  });

  it('reads Maria’s report as her card does: 2nd of 10 beside the seeded reports', () => {
    const maria = nightPool().find((r) => r.id.startsWith('own'))!;
    expect(urgencyScore(maria)).toBe(13);
    const now = Date.UTC(2026, 0, 1);
    const queue: Report[] = [...seedReports('x', now), { ...maria, createdAt: now, updatedAt: now }];
    expect(queueAt(queue, maria.id)).toEqual([2, 10]);
  });

  it("doesn't rest on Rick's default that someone trapped is always Critical: the same set and order without it", () => {
    // The score without that floor: the trapped weight (7) is kept, only the floor at Critical goes.
    const unfloored = (r: Report) => (r.triage!.needs.includes('trapped') ? urgencyScore({ ...r, triage: { ...r.triage!, needs: r.triage!.needs.filter((n) => n !== 'trapped') } }) + 7 : urgencyScore(r));
    const critical = night.arrivals.filter((r) => unfloored(r) >= 9);
    expect(critical.map((r) => r.id)).toEqual(night.arrivals.filter(isCritical).map((r) => r.id));
    const order = [...night.arrivals].sort((a, b) => unfloored(b) - unfloored(a) || b.createdAt - a.createdAt);
    expect(order.map((r) => r.id)).toEqual(night.ranked.map((r) => r.id));
    // The one trapped report (Oak Avenue) is Critical even with the person trapped taken out altogether.
    const oak = nightPool().filter((r) => r.triage!.needs.includes('trapped'));
    expect(oak.map((r) => r.area)).toEqual(['Oak Avenue']);
    expect(urgencyTier(urgencyScore({ ...oak[0], triage: { ...oak[0].triage!, needs: [] } }))).toBe('critical');
  });

  // Run 107: the phone's band marks the Critical report that arrived 79th and gives the ranking's own reason for it.
  it('marks the report that arrived 79th: Oak Avenue, 1st on Lantern’s list by its own factors (a tie broken newest first)', () => {
    expect(night.last.area).toBe('Oak Avenue');
    expect(urgencyFactors(night.last.triage!)).toEqual(['trapped', 'destroyed', 'structural_collapse']);
    expect(urgencyScore(night.last)).toBe(18);
    // Five Oak Avenue and five Ridge Road copies score 18; the newest of them leads, and it arrived 79th.
    const top = night.ranked.filter((r) => urgencyScore(r) === 18);
    expect(top).toHaveLength(10);
    expect(night.ranked[0]).toBe(night.last);
    expect(Math.max(...top.map((r) => r.createdAt))).toBe(night.last.createdAt);
  });

  it('places that report 1st, 11th, 21st or 31st over seeds 1 to 1000: always first of its score, 1st in 276', () => {
    const places = new Map<number, number>();
    for (let s = 1; s <= 1000; s++) {
      const x = badNight(s);
      expect(x.ranked.findIndex((r) => urgencyScore(r) === urgencyScore(x.last)) + 1).toBe(x.lastPlace);
      places.set(x.lastPlace, (places.get(x.lastPlace) ?? 0) + 1);
    }
    expect(Object.fromEntries([...places].sort((a, b) => a[0] - b[0]))).toEqual({ 1: 276, 11: 231, 21: 230, 31: 263 });
  });

  it("isn't a lucky seed: over seeds 1 to 1000 the last Critical report is 72nd to 80th first come, first served", () => {
    const last: number[] = [];
    const top10: number[] = [];
    for (let s = 1; s <= 1000; s++) {
      const x = badNight(s);
      last.push(x.fifoLast);
      top10.push(x.fifoTop10);
      expect(x.lanternLast).toBe(40);
    }
    const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length / 2];
    expect([Math.min(...last), median(last), Math.max(...last)]).toEqual([72, 80, 80]);
    expect(last.filter((v) => v >= night.fifoLast).length).toBe(748);
    expect([Math.min(...top10), median(top10), Math.max(...top10)]).toEqual([0, 5, 9]);
  });

  it('is quoted with these numbers in the write-ups, labelled simulated, and SOURCES says how it is built', () => {
    const figure = `${nth(night.fifoLast)} of ${night.n}`;
    const all = `all ${night.critical} Critical`;
    for (const f of ['README.md', 'VIDEO_SCRIPT.md', 'docs/SOURCES.md']) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).toContain(figure);
      expect(text, f).toContain(all);
      expect(text, f).toMatch(/simulated from the demo['’]s scripted reports/i);
    }
    const sources = readFileSync('docs/SOURCES.md', 'utf8');
    for (const s of ['seed 1', '72nd to 80th', 'fiction', 'src/demo/night.ts', 'tests/unit/night.test.ts']) expect(sources).toContain(s);
  });
});
