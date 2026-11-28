import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { createController } from '../../src/app/controller';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import type { DeviceAvailability } from '../../src/ai/types';
import { DAMAGE_LEVELS, NEEDS, type Triage } from '../../src/data/model';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo, type ReportView } from '../../src/data/repoCore';
import { reportsToCsv, reportsToKml } from '../../src/data/export';
import { buildHandoff, parseHandoff } from '../../src/data/handoff';
import { ics213Body, ics213Text, smsSummary } from '../../src/data/ics213';
import { buildSitrepPayload, computeStats, foldCall, reportLine, urgencyScore, urgencyTier } from '../../src/data/stats';
import { scriptedRespond } from '../../src/demo/scripted';
import { setUiLang } from '../../src/i18n';

/**
 * Run 39. A phone with no built-in model, offline: the report waits for AI, and until now the team saw
 * only its place and status. The volunteer can set the level and needs themselves at the door; the team
 * ranks and counts that call (someone called trapped is critical) while it waits, and when the AI's
 * assessment lands, the volunteer's level stands, as a verification on site, and the needs are joined.
 */

const AI: Triage = {
  damageLevel: 'destroyed',
  structureType: 'single_family',
  hazards: ['downed_power_lines'],
  needs: ['shelter'],
  waterLineInches: 0,
  occupants: 2,
  summary: 'Oak through the roof; the back bedroom open to the sky.',
  confidence: 'medium',
  personalNames: [],
};
const PHOTO = { blob: new Blob(['x'], { type: 'image/jpeg' }), mimeType: 'image/jpeg' as const, base64: 'AAAA', width: 10, height: 10 };

class Engine implements InferenceEngine {
  device: DeviceAvailability = 'unsupported';
  calls: EngineRequest[] = [];
  next: (() => Promise<EngineResult>)[] = [];
  async generate(req: EngineRequest): Promise<EngineResult> {
    this.calls.push(req);
    const step = this.next.shift();
    if (step) return step();
    return { text: JSON.stringify(AI), source: 'in_cloud', cloudBytes: 0 };
  }
  async deviceAvailability() {
    return this.device;
  }
  async initializeDevice() {}
}

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(f: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error('timed out');
    await tick();
  }
}

async function setup(engine = new Engine()) {
  const repo = new MemoryRepo();
  let n = 0;
  let t = 1_000_000;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `rep${++n}abcdef`, now: () => (t += 1000) });
  c.actions.setOnline(true);
  c.actions.setUser('volunteer-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'volunteer-1' });
  repo.watchReports('incident01', (r, full) => c.actions.setReports(r, full));
  repo.watchOwnReports('incident01', 'volunteer-1', (r) => c.actions.setOwnReports(r));
  await c.actions.refreshDevice();
  return { c, repo, engine };
}

/** No built-in model and no signal: the report is saved and waits. */
async function waiting(c: Awaited<ReturnType<typeof setup>>['c']) {
  c.actions.setOnline(false);
  const id = (await c.actions.assess({ photos: [PHOTO], note: 'Oak on the roof. Mr. Ortiz is trapped in the back bedroom.', area: 'Hawthorn Drive' }))!;
  expect(c.state.reports.value.find((r) => r.id === id)?.ai.status).toBe('awaiting');
  return id;
}

const view = (id: string, over: Partial<ReportView> = {}): ReportView => ({
  id,
  incidentId: 'incident01',
  authorUid: 'volunteer-1',
  createdAt: 1,
  updatedAt: 1,
  area: 'Hawthorn Drive',
  noteRedacted: '',
  photoCount: 1,
  ai: { status: 'awaiting', reason: 'offline' },
  sync: 'synced',
  ...over,
});

beforeEach(() => setUiLang('en'));

describe("the volunteer's call at the door (run 39)", () => {
  it('ranks a report called trapped as critical while it waits for AI, with no AI and nothing but the level and needs', async () => {
    const { c, repo } = await setup();
    const id = await waiting(c);
    await c.actions.setCall(id, 'major', ['trapped', 'mobility_assistance']);
    const saved = repo.reports.get(id)!;
    expect(saved.call).toMatchObject({ level: 'major', needs: ['trapped', 'mobility_assistance'], by: 'volunteer-1' });
    expect(saved.triage).toBeUndefined();
    expect(JSON.stringify(saved.call)).not.toMatch(/Ortiz/);

    const shown = c.state.incidentReports.value.find((r) => r.id === id)!;
    expect(urgencyTier(urgencyScore(shown))).toBe('critical');
    const s = computeStats(c.state.incidentReports.value, true);
    expect(s).toMatchObject({ assessed: 0, called: 1, critical: 1, awaitingAi: 1, onDevice: 0, inCloud: 0, peopleReported: 0, rankedNoCloud: 1 });
    expect(s.byLevel.major).toBe(1);
    expect(s.byNeed.trapped).toBe(1);
    // Without calls, the counts are the AI's alone, as before.
    expect(computeStats(c.state.incidentReports.value)).toMatchObject({ assessed: 0, called: 0, critical: 0 });
  });

  it("joins the situation report's payload as a line in the same positions, marked as the volunteer's call", async () => {
    const { c } = await setup();
    const id = await waiting(c);
    await c.actions.setCall(id, 'major', ['trapped']);
    const p = buildSitrepPayload('Riverside Flood', c.state.incidentReports.value, 10, Date.UTC(2026, 10, 19));
    expect(p.ids).toEqual([id]);
    expect(p.text).toContain('Assessed structures: 0 (awaiting AI: 1)');
    expect(p.text).toContain('Called on site, awaiting AI: 1');
    expect(p.text).toContain(`R01 | major | structure_unknown | area: Hawthorn Drive | needs: trapped | "volunteer's call on site; not yet assessed by AI"`);
    expect(p.text).not.toMatch(/Ortiz|Oak on the roof/);
    // The scripted writer reads it like any line, and says the count is a call, not missing.
    const md = scriptedRespond('Write a situation report', p.text);
    expect(md).toContain('plus 1 called on site by a volunteer');
    expect(md).toContain('R01 (major, Hawthorn Drive): rescue the person trapped.');
    expect(md).toContain("counted from the volunteer's call at the door");
    expect(md).not.toContain('not in these counts');
  });

  it("keeps the volunteer's level when the AI's assessment lands, as a verification, and joins the needs", async () => {
    const { c, repo } = await setup();
    c.actions.setSessionConsent('granted');
    const id = await waiting(c);
    await c.actions.setCall(id, 'major', ['trapped']);
    c.actions.setOnline(true);
    await until(() => repo.reports.get(id)?.ai.status === 'done');
    const r = repo.reports.get(id)!;
    expect(r.triage?.damageLevel).toBe('major');
    expect(r.triage?.needs).toEqual(['trapped', 'shelter']);
    expect(r.triage?.hazards).toEqual(['downed_power_lines']);
    expect(r.verified).toMatchObject({ by: 'volunteer-1', aiLevel: 'destroyed' });
    expect(r.call?.level).toBe('major'); // kept as the record of what was called at the door
    const s = computeStats(c.state.incidentReports.value, true);
    expect(s).toMatchObject({ assessed: 1, called: 0, verified: 1, corrected: 1, inCloud: 1, rankedNoCloud: 0 }); // the cloud's answer moves it out
  });

  it('keeps a call made while the model was still running', async () => {
    const engine = new Engine();
    let release!: () => void;
    engine.next.push(() => new Promise<EngineResult>((ok) => (release = () => ok({ text: JSON.stringify(AI), source: 'in_cloud', cloudBytes: 0 }))));
    const { c, repo } = await setup(engine);
    c.actions.setSessionConsent('granted');
    const id = await waiting(c);
    c.actions.setOnline(true); // the background pass runs it
    await until(() => engine.calls.length === 1);
    await c.actions.setCall(id, 'minor', ['pets']);
    expect(repo.reports.get(id)?.call?.level).toBe('minor');
    release();
    await until(() => repo.reports.get(id)?.ai.status === 'done');
    const r = repo.reports.get(id)!;
    expect(r.triage?.damageLevel).toBe('minor');
    expect(r.triage?.needs).toEqual(['shelter', 'pets']);
    expect(r.verified?.aiLevel).toBe('destroyed');
  });

  it("after the AI's assessment, a call is a verification with the needs added; never on someone else's report", async () => {
    const { c, repo } = await setup();
    c.actions.setSessionConsent('granted');
    const id = (await c.actions.assess({ photos: [PHOTO], note: 'Oak on the roof.', area: 'Hawthorn Drive' }))!;
    expect(repo.reports.get(id)?.triage?.damageLevel).toBe('destroyed');
    await c.actions.setCall(id, 'major', ['medical']);
    const r = repo.reports.get(id)!;
    expect(r.triage).toMatchObject({ damageLevel: 'major', needs: ['medical', 'shelter'], summary: AI.summary });
    expect(r.verified).toMatchObject({ by: 'volunteer-1', aiLevel: 'destroyed' });

    repo.reports.set('bob1abcdef', view('bob1abcdef', { authorUid: 'bob' }));
    repo.watchReports('incident01', (rs, full) => c.actions.setReports(rs, full));
    await c.actions.setCall('bob1abcdef', 'destroyed', ['trapped']);
    expect(repo.reports.get('bob1abcdef')?.call).toBeUndefined();
  });

  it("the security rules' lists for a call are the app's own levels and needs", () => {
    const rules = readFileSync('firestore.rules', 'utf8');
    const list = (re: RegExp) => [...(rules.match(re)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(list(/c\.level in \[([^\]]*)\]/)).toEqual([...DAMAGE_LEVELS]);
    expect(list(/c\.needs\.hasOnly\(\[([^\]]*)\]\)/)).toEqual([...NEEDS]);
  });

  it('counts a home as ranked without cloud AI only on positive evidence (run 44)', () => {
    const device = { status: 'done', source: 'on_device', ms: 900, reason: '' } as const;
    const cloud = { status: 'done', source: 'in_cloud', ms: 1900, reason: '' } as const;
    const call = { level: 'major' as const, needs: ['trapped' as const], by: 'u', at: 5 };
    const one = (r: ReportView) => computeStats([r], true).rankedNoCloud;
    expect(one(view('a', { ai: device, triage: AI }))).toBe(1); // Gemini Nano on this device
    expect(one(view('b', { ai: { ...device, via: 'team_laptop' }, triage: AI }))).toBe(1); // a teammate's laptop, by file
    expect(one(view('c', { call }))).toBe(1); // the volunteer's call, waiting for AI
    expect(one(view('d', { ai: { status: 'failed', error: 'x' }, call }))).toBe(1); // still only the call ranks it
    expect(one(view('e', { ai: cloud, triage: AI }))).toBe(0);
    expect(one(view('f', { ai: cloud, triage: AI, call }))).toBe(0); // a call the cloud's answer later joined
    expect(one(view('g', { ai: device, triage: AI, secondOpinion: { triage: AI, ms: 2000, agrees: true } }))).toBe(0); // its photos went to the cloud
    expect(one(view('h', { ai: { status: 'awaiting', reason: 'x' }, triage: AI }))).toBe(0); // an assessment with no finished on-device run
    expect(one(view('i'))).toBe(0); // not ranked at all
    // Only ranked homes count, and a call only where calls are counted.
    expect(computeStats([view('c', { call })]).rankedNoCloud).toBe(0);
    const s = computeStats([view('a', { ai: device, triage: AI }), view('c', { call }), view('e', { ai: cloud, triage: AI }), view('i')], true);
    expect(s).toMatchObject({ assessed: 2, called: 1, rankedNoCloud: 2 });
  });

  it('foldCall and reportLine on their own', () => {
    const call = { level: 'affected' as const, needs: ['water' as const, 'trapped' as const], by: 'u', at: 5 };
    expect(foldCall(call, AI)).toEqual({
      triage: { ...AI, damageLevel: 'affected', needs: ['trapped', 'shelter', 'water'] },
      verified: { by: 'u', at: 5, aiLevel: 'destroyed' },
    });
    expect(reportLine(view('x', { area: '', call: { ...call, needs: [] } }), 2)).toBe(`R03 | affected | structure_unknown | area: unspecified | "volunteer's call on site; not yet assessed by AI"`);
  });

  it('the exports the team sends on say what the screen says: the CSV, KML, ICS 213 and one SMS', () => {
    const at = Date.UTC(2026, 10, 19, 15);
    const assessed = view('a1', { area: 'Oak Avenue', createdAt: at, ai: { status: 'done', source: 'on_device', ms: 900, reason: '' }, triage: { ...AI, damageLevel: 'minor', needs: [], hazards: [] } });
    const called = view('c1', { createdAt: at, location: { lat: 40.85, lng: -74.13 }, call: { level: 'major', needs: ['trapped'], by: 'u', at } });
    const bare = view('w1', { area: 'Pine Road', createdAt: at });
    const reports = [assessed, called, bare];

    const csv = reportsToCsv(reports).replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    expect(csv[1]).toMatch(/^c1,.*,critical,Major,,Hawthorn Drive,40.85,-74.13,Person trapped,,,,,awaiting,no,,Volunteer's call on site; not yet assessed by AI,/);
    expect(csv[3]).toMatch(/^w1,.*,awaiting AI,,/);

    const kml = reportsToKml(reports, 'Riverside Flood', new Date(at));
    expect(kml).toContain("<name>Major (volunteer&apos;s call) · Hawthorn Drive</name>");
    expect(kml).toContain('<name>Major (1)</name>');

    const now = new Date(at);
    const body = ics213Body({ incidentName: 'Riverside Flood', reports, now });
    expect(body).toContain('Structures reported: 3. Assessed: 1. Called on site by a volunteer, awaiting AI: 1. Awaiting assessment: 1.');
    expect(body).toContain('Includes the 1 called on site.');
    expect(body).toMatch(/1\. Hawthorn Drive \(40\.85000, -74\.13000\): Major \(volunteer's call, awaiting AI\); person trapped\./);
    expect(body).toContain('Verified on site by a volunteer: 0 of 1.');
    expect(ics213Text({ incidentName: 'Riverside Flood', reports, now, to: '', from: '' })).toContain('4. Subject: Damage assessment, 2 structures (0 destroyed, 1 major)');
    const sms = smsSummary({ incidentName: 'Riverside Flood', reports, now });
    expect(sms).toContain('1 assessed +1 called: DES 0 MAJ 1 MIN 1 AFF 0.');
    expect(sms).toContain('trapped 1');
    expect(sms.length).toBeLessThanOrEqual(160);
    // With no call anywhere, as before.
    expect(smsSummary({ incidentName: 'Riverside Flood', reports: [assessed, bare], now })).toContain('1 assessed: DES 0 MAJ 0 MIN 1 AFF 0.');
  });

  it("a hand-off file carries the call, and takes only the app's own words for it", () => {
    const at = Date.UTC(2026, 10, 19, 15);
    const called = view('c1', { createdAt: at, updatedAt: at, call: { level: 'major', needs: ['trapped'], by: 'u1', at } });
    const file = buildHandoff({ id: 'incident01', name: 'Riverside Flood' }, [called]);
    const back = parseHandoff(JSON.stringify(file));
    expect(back.ok && back.file.reports[0].call).toEqual({ level: 'major', needs: ['trapped'], by: 'u1', at });

    const raw = JSON.parse(JSON.stringify(file));
    raw.reports[0].call = { level: 'major', needs: ['trapped', 'Maria is upstairs'], by: 'u1', at, note: 'Maria Lopez' };
    const cleaned = parseHandoff(JSON.stringify(raw));
    expect(cleaned.ok && cleaned.file.reports[0].call).toEqual({ level: 'major', needs: ['trapped'], by: 'u1', at });
    raw.reports[0].call = { level: 'Maria Lopez', needs: [], by: 'u1', at };
    const dropped = parseHandoff(JSON.stringify(raw));
    expect(dropped.ok && dropped.file.reports.length).toBe(1);
    expect(dropped.ok && dropped.file.reports[0].call).toBeUndefined();
  });
});
