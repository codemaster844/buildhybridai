import { beforeEach, describe, expect, it } from 'vitest';
import { createController } from '../../src/app/controller';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import type { DeviceAvailability } from '../../src/ai/types';
import { memoryJournal, type Journal } from '../../src/data/journal';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo, REPORT_WINDOW, type ReportView } from '../../src/data/repoCore';
import { setUiLang } from '../../src/i18n';

/**
 * Firestore lists an incident's latest REPORT_WINDOW reports (500). A busy incident can file more
 * than that while one volunteer's report still waits on their phone (no signal, a busy cloud): that
 * report must stay in My reports, be run by the background pass and found by Try now and crash
 * recovery, while Command counts the window only and says so. A window of 3 stands in for 500.
 */

const WINDOW = 3;
/** The incident's latest 3, as Firestore's `limit(REPORT_WINDOW)` gives the latest 500. */
class SmallWindow extends MemoryRepo {
  override watchReports(id: string, cb: (r: ReportView[], full: boolean) => void) {
    return super.watchReports(id, (r) => cb(r.slice(0, WINDOW), r.length >= WINDOW));
  }
}

const TRIAGE = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: [],
  needs: [],
  waterLineInches: 0,
  occupants: 1,
  summary: 'Tree through the roof.',
  confidence: 'high',
  personalNames: [],
});
const PHOTO = { blob: new Blob(['x'], { type: 'image/jpeg' }), mimeType: 'image/jpeg' as const, base64: 'AAAA', width: 10, height: 10 };

function busy() {
  return Object.assign(new Error('AI: Error fetching from https://x/y: [429 Too Many Requests] Resource has been exhausted (AI/fetch-error)'), {
    code: 'fetch-error',
    customErrorData: { status: 429, errorDetails: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '20s' }] },
  });
}

class Engine implements InferenceEngine {
  device: DeviceAvailability = 'unsupported';
  calls: EngineRequest[] = [];
  next: (() => Promise<EngineResult>)[] = [];
  async generate(req: EngineRequest): Promise<EngineResult> {
    this.calls.push(req);
    const step = this.next.shift();
    if (step) return step();
    return { text: TRIAGE, source: req.mode === 'only_on_device' ? 'on_device' : 'in_cloud', cloudBytes: 0 };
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

/** Wired as src/boot/firebase.tsx wires it: the incident's window and this user's own list. */
async function setup(engine: Engine, repo: MemoryRepo = new SmallWindow(), journal?: Journal) {
  let n = 0;
  let t = 1_000_000;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `rep${++n}abcdef`, now: () => (t += 1000), ...(journal ? { journal } : {}) });
  c.actions.setOnline(true);
  c.actions.setUser('volunteer-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'volunteer-1' });
  repo.watchReports('incident01', (r, full) => c.actions.setReports(r, full));
  repo.watchOwnReports('incident01', 'volunteer-1', (r) => c.actions.setOwnReports(r));
  await c.actions.refreshDevice();
  return { c, repo };
}

const report = (id: string, authorUid: string, createdAt: number, extra: Partial<ReportView> = {}): ReportView => ({
  id,
  incidentId: 'incident01',
  authorUid,
  createdAt,
  updatedAt: createdAt,
  area: 'Oak Avenue',
  noteRedacted: 'Tree on the roof.',
  photoCount: 0,
  ai: { status: 'done', source: 'in_cloud', ms: 900, reason: 'Cloud' },
  sync: 'synced',
  ...extra,
});

beforeEach(() => setUiLang('en'));

describe('more reports than the window, one still waiting on this phone', () => {
  it('saved with no signal, then three more filed: it stays in My reports, Command counts the latest 3 and says so, and reconnecting assesses it', async () => {
    const engine = new Engine();
    const { c, repo } = await setup(engine);
    c.actions.setSessionConsent('granted');
    c.actions.setOnline(false);
    const first = (await c.actions.assess({ photos: [PHOTO], note: 'Water in the basement', area: 'Elm Street' }))!;
    for (const area of ['Oak Avenue', 'Pine Road', 'Cedar Lane']) await c.actions.assess({ photos: [], note: 'Tree on the roof', area });
    expect(repo.reports.size).toBe(4);
    expect(c.state.reports.value.find((r) => r.id === first)?.ai.status).toBe('awaiting');

    expect(c.derived.myReports.value.map((r) => r.area)).toEqual(['Cedar Lane', 'Pine Road', 'Oak Avenue', 'Elm Street']);
    expect(c.state.incidentReports.value.map((r) => r.area)).toEqual(['Cedar Lane', 'Pine Road', 'Oak Avenue']);
    expect(c.state.reportWindowFull.value).toBe(true);

    c.actions.setOnline(true);
    await until(() => c.state.reports.value.find((r) => r.id === first)?.ai.status === 'done');
    expect(repo.reports.get(first)?.triage?.damageLevel).toBe('major');
    expect(engine.calls.filter((q) => q.task === 'triage')).toHaveLength(4);
  });

  it("Try now finds a report of this phone's outside the window", async () => {
    const engine = new Engine();
    engine.next.push(() => Promise.reject(busy()));
    const { c, repo } = await setup(engine);
    c.actions.setSessionConsent('granted');
    const first = (await c.actions.assess({ photos: [PHOTO], note: 'Water in the basement', area: 'Elm Street' }))!;
    expect(c.state.reports.value.find((r) => r.id === first)?.ai.status).toBe('awaiting');
    for (const area of ['Oak Avenue', 'Pine Road', 'Cedar Lane']) await c.actions.assess({ photos: [], note: 'Tree on the roof', area });
    expect(c.state.incidentReports.value.some((r) => r.id === first)).toBe(false);

    expect(await c.actions.retry(first)).toBe(true);
    expect(repo.reports.get(first)?.ai.status).toBe('done');
  });

  it("a tab that closed just after saving: the next start finds that saved report outside the window and doesn't overwrite it", async () => {
    const repo = new SmallWindow();
    repo.reports.set('old1abcdef', report('old1abcdef', 'volunteer-1', 1000, { area: 'Elm Street', noteRedacted: 'Water line 20 inches inside.', photoCount: 1 }));
    for (const [i, id] of ['bob1abcdef', 'bob2abcdef', 'bob3abcdef'].entries()) repo.reports.set(id, report(id, 'bob', 2000 + i));
    const journal = memoryJournal('tab-b');
    await journal.put({ id: 'old1abcdef', incidentId: 'incident01', createdAt: 1000, area: 'Elm Street', photoCount: 1, tab: 'tab-gone' });
    const { c } = await setup(new Engine(), repo, journal);

    expect(await c.actions.recoverInterrupted()).toBe(0);
    expect(repo.reports.get('old1abcdef')).toMatchObject({ noteRedacted: 'Water line 20 inches inside.', ai: { status: 'done' } });
    expect(await journal.all()).toEqual([]);
  });

  it("another volunteer's older reports stay out of this phone's list, and a window that isn't full says nothing", async () => {
    const repo = new SmallWindow();
    repo.reports.set('bob0abcdef', report('bob0abcdef', 'bob', 500));
    repo.reports.set('mine1abcde', report('mine1abcde', 'volunteer-1', 600));
    const { c } = await setup(new Engine(), repo);
    expect(c.state.reportWindowFull.value).toBe(false);
    for (const [i, id] of ['bob1abcdef', 'bob2abcdef', 'bob3abcdef'].entries()) await repo.saveReport(report(id, 'bob', 2000 + i));
    expect(c.state.reportWindowFull.value).toBe(true);
    expect(c.state.reports.value.map((r) => r.id)).toEqual(['bob3abcdef', 'bob2abcdef', 'bob1abcdef', 'mine1abcde']);
    expect(c.derived.myReports.value.map((r) => r.id)).toEqual(['mine1abcde']);
    expect(c.state.incidentReports.value).toHaveLength(3);
  });
});

describe('MemoryRepo: the window and the own list', () => {
  it('the latest `window` reports and whether it is full; the own list has every one of the user’s', async () => {
    const repo = new MemoryRepo(2);
    for (const [i, who] of ['me', 'bob', 'me', 'bob'].entries()) await repo.saveReport(report(`r${i}abcdefgh`, who, 1000 + i));
    let windowed: string[] = [];
    let full = false;
    let own: string[] = [];
    repo.watchReports('incident01', (r, f) => ((windowed = r.map((x) => x.id)), (full = f)));
    repo.watchOwnReports('incident01', 'me', (r) => (own = r.map((x) => x.id)));
    expect(windowed).toEqual(['r3abcdefgh', 'r2abcdefgh']);
    expect(full).toBe(true);
    expect(own).toEqual(['r2abcdefgh', 'r0abcdefgh']);
    expect(new MemoryRepo().watchReports('incident01', () => {})).toBeTypeOf('function');
    expect(REPORT_WINDOW).toBe(500);
  });
});
