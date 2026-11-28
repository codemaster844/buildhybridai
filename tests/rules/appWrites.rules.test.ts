import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, waitForPendingWrites, type Firestore } from 'firebase/firestore';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import type { DeviceAvailability } from '../../src/ai/types';
import { createController } from '../../src/app/controller';
import type { Report } from '../../src/data/model';
import { MemoryEvidenceStore, type StoredPhoto } from '../../src/data/photos';
import { FirestoreRepo } from '../../src/data/repo';
import { MemoryRepo, type ReportView } from '../../src/data/repoCore';
import { computeStats, urgencyScore, urgencyTier } from '../../src/data/stats';
import { setUiLang } from '../../src/i18n';

/**
 * The documents the app itself writes, through its own controller and FirestoreRepo, against the
 * real rules in the Firestore emulator. The e2e intercepts Google endpoints and the other rules
 * tests send hand-written documents, so this is where a field the app writes and the rules refuse
 * (a type, a size) would show. Run with `npm run test:rules`.
 */

let env: RulesTestEnvironment;
const INCIDENT = { id: 'riverside01', name: 'Riverside flood', createdAt: 1, createdBy: 'alice' };
const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
const photo: StoredPhoto = { blob: new Blob(['x']), base64: JPEG, mimeType: 'image/jpeg', width: 1024, height: 768 };
const TRIAGE = {
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['gas_leak', 'standing_water'],
  needs: ['power_dependent_medical'],
  waterLineInches: 24,
  occupants: 1,
  summary: 'Water about 2 ft inside; an oxygen user without power.',
  confidence: 'high',
  personalNames: ['Maria'],
};
const NOTE = 'Water 2 ft in the living room. Maria (78) uses oxygen, call 732-555-0142.';

class Engine implements InferenceEngine {
  calls: EngineRequest[] = [];
  level = 'major';
  sitrep = '## Situation\n- 1 home with major damage on Elm Street.';
  constructor(public device: DeviceAvailability) {}
  async generate(req: EngineRequest): Promise<EngineResult> {
    this.calls.push(req);
    if (req.mode !== 'only_in_cloud' && this.device !== 'available' && req.mode === 'only_on_device') throw new Error('On-device model is not available.');
    const source = req.mode === 'only_in_cloud' || (req.mode !== 'only_on_device' && this.device !== 'available') ? 'in_cloud' : 'on_device';
    const text = req.task === 'sitrep' ? this.sitrep : JSON.stringify({ ...TRIAGE, damageLevel: this.level });
    return { text, source, cloudBytes: source === 'in_cloud' ? 1000 : 0 };
  }
  async deviceAvailability() {
    return this.device;
  }
  async initializeDevice() {}
}

/** FirestoreRepo, plus the writes the rules refused (the app shows them as *sync error*). */
class Repo extends FirestoreRepo {
  get refused(): Map<string, string> {
    return (this as unknown as { errors: Map<string, string> }).errors;
  }
}

/** The app as one signed-in volunteer, writing to the emulator with the app's own Firestore settings. */
async function volunteer(uid: string, kind: 'desktop' | 'phone', outbox?: Map<string, Report>) {
  const db = env.authenticatedContext(uid).firestore({ ignoreUndefinedProperties: true }) as unknown as Firestore;
  const repo = new Repo(db);
  const engine = new Engine(kind === 'desktop' ? 'available' : 'unavailable');
  let n = 0;
  const c = createController({
    engine,
    repo,
    evidence: new MemoryEvidenceStore(),
    newId: () => `${uid}${++n}abcdef`,
    ...(outbox
      ? {
          outbox: {
            put: async (r: Report) => void outbox.set(r.id, r),
            all: async () => [...outbox.values()],
            remove: async (id: string) => void outbox.delete(id),
          },
        }
      : {}),
  });
  c.actions.setOnline(true);
  if (!outbox) c.actions.setUser(uid);
  c.actions.setIncident(INCIDENT);
  const stop = repo.watchReports(INCIDENT.id, (r) => c.actions.setReports(r));
  await c.actions.refreshDevice();
  /** Every write so far reached the server, and the rules took each one. */
  const settled = async () => {
    await waitForPendingWrites(db);
    await new Promise((r) => setTimeout(r, 50));
    expect(Object.fromEntries(repo.refused)).toEqual({});
  };
  return { c, repo, engine, db, settled, stop };
}

/** The app's own warnings (a refused incident or situation report is logged, not thrown). */
function lanternWarnings() {
  const spy = vi.spyOn(console, 'warn');
  return {
    get calls() {
      return spy.mock.calls.filter((c) => String(c[0]).startsWith('[lantern]')).map((c) => c.join(' '));
    },
    restore: () => spy.mockRestore(),
  };
}

/** What the server holds, read past the rules. */
async function onServer(path: string): Promise<Record<string, unknown> | undefined> {
  let out: Record<string, unknown> | undefined;
  await env.withSecurityRulesDisabled(async (ctx) => {
    const snap = await getDoc(doc(ctx.firestore() as unknown as Firestore, path));
    out = snap.data();
  });
  return out;
}

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-lantern',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
afterAll(async () => env?.cleanup());
beforeEach(async () => {
  setUiLang('en');
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const { setDoc } = await import('firebase/firestore');
    await setDoc(doc(ctx.firestore() as unknown as Firestore, `incidents/${INCIDENT.id}`), INCIDENT);
  });
});

describe('what the app writes, against the rules', () => {
  it('creates an incident the way the app does, with the longest name it allows', async () => {
    const { repo, db } = await volunteer('alice', 'desktop');
    const warn = lanternWarnings();
    const name = 'A'.repeat(200).slice(0, 80); // App.tsx: name.trim().slice(0, 80)
    await repo.createIncident({ id: 'newincident01', name, createdAt: Date.now(), createdBy: 'alice' });
    await waitForPendingWrites(db);
    await new Promise((r) => setTimeout(r, 50));
    expect(warn.calls).toEqual([]);
    expect(await onServer('incidents/newincident01')).toMatchObject({ name, createdBy: 'alice' });
    warn.restore();
  });

  it('an on-device assessment: saved without photos, the raw note or names, and read back by the app', async () => {
    const a = await volunteer('alice', 'desktop');
    const id = (await a.c.actions.assess({ photos: [photo], note: NOTE, area: '412 Elm Street' }))!;
    await a.settled();
    const d = (await onServer(`incidents/${INCIDENT.id}/reports/${id}`))!;
    expect(d).toMatchObject({ id, authorUid: 'alice', incidentId: INCIDENT.id, photoCount: 1, ai: { status: 'done', source: 'on_device' } });
    expect(d).not.toHaveProperty('photos');
    expect(d).not.toHaveProperty('note');
    expect(d.triage).not.toHaveProperty('personalNames');
    expect(d.noteRedacted).toBe('Water 2 ft in the living room. [person] (78) uses oxygen, call [phone].');
    expect(d.area).not.toContain('412');
    // The app's own list query (orderBy createdAt, limit 500) passes the rules and needs no composite index.
    await vi.waitFor(() => expect(a.c.state.reports.value.find((r) => r.id === id)?.sync).toBe('synced'));
    a.stop();
  });

  it('the cloud after a yes, then a teammate verifies it, then a cloud second opinion', async () => {
    const a = await volunteer('alice', 'phone');
    a.c.actions.setSessionConsent('granted');
    const id = (await a.c.actions.assess({ photos: [photo], note: NOTE, area: 'Elm Street' }))!;
    await a.settled();
    expect(await onServer(`incidents/${INCIDENT.id}/reports/${id}`)).toMatchObject({ ai: { status: 'done', source: 'in_cloud' } });

    const b = await volunteer('bob', 'desktop');
    await vi.waitFor(() => expect(b.c.state.reports.value.some((r) => r.id === id)).toBe(true));
    await b.c.actions.verify(id, 'destroyed');
    await b.settled();
    expect(await onServer(`incidents/${INCIDENT.id}/reports/${id}`)).toMatchObject({
      authorUid: 'alice',
      triage: { damageLevel: 'destroyed' },
      verified: { by: 'bob', aiLevel: 'major' },
    });

    a.engine.level = 'minor';
    await vi.waitFor(() => expect(a.c.state.reports.value.find((r) => r.id === id)?.verified?.by).toBe('bob'));
    await a.c.actions.secondOpinion(id);
    await a.settled();
    const d = (await onServer(`incidents/${INCIDENT.id}/reports/${id}`))!;
    expect(d).toMatchObject({ secondOpinion: { triage: { damageLevel: 'minor' }, agrees: false } });
    expect((d.secondOpinion as { triage: object }).triage).not.toHaveProperty('personalNames');
    a.stop();
    b.stop();
  });

  it('kept on the device (no AI, no yes), then a team laptop result applied: both writes pass', async () => {
    const phone = await volunteer('alice', 'phone');
    phone.c.actions.setOnline(false); // no signal: saved with no question (Firestore queues the write)
    const id = (await phone.c.actions.assess({ photos: [photo], note: NOTE, area: '412 Elm Street' }))!;
    await phone.settled();
    expect(await onServer(`incidents/${INCIDENT.id}/reports/${id}`)).toMatchObject({ noteRedacted: '', ai: { status: 'awaiting' } });

    const file = (await phone.c.actions.teamRequestFile(id))!;
    const laptop = createController({ engine: new Engine('available'), repo: new MemoryRepo(), evidence: new MemoryEvidenceStore() });
    laptop.actions.setUser('team-lead');
    await laptop.actions.refreshDevice();
    const opened = await laptop.actions.openTeamFile(file.text);
    if (!opened.ok || opened.kind !== 'request') throw new Error('no request');
    const done = await laptop.actions.assessTeamRequest(opened.request, [photo]);
    if (!done.ok) throw new Error('not assessed');

    expect(await phone.c.actions.openTeamFile(done.text)).toMatchObject({ ok: true, kind: 'result', reportId: id });
    await phone.settled();
    const d = (await onServer(`incidents/${INCIDENT.id}/reports/${id}`))!;
    expect(d).toMatchObject({ ai: { status: 'done', source: 'on_device', via: 'team_laptop' }, triage: { damageLevel: 'major' } });
    expect(d.noteRedacted).toBe('Water 2 ft in the living room. [person] (78) uses oxygen, call [phone].');
    expect(d.triage).not.toHaveProperty('personalNames');
    phone.stop();
  });

  it("kept on the device, the volunteer's own call, then a team laptop result: every write passes and their level stands (run 39)", async () => {
    const phone = await volunteer('alice', 'phone');
    phone.c.actions.setOnline(false);
    const id = (await phone.c.actions.assess({ photos: [photo], note: NOTE, area: '412 Elm Street' }))!;
    // As on the card, which shows once the listener has the report.
    await vi.waitFor(() => expect(phone.c.state.reports.value.some((r) => r.id === id)).toBe(true));
    await phone.c.actions.setCall(id, 'destroyed', ['power_dependent_medical']);
    await phone.settled();
    const called = (await onServer(`incidents/${INCIDENT.id}/reports/${id}`))!;
    expect(called).toMatchObject({ ai: { status: 'awaiting' }, call: { level: 'destroyed', needs: ['power_dependent_medical'], by: 'alice' } });
    expect(called).not.toHaveProperty('triage');
    expect(JSON.stringify(called)).not.toMatch(/Maria|732/);

    const file = (await phone.c.actions.teamRequestFile(id))!;
    const laptop = createController({ engine: new Engine('available'), repo: new MemoryRepo(), evidence: new MemoryEvidenceStore() });
    laptop.actions.setUser('team-lead');
    await laptop.actions.refreshDevice();
    const opened = await laptop.actions.openTeamFile(file.text);
    if (!opened.ok || opened.kind !== 'request') throw new Error('no request');
    const done = await laptop.actions.assessTeamRequest(opened.request, [photo]);
    if (!done.ok) throw new Error('not assessed');
    expect(await phone.c.actions.openTeamFile(done.text)).toMatchObject({ ok: true, kind: 'result', reportId: id });
    await phone.settled();
    const d = (await onServer(`incidents/${INCIDENT.id}/reports/${id}`))! as { triage: { damageLevel: string; needs: string[] }; verified: unknown };
    expect(d).toMatchObject({ ai: { via: 'team_laptop' }, triage: { damageLevel: 'destroyed' }, verified: { by: 'alice', aiLevel: 'major' } });
    expect(d.triage.needs).toContain('power_dependent_medical');
    expect(d.triage).not.toHaveProperty('personalNames');
    phone.stop();
  });

  it('a report made before sign-in waits in the outbox, then is written as the volunteer who signs in', async () => {
    const outbox = new Map<string, Report>();
    const a = await volunteer('alice', 'desktop', outbox);
    const id = (await a.c.actions.assess({ photos: [photo], note: NOTE, area: 'Elm Street' }))!;
    expect(outbox.has(id)).toBe(true);
    a.c.actions.setUser('alice');
    await vi.waitFor(() => expect(outbox.size).toBe(0));
    await a.settled();
    expect(await onServer(`incidents/${INCIDENT.id}/reports/${id}`)).toMatchObject({ authorUid: 'alice', ai: { status: 'done' } });
    a.stop();
  });

  it("a phone that never had a signal: the volunteer's call waits in the outbox, goes up on sign-in as theirs, and a teammate ranks it critical (run 39)", async () => {
    const outbox = new Map<string, Report>();
    const a = await volunteer('alice', 'phone', outbox);
    a.c.actions.setOnline(false);
    const id = (await a.c.actions.assess({ photos: [photo], note: NOTE, area: 'Elm Street' }))!;
    await a.c.actions.setCall(id, 'major', ['trapped']);
    expect(outbox.get(id)).toMatchObject({ ai: { status: 'awaiting' }, call: { level: 'major', needs: ['trapped'], by: 'unknown' } });
    a.c.actions.setUser('alice');
    await vi.waitFor(() => expect(outbox.size).toBe(0));
    await a.settled();
    const d = (await onServer(`incidents/${INCIDENT.id}/reports/${id}`))!;
    expect(d).toMatchObject({ authorUid: 'alice', ai: { status: 'awaiting' }, call: { level: 'major', needs: ['trapped'], by: 'alice' } });
    expect(d).not.toHaveProperty('triage');

    const b = await volunteer('bob', 'desktop');
    await vi.waitFor(() => expect(b.c.state.incidentReports.value.some((r) => r.id === id)).toBe(true));
    const theirs = b.c.state.incidentReports.value.find((r) => r.id === id)!;
    expect(urgencyTier(urgencyScore(theirs))).toBe('critical');
    expect(computeStats(b.c.state.incidentReports.value, true)).toMatchObject({ called: 1, critical: 1, assessed: 0 });
    a.stop();
    b.stop();
  });

  it('a situation report is saved for the incident', async () => {
    const a = await volunteer('alice', 'desktop');
    a.c.actions.setSessionConsent('granted');
    await a.c.actions.assess({ photos: [photo], note: NOTE, area: 'Elm Street' });
    await a.settled();
    const warn = lanternWarnings();
    await a.c.actions.generateSitrep();
    expect(a.c.state.sitrep.value).toMatchObject({ running: false, text: a.engine.sitrep });
    await waitForPendingWrites(a.db);
    await new Promise((r) => setTimeout(r, 50));
    expect(warn.calls).toEqual([]);
    warn.restore();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const snap = await getDocs(collection(ctx.firestore() as unknown as Firestore, `incidents/${INCIDENT.id}/sitreps`));
      expect(snap.docs.map((s) => s.data())).toEqual([expect.objectContaining({ incidentId: INCIDENT.id, markdown: a.engine.sitrep, reportCount: 1 })]);
    });
    a.stop();
  });
});


describe('the longest things a volunteer can type still pass the rules', () => {
  const LONG_NOTE = `${NOTE} ${'Siding torn off, roof tarp needed, neighbours checking in. '.repeat(90)}`; // about 5,400 characters
  const LONG_AREA = `Elm Street ${'near the old mill road and the school bus turnaround '.repeat(6)}`; // about 330 characters

  it('a long note and a long street name are stored cut to fit, redacted, and marked', async () => {
    const a = await volunteer('alice', 'desktop');
    const id = (await a.c.actions.assess({ photos: [photo], note: LONG_NOTE, area: LONG_AREA }))!;
    await a.settled();
    const d = (await onServer(`incidents/${INCIDENT.id}/reports/${id}`))!;
    expect(d.ai).toMatchObject({ status: 'done' });
    const note = d.noteRedacted as string;
    expect(note.length).toBeLessThanOrEqual(4000);
    expect(note.startsWith('Water 2 ft in the living room. [person] (78) uses oxygen, call [phone]. Siding torn off')).toBe(true);
    expect(note.endsWith('…')).toBe(true);
    expect(note).not.toContain('Maria');
    expect((d.area as string).length).toBeLessThanOrEqual(200);
    expect(d.area as string).toMatch(/^Elm Street near the old mill road.*…$/);
    a.stop();
  });

  it('the same long note kept on the device, then a team-laptop result: the update passes too', async () => {
    const phone = await volunteer('alice', 'phone');
    phone.c.actions.setOnline(false);
    const id = (await phone.c.actions.assess({ photos: [photo], note: LONG_NOTE, area: LONG_AREA }))!;
    await phone.settled();
    const file = (await phone.c.actions.teamRequestFile(id))!;
    const laptop = createController({ engine: new Engine('available'), repo: new MemoryRepo(), evidence: new MemoryEvidenceStore() });
    laptop.actions.setUser('team-lead');
    await laptop.actions.refreshDevice();
    const opened = await laptop.actions.openTeamFile(file.text);
    if (!opened.ok || opened.kind !== 'request') throw new Error(`no request: ${JSON.stringify(opened)}`);
    const done = await laptop.actions.assessTeamRequest(opened.request, [photo]);
    if (!done.ok) throw new Error('not assessed');
    expect(await phone.c.actions.openTeamFile(done.text)).toMatchObject({ ok: true, kind: 'result', reportId: id });
    await phone.settled();
    const d = (await onServer(`incidents/${INCIDENT.id}/reports/${id}`))!;
    expect(d).toMatchObject({ ai: { status: 'done', via: 'team_laptop' } });
    expect((d.noteRedacted as string).length).toBeLessThanOrEqual(4000);
    expect(d.noteRedacted as string).toMatch(/^Water 2 ft in the living room\. \[person\] \(78\).*…$/);
    phone.stop();
  });

  it('a Spanish note with accents and emoji exactly at the limit is stored whole (the rules count as the app does)', async () => {
    const a = await volunteer('alice', 'desktop');
    const unit = 'El agua llegó a la cocina; techo dañado, sin luz, niños a salvo. 🌊 ';
    let note = unit.repeat(Math.ceil(4000 / unit.length)).slice(0, 4000);
    if (/[\ud800-\udbff]$/.test(note)) note = `${note.slice(0, -1)}ñ`;
    expect(note.length).toBe(4000);
    const id = (await a.c.actions.assess({ photos: [photo], note, area: 'Calle Olmo' }))!;
    await a.settled();
    expect((await onServer(`incidents/${INCIDENT.id}/reports/${id}`))!.noteRedacted).toBe(note);

    const over = `${note.slice(0, 3998)}🌊🌊`; // 4,002 units: the cut falls inside an emoji
    const id2 = (await a.c.actions.assess({ photos: [photo], note: over, area: 'Calle Olmo' }))!;
    await a.settled();
    const stored = (await onServer(`incidents/${INCIDENT.id}/reports/${id2}`))!.noteRedacted as string;
    expect(stored.length).toBeLessThanOrEqual(4000);
    expect(stored.endsWith('…')).toBe(true);
    expect(stored).not.toContain('�'); // no half an emoji
    a.stop();
  });

  it('a long situation report is stored cut to fit and marked', async () => {
    const a = await volunteer('alice', 'desktop');
    a.c.actions.setSessionConsent('granted');
    a.engine.sitrep = `## Situation\n${'- Elm Street: 4 homes with major damage, 2 with standing water; power out.\n'.repeat(400)}`; // about 30,000 characters
    await a.c.actions.assess({ photos: [photo], note: NOTE, area: 'Elm Street' });
    await a.settled();
    const warn = lanternWarnings();
    await a.c.actions.generateSitrep();
    expect(a.c.state.sitrep.value?.text.length).toBeGreaterThan(29000); // shown whole on this device
    await waitForPendingWrites(a.db);
    await new Promise((r) => setTimeout(r, 50));
    expect(warn.calls).toEqual([]);
    warn.restore();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const snap = await getDocs(collection(ctx.firestore() as unknown as Firestore, `incidents/${INCIDENT.id}/sitreps`));
      const markdown = snap.docs.map((s) => s.data().markdown as string);
      expect(markdown).toHaveLength(1);
      expect(markdown[0].length).toBeLessThanOrEqual(20000);
      expect(markdown[0]).toMatch(/^## Situation\n- Elm Street: 4 homes[\s\S]*…$/);
    });
    a.stop();
  });
});

describe("a volunteer's own reports, the list the app keeps beside the incident's latest 500", () => {
  it("the rules allow its query (an equality filter, no composite index); it has only the signed-in volunteer's reports", async () => {
    const a = await volunteer('alice', 'desktop');
    const b = await volunteer('bob', 'desktop');
    const mine = (await a.c.actions.assess({ photos: [], note: 'Tree on the roof', area: 'Oak Avenue' }))!;
    await b.c.actions.assess({ photos: [], note: 'Shingles gone on the north side', area: 'Pine Road' });
    await a.settled();
    await b.settled();
    // A second client for alice, through the rules, as the app's watch on a phone.
    const repo = new FirestoreRepo(env.authenticatedContext('alice').firestore() as unknown as Firestore);
    let got: ReportView[] = [];
    const stop = repo.watchOwnReports(INCIDENT.id, 'alice', (r) => (got = r));
    await vi.waitFor(() => expect(got.map((r) => [r.id, r.authorUid, r.sync])).toEqual([[mine, 'alice', 'synced']]));
    stop();
    a.stop();
    b.stop();
  });

  it('a listener the server refuses answers an empty list and a warning, not an error (the app keeps the incident list)', async () => {
    const warn = lanternWarnings();
    const errors = vi.spyOn(console, 'error');
    const repo = new FirestoreRepo(env.unauthenticatedContext().firestore() as unknown as Firestore);
    let got: ReportView[] | null = null;
    const stop = repo.watchOwnReports(INCIDENT.id, 'alice', (r) => (got = r));
    await vi.waitFor(() => expect(warn.calls).toEqual(['[lantern] own reports listener error permission-denied']));
    expect(got).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
    stop();
    warn.restore();
    errors.mockRestore();
  });
});
