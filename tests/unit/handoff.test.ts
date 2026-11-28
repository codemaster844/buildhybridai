import { beforeEach, describe, expect, it } from 'vitest';
import { createController } from '../../src/app/controller';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import { buildHandoff, handoffFileName, HANDOFF_FORMAT, MemoryHandoffStore, mergeHandoff, parseHandoff } from '../../src/data/handoff';
import type { Report, Triage } from '../../src/data/model';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repoCore';
import { SAMPLE_HANDOFF_COUNT } from '../../src/data/sampleTeam';
import { setUiLang } from '../../src/i18n';

/**
 * Hand-off files: a team leader collects reports from volunteers' phones with no internet. The file
 * is untrusted input (it comes from another device), so parsing rebuilds every field.
 */

const tri = (over: Partial<Triage> = {}): Triage => ({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['standing_water'],
  needs: ['medical'],
  waterLineInches: 20,
  occupants: 2,
  summary: 'Water line 20 inches inside.',
  confidence: 'high',
  personalNames: [],
  ...over,
});
const T0 = Date.UTC(2026, 10, 14, 15);
const rep = (id: string, over: Partial<Report> = {}): Report => ({
  id,
  incidentId: 'riverside01',
  authorUid: 'volunteer-2',
  createdAt: T0,
  updatedAt: T0,
  area: 'Elm Street',
  location: { lat: 40.85, lng: -74.13, accuracyM: 8 },
  noteRedacted: '[person] needs insulin kept cold',
  photoCount: 2,
  triage: tri(),
  ai: { status: 'done', source: 'on_device', ms: 900, reason: 'On-device' },
  ...over,
});
const file = (reports: unknown[], over: Record<string, unknown> = {}) =>
  JSON.stringify({ format: HANDOFF_FORMAT, version: 1, exportedAt: '2026-11-14T15:00:00Z', incident: { id: 'riverside01', name: 'Riverside flood' }, reports, ...over });

describe('parseHandoff (untrusted input)', () => {
  it('round-trips a built file', () => {
    const built = buildHandoff({ id: 'riverside01', name: 'Riverside flood' }, [rep('a1'), rep('a2', { triage: undefined, ai: { status: 'awaiting', reason: 'offline' } })]);
    const p = parseHandoff(JSON.stringify(built));
    expect(p.ok && p.file.reports.map((r) => r.id).sort()).toEqual(['a1', 'a2']);
    expect(p.ok && p.skipped).toBe(0);
    expect(p.ok && p.file.reports.find((r) => r.id === 'a1')).toEqual(rep('a1'));
  });

  it('a report with a long note and street (one still in the outbox has never been stored) is cut to fit, not skipped', () => {
    const long = rep('long1', { noteRedacted: `[person] needs insulin kept cold. ${'Roof tarp needed. '.repeat(300)}`, area: `Elm Street ${'near the mill road '.repeat(20)}` });
    const p = parseHandoff(JSON.stringify(buildHandoff({ id: 'riverside01', name: 'Riverside flood' }, [long, rep('a1')])));
    expect(p.ok && p.skipped).toBe(0);
    const got = p.ok ? p.file.reports.find((r) => r.id === 'long1') : undefined;
    expect(got?.noteRedacted.length).toBeLessThanOrEqual(4000);
    expect(got?.noteRedacted).toMatch(/^\[person\] needs insulin kept cold\. Roof tarp needed\..*…$/);
    expect(got?.area.length).toBeLessThanOrEqual(200);
  });

  it('rejects what is not a hand-off file', () => {
    expect(parseHandoff('not json')).toEqual({ ok: false, error: 'not_json' });
    expect(parseHandoff('{"format":"something-else","version":1,"reports":[]}')).toEqual({ ok: false, error: 'not_handoff' });
    expect(parseHandoff(file([], { version: 2 }))).toEqual({ ok: false, error: 'newer_version' });
    expect(parseHandoff(file([], { incident: { id: '../../etc', name: 'x' } }))).toEqual({ ok: false, error: 'bad_incident' });
    expect(parseHandoff(file(new Array(5001).fill(0)))).toEqual({ ok: false, error: 'too_many' });
  });

  it('skips reports that fail validation, keeps the rest', () => {
    const p = parseHandoff(
      file([
        rep('good'),
        { ...rep('badlevel'), triage: { ...tri(), damageLevel: 'apocalyptic' } },
        { ...rep('badloc'), location: { lat: 123, lng: 0 } },
        { ...rep('otherinc'), incidentId: 'elsewhere' },
        { ...rep('bad id!') },
        { ...rep('done-no-triage'), triage: undefined },
        { ...rep('longarea'), area: 'x'.repeat(201) },
        'a string',
      ]),
    );
    expect(p.ok && p.file.reports.map((r) => r.id)).toEqual(['good']);
    expect(p.ok && p.skipped).toBe(7);
  });

  it('drops unknown fields and names, and redacts again', () => {
    const p = parseHandoff(
      file([
        {
          ...rep('x1'),
          area: '412 Elm Street',
          noteRedacted: 'Call 555-201-3344, ask for Mrs. Alvarez',
          triage: { ...tri(), summary: 'Mrs. Alvarez (78) at 412 Elm Street uses oxygen.', personalNames: ['Maria Alvarez'] },
          photos: ['data:image/jpeg;base64,AAAA'],
          sync: 'synced',
          handoff: false,
          __proto__: { polluted: true },
        },
      ]),
    );
    expect(p.ok).toBe(true);
    const r = p.ok ? p.file.reports[0] : undefined;
    expect(r?.area).toBe('Elm Street');
    expect(r?.noteRedacted).toBe('Call [phone], ask for [person]');
    expect(r?.triage?.personalNames).toEqual([]);
    expect(r?.triage?.summary).toBe('[person] (78) at # Elm Street uses oxygen.');
    expect(Object.keys(r!).sort()).toEqual(['ai', 'area', 'authorUid', 'createdAt', 'id', 'incidentId', 'location', 'noteRedacted', 'photoCount', 'triage', 'updatedAt']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('a summary that redaction makes longer is cut back to what a stored report may hold', () => {
    const summary = 'Mr. Al, '.repeat(75).trim(); // 599 characters; each "Mr. Al" becomes the longer "[person]"
    const p = parseHandoff(file([{ ...rep('x1'), triage: { ...tri(), summary } }]));
    const t = p.ok ? p.file.reports[0].triage : undefined;
    expect(t?.summary.startsWith('[person], [person],')).toBe(true);
    expect(t?.summary.length).toBe(600);
  });

  it('a report still running on the sender is simply waiting here; duplicates keep the newest', () => {
    const p = parseHandoff(file([rep('d', { updatedAt: T0 + 1 }), rep('d', { updatedAt: T0 + 5, area: 'Newer' }), { ...rep('r', { triage: undefined }), ai: { status: 'running' } }]));
    expect(p.ok && p.file.reports.find((r) => r.id === 'd')?.area).toBe('Newer');
    expect(p.ok && p.file.reports.find((r) => r.id === 'r')?.ai).toEqual({ status: 'awaiting', reason: '' });
  });

  it('mergeHandoff: newer versions replace older ones', () => {
    const m = mergeHandoff([rep('a', { updatedAt: T0 + 10 }), rep('b')], [rep('a', { updatedAt: T0 + 5 }), rep('b', { updatedAt: T0 + 9 }), rep('c')]);
    expect(m).toMatchObject({ added: 1, updated: 1, unchanged: 1 });
    expect(m.reports.find((r) => r.id === 'a')?.updatedAt).toBe(T0 + 10);
  });

  it('file names carry the incident and the minute', () => {
    expect(handoffFileName('Riverside flood!', new Date(Date.UTC(2026, 10, 14, 15, 30)))).toBe('lantern-handoff-riverside-flood-202611141530.json');
  });
});

// ---------- the team leader's device ----------

class Engine implements InferenceEngine {
  calls: EngineRequest[] = [];
  async generate(req: EngineRequest): Promise<EngineResult> {
    this.calls.push(req);
    return { text: req.task === 'sitrep' ? '## Situation\nSummary.' : JSON.stringify(tri()), source: 'on_device', cloudBytes: 0 };
  }
  async deviceAvailability() {
    return 'available' as const;
  }
  async initializeDevice() {}
}

function lead(store = new MemoryHandoffStore()) {
  const repo = new MemoryRepo();
  const engine = new Engine();
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), handoff: store, newId: (() => { let n = 0; return () => `lead${++n}xyz`; })() });
  c.actions.setOnline(true);
  c.actions.setUser('team-lead');
  c.actions.setIncident({ id: 'riverside01', name: 'Riverside flood', createdAt: 0, createdBy: 'team-lead' });
  repo.watchReports('riverside01', (r) => c.actions.setReports(r));
  return { c, repo, engine, store };
}

beforeEach(() => setUiLang('en'));

describe('importing on the team leader’s device', () => {
  it('shows imported reports, read-only, never uploaded, not counted as waiting to sync here', async () => {
    const { c, repo } = lead();
    const res = await c.actions.importHandoff(file([rep('v1'), rep('v2', { area: 'Oak Avenue' })]));
    expect(res).toMatchObject({ ok: true, otherIncident: false, added: 2, updated: 0, unchanged: 0, skipped: 0 });
    expect(c.state.reports.value.map((r) => r.id).sort()).toEqual(['v1', 'v2']);
    expect(c.state.reports.value.every((r) => r.handoff && r.sync === 'pending')).toBe(true);
    expect(c.derived.pendingSync.value).toBe(0);
    expect(c.derived.myReports.value).toEqual([]);
    expect(c.derived.teamReports.value).toBe(2);
    await c.actions.verify('v1', 'destroyed');
    expect(c.state.reports.value.find((r) => r.id === 'v1')?.triage?.damageLevel).toBe('major');
    expect(repo.reports.size).toBe(0); // nothing written to the incident from this device
  });

  it('this device’s own copy wins; the synced copy replaces an imported one', async () => {
    const { c, repo, store } = lead();
    await repo.saveReport(rep('mine1', { authorUid: 'team-lead', area: 'My street' }));
    const res = await c.actions.importHandoff(file([rep('mine1', { area: 'Stale copy', updatedAt: T0 + 99 }), rep('v1')]));
    expect(res).toMatchObject({ ok: true, added: 1, unchanged: 1 });
    expect(c.state.reports.value.find((r) => r.id === 'mine1')?.area).toBe('My street');
    // v1 syncs from its author's device: shown from the repo now, and dropped from the import store.
    await repo.saveReport(rep('v1', { area: 'Synced copy' }));
    expect(c.state.reports.value.find((r) => r.id === 'v1')).toMatchObject({ area: 'Synced copy', sync: 'synced' });
    expect(c.state.handoffCount.value).toBe(0);
    expect(await store.load('riverside01')).toEqual([]);
  });

  it('a second import of a newer file updates; the same file twice changes nothing', async () => {
    const { c } = lead();
    await c.actions.importHandoff(file([rep('v1')]));
    expect(await c.actions.importHandoff(file([rep('v1')]))).toMatchObject({ added: 0, updated: 0, unchanged: 1 });
    const res = await c.actions.importHandoff(file([rep('v1', { updatedAt: T0 + 60_000, verified: { by: 'volunteer-2', at: T0 + 60_000, aiLevel: 'major' } })]));
    expect(res).toMatchObject({ added: 0, updated: 1 });
    expect(c.state.reports.value[0].verified).toBeTruthy();
  });

  it('a file from another incident is kept for it and appears after switching', async () => {
    const { c, store } = lead();
    const res = await c.actions.importHandoff(file([rep('n1', { incidentId: 'northside9' })], { incident: { id: 'northside9', name: 'North side' } }));
    expect(res).toMatchObject({ ok: true, otherIncident: true, incident: { id: 'northside9', name: 'North side' }, added: 1 });
    expect(c.state.reports.value).toEqual([]);
    expect((await store.load('northside9')).map((r) => r.id)).toEqual(['n1']);
    c.actions.setIncident({ id: 'northside9', name: 'North side', createdAt: 0, createdBy: '' });
    await new Promise((r) => setTimeout(r, 0));
    expect(c.state.reports.value.map((r) => r.id)).toEqual(['n1']);
  });

  it('a hand-off file carries everything this device has (relay), but never practice reports', async () => {
    const { c, repo } = lead();
    await repo.saveReport(rep('mine1', { authorUid: 'team-lead' }));
    await c.actions.importHandoff(file([rep('v1')]));
    c.actions.addPracticeReports();
    const out = c.actions.handoffFile()!;
    expect(out.reports.map((r) => r.id).sort()).toEqual(['mine1', 'v1']);
    expect(JSON.stringify(out)).not.toMatch(/"sync"|"handoff"|"sample"|personalNames":\["/);
    expect(out.incident).toEqual({ id: 'riverside01', name: 'Riverside flood' });
  });

  it('the sample file is practice: it joins the open incident, is marked Sample, and a SITREP with it is not saved', async () => {
    const { c, repo } = lead();
    const res = await c.actions.importHandoff(c.actions.sampleHandoffText()!);
    expect(res).toMatchObject({ ok: true, sample: true, otherIncident: false, added: SAMPLE_HANDOFF_COUNT, incident: { id: 'riverside01' } });
    expect(c.state.reports.value.every((r) => r.sample && r.handoff && r.incidentId === 'riverside01')).toBe(true);
    expect(c.state.practiceActive.value).toBe(true);
    expect(c.actions.handoffFile()!.reports).toEqual([]); // practice never travels on
    await c.actions.generateSitrep();
    expect(c.state.sitrep.value).toMatchObject({ practice: true });
    expect(repo.sitreps).toEqual([]);
    await c.actions.removeHandoffs();
    expect(c.state.reports.value).toEqual([]);
    expect(c.state.practiceActive.value).toBe(false);
  });

  it('errors come back as codes for the UI', async () => {
    const { c } = lead();
    expect(await c.actions.importHandoff('{}')).toEqual({ ok: false, error: 'not_handoff' });
  });
});
