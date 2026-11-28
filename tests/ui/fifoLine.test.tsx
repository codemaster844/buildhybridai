import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/preact';
import type { DamageLevel, Need } from '../../src/data/model';
import type { ReportView } from '../../src/data/repoCore';
import { practiceReports, seedReports } from '../../src/data/sampleTeam';
import { setUiLang } from '../../src/i18n';
import { PriorityList } from '../../src/ui/CommandView';

// Run 108: the sentence Command's queue shows over its rows (src/data/stats.ts firstCome), word for word, and that it
// names the row it is about by the R-number that row shows.

const T0 = Date.UTC(2026, 10, 25, 22);
const MIN = 60_000;

function rep(id: string, at: number, level: DamageLevel, needs: Need[] = [], more: Partial<ReportView> = {}): ReportView {
  const triage = { damageLevel: level, structureType: 'single_family' as const, hazards: [], needs, waterLineInches: 0, occupants: -1, summary: id, confidence: 'high' as const, personalNames: [] };
  return {
    id,
    incidentId: 'i',
    authorUid: 'u',
    createdAt: T0 + at * MIN,
    updatedAt: T0 + at * MIN,
    area: `${id} street`,
    noteRedacted: id,
    photoCount: 0,
    triage,
    ai: { status: 'awaiting', reason: '' },
    sync: 'synced',
    reachedAt: T0 + at * MIN,
    ...more,
  };
}

const minors = (n: number) => Array.from({ length: n }, (_, m) => rep(`minor${m}`, m, 'minor'));
const line = (reports: ReportView[]) => render(<PriorityList reports={reports} />).container.querySelector('.prio__fifo')?.textContent;
// Run 111: the line under the strip that says how the two orders are worked out.
const how = (reports: ReportView[]) => render(<PriorityList reports={reports} />).container.querySelector('.fifo .fifo__how')?.textContent;
const row = (reports: ReportView[], rank: string) =>
  [...render(<PriorityList reports={reports} />).container.querySelectorAll('.prio__item')].find((li) => li.querySelector('.prio__rank')?.textContent === rank)?.querySelector('.prio__area')?.textContent;

afterEach(() => {
  cleanup();
  setUiLang('en');
});

describe("Command's queue line (first come, first served against Lantern's order)", () => {
  it('says where each order puts the report, and names its row', () => {
    const q = [...minors(11), rep('oxygen', 12, 'destroyed', ['medical'])];
    expect(line(q)).toBe('First come, first served would put R01, a Critical report, 12th. Lantern puts it 1st.');
    expect(row(q, 'R01')).toBe('oxygen street');
    expect(how(q)).toBe('First come: the order these reports reached the team. Lantern: needs, hazards and damage added up in code, not by an AI.');
  });

  it('for a row lower on the list', () => {
    const q = [rep('fire', 0, 'destroyed', ['medical', 'water']), rep('gas', 1, 'destroyed', ['medical', 'water']), ...minors(20).map((r) => ({ ...r, reachedAt: r.reachedAt! + 2 * MIN })), rep('flood', 30, 'major', ['medical'])];
    expect(line(q)).toBe('First come, first served would put R03, a Critical report, 23rd. Lantern puts it 3rd.');
    expect(row(q, 'R03')).toBe('flood street');
  });

  it('in Spanish', () => {
    setUiLang('es');
    expect(line([...minors(4), rep('oxygen', 4, 'destroyed', ['medical'])])).toBe('Por orden de llegada, R01, un informe crítico, iría 5.º. Lantern lo pone 1.º.');
    expect(how([...minors(4), rep('oxygen', 4, 'destroyed', ['medical'])])).toBe('Por orden de llegada: el orden en que estos informes llegaron al equipo. Lantern: necesidades, peligros y daños sumados en código, no por una IA.');
  });

  it("on the demo's seeded queue", () => {
    expect(line(seedReports('i', T0))).toBe('First come, first served would put R01, a Critical report, 9th. Lantern puts it 1st.');
  });

  it('is not there when there is nothing to say', () => {
    // Too few reports; the orders agree; practice reports alone; Critical only by the trapped floor.
    expect(line([...minors(3), rep('oxygen', 4, 'destroyed', ['medical'])])).toBeUndefined();
    expect(line([rep('oxygen', -1, 'destroyed', ['medical']), ...minors(6)])).toBeUndefined();
    expect(line(practiceReports('i', T0))).toBeUndefined();
    expect(line([...minors(6), rep('trapped', 7, 'affected', ['trapped'])])).toBeUndefined();
    expect(how([...minors(6), rep('trapped', 7, 'affected', ['trapped'])])).toBeUndefined();
  });
});
