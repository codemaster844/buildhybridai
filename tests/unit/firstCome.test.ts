import { describe, expect, it } from 'vitest';
import type { DamageLevel, Need } from '../../src/data/model';
import type { ReportView } from '../../src/data/repoCore';
import { practiceReports, seedReports, teammateReport } from '../../src/data/sampleTeam';
import { byUrgency, firstCome, isRanked, latestArrival, urgencyScore } from '../../src/data/stats';

// Run 108: the line over Command's queue (src/ui/CommandView.tsx, PriorityList), worked out by `firstCome` from the
// reports in the queue: where first come, first served would put a Critical report, and where Lantern puts it.

const T0 = Date.UTC(2026, 10, 25, 22);
const MIN = 60_000;

/** A ranked report that reached the team `at` minutes after T0 (its AI's read, or with `call` only the volunteer's). */
function rep(id: string, at: number, level: DamageLevel, needs: Need[] = [], more: Partial<ReportView> = {}): ReportView {
  const triage = { damageLevel: level, structureType: 'single_family' as const, hazards: [], needs, waterLineInches: 0, occupants: -1, summary: id, confidence: 'high' as const, personalNames: [] };
  return {
    id,
    incidentId: 'i',
    authorUid: 'u',
    createdAt: T0 + at * MIN - 30_000,
    updatedAt: T0 + at * MIN,
    area: id,
    noteRedacted: id,
    photoCount: 0,
    triage,
    ai: { status: 'done', source: 'on_device', ms: 900, reason: '' },
    sync: 'synced',
    reachedAt: T0 + at * MIN,
    ...more,
  };
}

/** Four minor reports in the order they reached the team, minutes 0 to 3. */
const early = () => [0, 1, 2, 3].map((m) => rep(`minor${m}`, m, 'minor'));
const place = (rs: ReportView[], id: string) => byUrgency(rs.filter(isRanked)).findIndex((r) => r.id === id) + 1;
const said = (rs: ReportView[]) => {
  const fc = firstCome(rs);
  return fc && { id: fc[0].id, firstCome: fc[1], lantern: fc[2] };
};

describe('firstCome: the queue line, from the queue itself', () => {
  it('names the Critical report Lantern moves up most, with its place each way', () => {
    // Destroyed (5) + medical (5) = 10: Critical without any floor. It reached the team last of five.
    const q = [...early(), rep('oxygen', 4, 'destroyed', ['medical'])];
    expect(said(q)).toEqual({ id: 'oxygen', firstCome: 5, lantern: 1 });
    expect(place(q, 'oxygen')).toBe(1);
  });

  it("gives the row's own place on Lantern's list, the same list the queue shows", () => {
    // Two Critical reports: the first to arrive is 1st both ways; the later one moves from 7th to 2nd.
    const q = [rep('fire', 0, 'destroyed', ['medical']), ...early().map((r) => ({ ...r, reachedAt: r.reachedAt! + 5 * MIN, createdAt: r.createdAt + 5 * MIN })), rep('flood', 9, 'major', ['medical'])];
    q.splice(1, 0, rep('roof', 1, 'minor'));
    expect(said(q)).toEqual({ id: 'flood', firstCome: 7, lantern: 2 });
    expect(place(q, 'flood')).toBe(2);
  });

  it('picks the biggest move, and when two move as far, the one first come puts further back', () => {
    const a = rep('a', 4, 'destroyed', ['medical']); // 5th -> 1st: 4 places
    const b = rep('b', 5, 'destroyed', ['power_dependent_medical']); // 6th -> 1st or 2nd
    const q = [...early(), a, b];
    // Same score, newer first: b is 1st (6th first come, 5 places), a 2nd (5th, 3 places).
    expect(said(q)).toEqual({ id: 'b', firstCome: 6, lantern: 1 });
    const tie = [...early(), rep('c', 4, 'destroyed', ['medical'], { createdAt: T0 + 9 * MIN }), rep('d', 5, 'major', ['medical'])];
    // c is 1st (made later, so newer first; reached 5th: 4 places); d is 2nd (6th: 4 places). d came later: d.
    expect(said(tie)).toEqual({ id: 'd', firstCome: 6, lantern: 2 });
  });

  it('agrees with the row\'s "Arrived after N others": first come puts it (N + 1)th', () => {
    const q = [...early(), rep('x', 1.5, 'minor'), rep('oxygen', 4, 'destroyed', ['medical'])];
    const arrival = latestArrival(q)!;
    expect(arrival.id).toBe('oxygen');
    expect(said(q)!.firstCome).toBe(arrival.before + 1);
  });

  it('works on a phone with no signal: its own call, still waiting to sync, comes after every report that reached the team', () => {
    const call = { level: 'destroyed' as const, needs: ['medical' as const], by: 'u', at: T0 };
    const waiting = rep('door', -10, 'destroyed', [], { triage: undefined, call, sync: 'pending', reachedAt: undefined, madeOffline: true, ai: { status: 'awaiting', reason: '' } });
    // Made before the others, but it hasn't reached the team: first come, first served is 5th.
    expect(said([waiting, ...early()])).toEqual({ id: 'door', firstCome: 5, lantern: 1 });
    expect(urgencyScore(waiting)).toBe(10);
  });

  it('counts a report made earlier but with no time it reached the team by when it was made (a seeded report)', () => {
    const seeded = early().map(({ reachedAt: _, ...r }) => r);
    expect(said([...seeded, rep('oxygen', 4, 'destroyed', ['medical'])])).toEqual({ id: 'oxygen', firstCome: 5, lantern: 1 });
  });
});

describe('firstCome: nothing to say', () => {
  it('under five ranked reports', () => {
    expect(said([...early().slice(1), rep('oxygen', 4, 'destroyed', ['medical'])])).toBeUndefined();
    // A report with nothing to rank yet doesn't count toward the five.
    const unranked = rep('wait', 2.5, 'minor', [], { triage: undefined, ai: { status: 'awaiting', reason: '' } });
    expect(said([...early().slice(1), unranked, rep('oxygen', 4, 'destroyed', ['medical'])])).toBeUndefined();
  });

  it('when arrival order and Lantern agree: the Critical report came first', () => {
    expect(said([rep('oxygen', -1, 'destroyed', ['medical']), ...early()])).toBeUndefined();
  });

  it('when no report is Critical, however far one moves', () => {
    // Major (4) + shelter (2) = 6: High, 5th -> 1st.
    expect(said([...early(), rep('roof', 4, 'major', ['shelter'])])).toBeUndefined();
  });

  it('for practice or handed-off reports (their times say when they were added, not when they were made)', () => {
    expect(said([...early(), rep('oxygen', 4, 'destroyed', ['medical'], { sample: true })])).toBeUndefined();
    expect(said([...early(), rep('oxygen', 4, 'destroyed', ['medical'], { handoff: true })])).toBeUndefined();
  });

  it('below the 25 rows the queue shows', () => {
    // 25 Critical reports that came first, each made a minute before the one ahead of it so that newer-first keeps
    // them in arrival order (none moves); four minor ones; then a Critical one: 30th first come, 26th on Lantern's list.
    const top = Array.from({ length: 25 }, (_, i) => rep(`c${i}`, i, 'destroyed', ['medical', 'water'], { createdAt: T0 - i * MIN }));
    const minors = early().map((r) => ({ ...r, reachedAt: r.reachedAt! + 25 * MIN }));
    const q = [...top, ...minors, rep('late', 30, 'destroyed', ['medical'])];
    expect(place(q, 'late')).toBe(26);
    expect(said(q)).toBeUndefined();
    // The same report one place higher (one Critical report fewer above it) is on the list, and gets its line.
    expect(said(q.slice(1))).toEqual({ id: 'late', firstCome: 29, lantern: 25 });
  });
});

describe("firstCome: nothing rests on Rick's trapped floor (G)", () => {
  it('a report Critical only because someone is trapped gets no line', () => {
    // Affected (1) + trapped (7) = 8: High on its own, Critical (9) only with the floor.
    const q = [...early(), rep('trapped', 4, 'affected', ['trapped'])];
    expect([urgencyScore(q[4]), urgencyScore(q[4], false)]).toEqual([9, 8]);
    expect(place(q, 'trapped')).toBe(1);
    expect(said(q)).toBeUndefined();
  });

  it('a trapped report that is Critical on its own score still gets one', () => {
    // Minor (2) + trapped (7) = 9: Critical with or without the floor.
    const q = [...early(), rep('trapped', 4, 'minor', ['trapped'])];
    expect(said(q)).toEqual({ id: 'trapped', firstCome: 5, lantern: 1 });
  });

  it("a Critical report whose place comes from the floor (a floored report put above it) gets none; the line then says what holds without it", () => {
    // Both score 9 with the floor; newer first puts the floored one (made later) 1st. Without the floor it is 8, so 2nd.
    const floored = rep('floored', 5, 'affected', ['trapped']);
    const crit = rep('crit', 4, 'major', ['medical']); // 4 + 5 = 9, Critical either way
    const q = [...early(), crit, floored];
    expect([place(q, 'floored'), place(q, 'crit')]).toEqual([1, 2]);
    // crit is 2nd with the floor, 1st without: its place rests on the floor, so no line names it.
    expect(said(q)).toBeUndefined();
    // Take the floored report out and the same Critical report gets its line.
    expect(said([...early(), crit])).toEqual({ id: 'crit', firstCome: 5, lantern: 1 });
  });
});

describe('firstCome on the demo and practice queues (no data changed to make a line appear)', () => {
  it("the demo's seeded queue: Oak Avenue, made last of the nine, is 1st", () => {
    const seed = seedReports('i', T0);
    expect(said(seed)).toEqual({ id: 'seed012', firstCome: 9, lantern: 1 });
    expect(seed.find((r) => r.id === 'seed012')!.area).toBe('Oak Avenue');
    expect(urgencyScore(seed.find((r) => r.id === 'seed012')!, false)).toBeGreaterThanOrEqual(9);
    // The teammate's report arrives after it, and changes nothing.
    expect(said([...seed, teammateReport('i', T0 + MIN)])).toEqual({ id: 'seed012', firstCome: 9, lantern: 1 });
  });

  it('practice reports alone: nothing (they all arrived together)', () => {
    expect(said(practiceReports('i', T0))).toBeUndefined();
  });

  it('a Critical report of your own after the practice reports: its place each way', () => {
    // Destroyed + medical = 10, under the practice teams' 18, 13 and 11: 4th on Lantern's list, 10th first come.
    const own = rep('own', 1, 'destroyed', ['medical']);
    const q = [...practiceReports('i', T0), own];
    expect(said(q)).toEqual({ id: 'own', firstCome: 10, lantern: 4 });
    expect(place(q, 'own')).toBe(4);
  });

  it('a report of your own before the practice reports came first, so nothing', () => {
    expect(said([rep('own', -1, 'destroyed', ['medical']), ...practiceReports('i', T0)])).toBeUndefined();
  });
});
