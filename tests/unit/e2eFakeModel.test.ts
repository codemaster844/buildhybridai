import { describe, expect, it } from 'vitest';
import { fakeRespond, NOTES, OFF_SCRIPT } from '../../e2e/fakeModel';
import { EXTRACT, SECOND_OPINION, SITREP, TRIAGE, triageText, sitrepText } from '../../src/ai/tasks';
import { buildSitrepPayload } from '../../src/data/stats';
import type { Report } from '../../src/data/model';

// The e2e harness scripts model output; make sure it speaks the app's real formats so a failing
// e2e run points at the app, not at the harness.
describe('e2e scripted model', () => {
  it('produces triage JSON the app parses without repair', () => {
    const levels = Object.fromEntries(
      Object.entries(NOTES).map(([k, note]) => [k, TRIAGE.parse(fakeRespond(TRIAGE.system, triageText(note, 'Elm Street', 1)))]),
    );
    expect(levels.flood.damageLevel).toBe('major');
    expect(levels.flood.needs).toContain('power_dependent_medical');
    expect(levels.flood.personalNames).toEqual(['Maria']);
    expect(levels.trapped.damageLevel).toBe('destroyed');
    expect(levels.trapped.needs).toContain('trapped');
    expect(levels.shingles.damageLevel).toBe('minor');
    expect(levels.basement.damageLevel).toBe('affected');
    for (const t of Object.values(levels)) expect(t.confidence).toBe('high'); // high = no repair needed
  });

  it('produces extraction JSON and a SITREP with the required sections', () => {
    const ex = EXTRACT.parse(fakeRespond(EXTRACT.system, NOTES.tree));
    expect(ex.occupants).toBe(3);
    expect(ex.needs).toContain('mobility_assistance');

    const reports: Report[] = Object.values(NOTES).map((note, i) => ({
      id: `r${i}`,
      incidentId: 'x',
      authorUid: 'u',
      createdAt: i,
      updatedAt: i,
      area: 'Elm Street',
      noteRedacted: '',
      photoCount: 0,
      ai: { status: 'done', source: 'on_device', ms: 1, reason: '' },
      triage: TRIAGE.parse(fakeRespond(TRIAGE.system, triageText(note, 'Elm Street', 0))),
    }));
    const md = SITREP.parse(fakeRespond(SITREP.system, sitrepText(buildSitrepPayload('Riverside', reports, 30).text)));
    for (const h of ['## Situation', '## Priority actions (next 12 hours)', '## Hazards', '## Resource needs', '## Gaps & caveats']) expect(md).toContain(h);
    expect(md).toMatch(/^5 structures assessed in Riverside/m);
    expect(md).toContain('1. R01 (destroyed');
  });
});

// The video recorder's off-script takes (LANTERN_TEST_PERTURB): the parsers repair a lot, so check
// that each mode really does what its name says, or a take meant to test a failure tests nothing.
describe('off-script model answers for the video recorder', () => {
  const only = (r: { when: string }) => [TRIAGE, SECOND_OPINION, EXTRACT, SITREP].filter((t) => t.system.includes(r.when));

  it('each one matches exactly the task it is meant for', () => {
    for (const r of [...OFF_SCRIPT['triage-invalid'], ...OFF_SCRIPT['triage-error'], ...OFF_SCRIPT['triage-low']]) expect(only(r)).toEqual([TRIAGE]);
    for (const r of OFF_SCRIPT['extract-fail']) expect(only(r)).toEqual([EXTRACT]);
  });

  it('the invalid answers fail to parse; the low one parses to another level, at low confidence', () => {
    expect(() => EXTRACT.parse(OFF_SCRIPT['extract-fail'][0].text)).toThrow();
    expect(() => TRIAGE.parse(OFF_SCRIPT['triage-invalid'][0].text)).toThrow();
    expect(OFF_SCRIPT['triage-error'][0].fail).toBeTruthy();
    const scripted = TRIAGE.parse(fakeRespond(TRIAGE.system, triageText(NOTES.flood, 'Elm Street', 1)));
    const low = TRIAGE.parse(OFF_SCRIPT['triage-low'][0].text);
    expect(low.confidence).toBe('low');
    expect(low.damageLevel).not.toBe(scripted.damageLevel);
  });
});
