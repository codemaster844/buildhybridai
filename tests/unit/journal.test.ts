import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { createController } from '../../src/app/controller';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import type { DeviceAvailability } from '../../src/ai/types';
import { idbJournal, memoryJournal, type Journal } from '../../src/data/journal';
import type { Report } from '../../src/data/model';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repoCore';
import { setUiLang } from '../../src/i18n';

/**
 * A tab closed or crashed in the middle of an assessment (Android frees memory by closing tabs; a
 * low-end phone can lose the tab outright) must not lose the house: the write-ahead journal turns
 * it into a saved report that waits for the AI, on the next start.
 */

const TRIAGE = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['standing_water'],
  needs: [],
  waterLineInches: 20,
  occupants: 2,
  summary: 'Water line 20 inches inside.',
  confidence: 'high',
  personalNames: ['Maria'],
});
const PHOTO = { blob: new Blob(['x'], { type: 'image/jpeg' }), mimeType: 'image/jpeg' as const, base64: 'AAAA', width: 10, height: 10 };

class Engine implements InferenceEngine {
  device: DeviceAvailability = 'available';
  /** When set, generate() never settles (the tab "dies" while it runs). */
  hang = false;
  calls: EngineRequest[] = [];
  async generate(req: EngineRequest): Promise<EngineResult> {
    this.calls.push(req);
    if (this.hang) return new Promise(() => {});
    return { text: TRIAGE, source: 'on_device', cloudBytes: 0 };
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

/** One "tab": a controller over storage that outlives it (repo, evidence, journal, outbox). */
function tab(shared: { repo: MemoryRepo; evidence: MemoryEvidenceStore; journal: Journal; outbox?: Map<string, Report> }, engine: Engine, opts: { uid?: string | null } = {}) {
  let n = 0;
  const outbox = shared.outbox;
  const c = createController({
    engine,
    repo: shared.repo,
    evidence: shared.evidence,
    journal: shared.journal,
    newId: () => `rep${++n}${shared.journal.tab}`,
    ...(outbox
      ? { outbox: { put: async (r: Report) => void outbox.set(r.id, r), all: async () => [...outbox.values()], remove: async (id: string) => void outbox.delete(id) } }
      : {}),
  });
  c.actions.setOnline(true);
  if (opts.uid !== null) c.actions.setUser(opts.uid ?? 'volunteer-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'volunteer-1' });
  shared.repo.watchReports('incident01', (r) => c.actions.setReports(r));
  return c;
}

beforeEach(() => setUiLang('en'));

describe('write-ahead journal', () => {
  it('a tab that dies while Gemini Nano runs: the next start saves the report, then assesses it on-device', async () => {
    const repo = new MemoryRepo();
    const evidence = new MemoryEvidenceStore();
    const live = new Set<string>(['tab-a']);
    const journalA = memoryJournal('tab-a', (t) => live.has(t));
    const engineA = new Engine();
    engineA.hang = true;
    const a = tab({ repo, evidence, journal: journalA }, engineA);
    await a.actions.refreshDevice();
    void a.actions.assess({ note: 'Water line 20 inches. Maria and her son stayed upstairs.', area: '412 Elm Street', photos: [PHOTO], location: { lat: 40.1, lng: -74.2 } });
    await until(() => engineA.calls.length === 1);
    expect(repo.reports.size).toBe(0); // the AI is still running: no report yet
    const [entry] = await journalA.all();
    expect(entry).toMatchObject({ incidentId: 'incident01', area: 'Elm Street', photoCount: 1, tab: 'tab-a', location: { lat: 40.1, lng: -74.2 } });
    expect(JSON.stringify(entry)).not.toContain('Maria'); // the raw note stays in the evidence store only

    // The tab dies (its lock is released); a new one starts over the same storage.
    live.delete('tab-a');
    const journalB = memoryJournal('tab-b', (t) => live.has(t));
    for (const e of await journalA.all()) await journalB.put(e);
    const b = tab({ repo, evidence, journal: journalB }, new Engine());
    await b.actions.refreshDevice();
    expect(await b.actions.recoverInterrupted()).toBe(1);
    await until(() => b.state.reports.value[0]?.ai.status === 'done');
    const r = b.state.reports.value[0];
    expect(r.id).toBe(entry.id);
    expect(r.createdAt).toBe(entry.createdAt);
    expect(r.triage?.damageLevel).toBe('major');
    expect(r.noteRedacted).not.toContain('Maria');
    expect(r.area).toBe('Elm Street');
    expect(await journalB.all()).toEqual([]);
    expect(b.state.toasts.value.map((t) => t.text).join(' ')).toContain('1 report recovered');
    // Runs once per start.
    expect(await b.actions.recoverInterrupted()).toBe(1);
    expect(repo.reports.size).toBe(1);
  });

  it('with no AI available yet, the recovered report waits and says why', async () => {
    const repo = new MemoryRepo();
    const evidence = new MemoryEvidenceStore();
    const journal = memoryJournal('tab-b');
    await evidence.save('lost1', { photos: [PHOTO], note: 'Roof gone', area: 'Oak Avenue' });
    await journal.put({ id: 'lost1', incidentId: 'incident01', createdAt: 1000, area: 'Oak Avenue', photoCount: 1, tab: 'tab-gone' });
    const engine = new Engine();
    engine.device = 'unsupported';
    const c = tab({ repo, evidence, journal }, engine);
    await c.actions.refreshDevice();
    expect(await c.actions.recoverInterrupted()).toBe(1);
    const r = c.state.reports.value[0];
    expect(r.ai).toMatchObject({ status: 'awaiting' });
    expect(r.ai.status === 'awaiting' && r.ai.reason).toMatch(/Lantern closed before this assessment finished/);
    expect(engine.calls).toHaveLength(0); // a photo never goes to the cloud without a yes
    expect(await journal.all()).toEqual([]);
  });

  it('an entry owned by a tab that is still open is left alone', async () => {
    const repo = new MemoryRepo();
    const journal = memoryJournal('tab-b', (t) => t === 'tab-a');
    await journal.put({ id: 'busy1', incidentId: 'incident01', createdAt: 1000, area: 'Oak Avenue', photoCount: 1, tab: 'tab-a' });
    const c = tab({ repo, evidence: new MemoryEvidenceStore(), journal }, new Engine());
    expect(await c.actions.recoverInterrupted()).toBe(0);
    expect(repo.reports.size).toBe(0);
    expect(await journal.all()).toHaveLength(1);
  });

  it('a report that was saved just before the tab closed is not overwritten', async () => {
    const repo = new MemoryRepo();
    const journal = memoryJournal('tab-b');
    const c = tab({ repo, evidence: new MemoryEvidenceStore(), journal }, new Engine());
    await repo.saveReport({ id: 'done1', incidentId: 'incident01', authorUid: 'volunteer-1', createdAt: 1, updatedAt: 1, area: 'Elm', noteRedacted: 'x', photoCount: 1, ai: { status: 'done', source: 'on_device', ms: 900, reason: 'r' } });
    await journal.put({ id: 'done1', incidentId: 'incident01', createdAt: 1, area: 'Elm', photoCount: 1, tab: 'tab-gone' });
    expect(await c.actions.recoverInterrupted()).toBe(0);
    expect(repo.reports.get('done1')?.ai.status).toBe('done');
    await tick(); // let the removal settle
    expect(await journal.all()).toEqual([]);
  });

  it('a normal assessment leaves no entry behind: removed once the repo shows the report', async () => {
    const repo = new MemoryRepo();
    const journal = memoryJournal('tab-a');
    const c = tab({ repo, evidence: new MemoryEvidenceStore(), journal }, new Engine());
    await c.actions.refreshDevice();
    const id = await c.actions.assess({ note: 'Water line 20 inches', area: 'Elm', photos: [PHOTO] });
    expect(repo.reports.get(id!)?.ai.status).toBe('done');
    await tick();
    expect(await journal.all()).toEqual([]);
  });

  it('a Firestore write is only queued when saveReport returns: the entry waits for the listener', async () => {
    const repo = new MemoryRepo();
    const journal = memoryJournal('tab-a');
    const c = tab({ repo, evidence: new MemoryEvidenceStore(), journal }, new Engine());
    // A repo that queues the write and reports it later (like Firestore's local cache).
    const queued: Report[] = [];
    repo.saveReport = async (r: Report) => void queued.push(r);
    await c.actions.refreshDevice();
    await c.actions.assess({ note: 'Water line 20 inches', area: 'Elm', photos: [PHOTO] });
    expect(await journal.all()).toHaveLength(1); // not durable yet: still journaled
    c.actions.setReports(queued.map((r) => ({ ...r, sync: 'pending' as const })));
    await tick();
    expect(await journal.all()).toEqual([]);
  });

  it('before sign-in (first launch with no signal) the recovered report goes to the outbox', async () => {
    const repo = new MemoryRepo();
    const journal = memoryJournal('tab-b');
    const outbox = new Map<string, Report>();
    await journal.put({ id: 'lost2', incidentId: 'incident01', createdAt: 5, area: 'Pine Road', photoCount: 0, tab: 'tab-gone' });
    const c = tab({ repo, evidence: new MemoryEvidenceStore(), journal, outbox }, new Engine(), { uid: null });
    expect(await c.actions.recoverInterrupted()).toBe(1);
    expect(outbox.get('lost2')).toMatchObject({ authorUid: 'pending', ai: { status: 'awaiting' } });
    expect(c.state.reports.value[0]).toMatchObject({ id: 'lost2', sync: 'local' });
    expect(await journal.all()).toEqual([]);
  });

  it('an unexpected error during the run removes the entry (the form keeps the draft for another try)', async () => {
    const repo = new MemoryRepo();
    const evidence = new MemoryEvidenceStore();
    const journal = memoryJournal('tab-a');
    const c = tab({ repo, evidence, journal }, new Engine());
    await c.actions.refreshDevice();
    // A bug outside the runner's own error handling (here: reading the policy throws).
    const original = c.state.policy.value;
    c.state.policy.value = new Proxy(original, {
      get(t, k) {
        if (k === 'policy') throw new TypeError('policy exploded');
        return Reflect.get(t, k);
      },
    });
    await expect(c.actions.assess({ note: 'x', area: 'Elm', photos: [PHOTO] })).rejects.toThrow();
    c.state.policy.value = original;
    expect(await journal.all()).toEqual([]);
    expect(evidence.data.size).toBe(0);
  });
});

describe('IndexedDB journal', () => {
  it('stores, lists oldest first, and removes entries; its own tab counts as open', async () => {
    const j = idbJournal();
    await j.put({ id: 'b', incidentId: 'i', createdAt: 2, area: 'B', photoCount: 0, tab: j.tab });
    await j.put({ id: 'a', incidentId: 'i', createdAt: 1, area: 'A', photoCount: 1, tab: 'other' });
    expect((await j.all()).map((e) => e.id)).toEqual(['a', 'b']);
    expect(await j.isLive(j.tab)).toBe(true);
    expect(await j.isLive('other')).toBe(false); // no Web Locks in this runtime: other tabs count as gone
    await j.remove('a');
    await j.remove('b');
    expect(await j.all()).toEqual([]);
  });
});
