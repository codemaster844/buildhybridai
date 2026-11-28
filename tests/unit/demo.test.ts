import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EngineRequest } from '../../src/ai/engine';
import { parseExtraction, parseTriage } from '../../src/ai/parse';
import { DEFAULT_POLICY } from '../../src/ai/policy';
import { runTask } from '../../src/ai/runner';
import { EXTRACT, SITREP, TRIAGE, triageText } from '../../src/ai/tasks';
import type { DeviceAvailability, HybridMode, RouteContext } from '../../src/ai/types';
import { buildSitrepPayload } from '../../src/data/stats';
import type { Report } from '../../src/data/model';
import { DemoEngine } from '../../src/demo/demoEngine';
import { DemoRepo } from '../../src/demo/demoRepo';
import { SAMPLE_NOTES, scriptedRespond } from '../../src/demo/scripted';
import { DEMO_INCIDENT_ID, seedSnapshot, teammateReport } from '../../src/demo/seed';
import { handheld } from '../../src/demo/handheld';

const req = (mode: HybridMode, extra: Partial<EngineRequest> = {}): EngineRequest => ({
  task: 'triage',
  mode,
  system: TRIAGE.system,
  schema: TRIAGE.schema,
  text: triageText(SAMPLE_NOTES.flood, 'Elm Street', 0),
  images: [],
  cloudModel: 'gemini-test',
  ...extra,
});

function engine(device: DeviceAvailability, online: boolean) {
  return new DemoEngine({ isOnline: () => online, device, speed: 0 });
}

describe('DemoEngine follows the four InferenceMode location rules', () => {
  const cases: [HybridMode, DeviceAvailability, boolean, 'on_device' | 'in_cloud' | 'device-error' | 'network-error'][] = [
    ['only_on_device', 'available', false, 'on_device'],
    ['only_on_device', 'unsupported', true, 'device-error'],
    ['prefer_on_device', 'available', true, 'on_device'],
    ['prefer_on_device', 'downloadable', true, 'in_cloud'],
    ['prefer_on_device', 'unsupported', false, 'network-error'],
    ['prefer_in_cloud', 'available', true, 'in_cloud'],
    ['prefer_in_cloud', 'available', false, 'on_device'],
    ['prefer_in_cloud', 'unsupported', false, 'network-error'],
    ['only_in_cloud', 'available', true, 'in_cloud'],
    ['only_in_cloud', 'available', false, 'network-error'],
  ];
  it.each(cases)('%s with device %s, online=%s -> %s', async (mode, device, online, expected) => {
    const p = engine(device, online).generate(req(mode));
    if (expected === 'device-error') return expect(p).rejects.toMatchObject({ name: 'NotSupportedError' });
    if (expected === 'network-error') return expect(p).rejects.toThrow(/Failed to fetch/);
    const r = await p;
    expect(r.source).toBe(expected);
    if (expected === 'on_device') expect(r.cloudBytes).toBe(0);
    else expect(r.cloudBytes).toBeGreaterThan(100);
    expect(parseTriage(r.text).damageLevel).toBe('major');
  });

  it('streams text for situation reports', async () => {
    const seen: string[] = [];
    const payload = buildSitrepPayload('Riverside flood', seedSnapshot(0).reports, 50, 0);
    const r = await engine('available', true).generate({
      ...req('prefer_in_cloud'),
      task: 'sitrep',
      system: SITREP.system,
      schema: undefined,
      text: payload.text,
      onText: (t) => seen.push(t),
    });
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.at(-1)).toBe(r.text);
    expect(r.text).toContain('## Priority actions (next 12 hours)');
    expect(r.text).toContain('R01 (destroyed, Oak Avenue)');
  });

  it("the scripted SITREP's caveat holds with reports waiting to sync or awaiting AI", () => {
    // The coordinator's own device counts its unsynced reports too (README's headline shot shows
    // "5 waiting to sync" beside it), so the caveat can't claim the counts are synced reports only.
    const reports = seedSnapshot(0).reports;
    const caveats = (rs: Report[]) => scriptedRespond(SITREP.system, buildSitrepPayload('Riverside flood', rs, 50, 0).text).split('## Gaps & caveats\n')[1];
    const all = caveats(reports);
    expect(all).toBe('- Counts cover the reports received so far; teams in the field may hold more not yet synced.');
    expect(all).not.toMatch(/synced reports only/);
    const waiting = reports.slice(0, 2).map((r) => ({ ...r, triage: undefined }));
    expect(caveats([...waiting, ...reports.slice(2)])).toMatch(/\n- 2 more reports are still awaiting AI assessment and not in these counts\.$/);
    expect(caveats([waiting[0], ...reports.slice(1)])).toMatch(/\n- 1 more report is still awaiting AI assessment/);
  });

  it('a sample photo hint stands in for vision when the note is empty', async () => {
    const r = await engine('available', true).generate(
      req('only_on_device', { text: triageText('', '', 1), images: [{ mimeType: 'image/jpeg', base64: 'x', hint: 'Floodwater about 2 ft up the outside walls.' }] }),
    );
    const t = parseTriage(r.text);
    expect(t.waterLineInches).toBe(24);
    expect(t.hazards).toContain('standing_water');
  });

  it('a photo with no note and no hint gives a low-confidence answer (prompts a second opinion)', () => {
    const t = parseTriage(scriptedRespond(TRIAGE.system, triageText('', '', 1)));
    expect(t.confidence).toBe('low');
  });

  it('simulates the Gemini Nano download after a click', async () => {
    const e = engine('downloadable', true);
    const progress: number[] = [];
    await e.initializeDevice((p) => progress.push(p));
    expect(progress.at(0)).toBe(0);
    expect(progress.at(-1)).toBe(1);
    expect(await e.deviceAvailability()).toBe('available');
    await expect(engine('unsupported', true).initializeDevice(() => {})).rejects.toMatchObject({ name: 'NotSupportedError' });
  });

  it('runs through the real runner + router: offline triage stays on-device and the receipt says 0 bytes', async () => {
    const ctx: RouteContext = { online: false, device: 'available', policy: DEFAULT_POLICY, photoConsent: 'unknown', override: 'auto', cloudCallsUsed: 0 };
    const res = await runTask(engine('available', false), {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 1 },
      ctx,
      cloudModel: 'gemini-test',
      build: () => ({ text: triageText(SAMPLE_NOTES.tree, 'Maple Court', 1), images: [{ mimeType: 'image/jpeg', base64: 'abc' }] }),
    });
    expect(res.status).toBe('done');
    expect(res.source).toBe('on_device');
    expect(res.receipt.attempts.every((a) => a.cloudBytes === 0)).toBe(true);
  });

  it('extraction output parses with the app parser', () => {
    const x = parseExtraction(scriptedRespond(EXTRACT.system, SAMPLE_NOTES.flood));
    expect(x.personalNames).toEqual(['Maria']);
    expect(x.needs).toContain('power_dependent_medical');
  });
});

describe('DemoRepo simulates Firestore offline sync', () => {
  afterEach(() => vi.useRealTimers());

  const report = (id: string): Report => ({
    id,
    incidentId: DEMO_INCIDENT_ID,
    authorUid: 'demo-you',
    createdAt: 1,
    updatedAt: 1,
    area: 'Elm Street',
    noteRedacted: '[person] needs help',
    photoCount: 1,
    triage: { ...parseTriage(scriptedRespond(TRIAGE.system, triageText(SAMPLE_NOTES.flood, '', 1))) },
    ai: { status: 'done', source: 'on_device', ms: 900, reason: 'test' },
  });

  it('writes land as pending, sync after the ack while online, and wait while offline', async () => {
    vi.useFakeTimers();
    let online = false;
    const saves: number[] = [];
    const repo = new DemoRepo(seedSnapshot(0), { isOnline: () => online, save: (s) => saves.push(s.reports.length), ackMs: 500 });
    let latest: { id: string; sync: string }[] = [];
    repo.watchReports(DEMO_INCIDENT_ID, (r) => (latest = r));
    await repo.saveReport(report('mine1'));
    expect(latest.find((r) => r.id === 'mine1')?.sync).toBe('pending');
    vi.advanceTimersByTime(2000);
    expect(repo.pendingCount()).toBe(1); // offline: still waiting
    online = true;
    repo.kick();
    vi.advanceTimersByTime(600);
    expect(latest.find((r) => r.id === 'mine1')?.sync).toBe('synced');
    expect(saves.at(-1)).toBe(10); // persisted: 9 seeded + mine
  });

  it('a report reaches the team when it first syncs, as Firestore\'s server time for the write (run 54); seeded ones never do', async () => {
    vi.useFakeTimers({ now: 10_000 });
    let online = false;
    const repo = new DemoRepo(seedSnapshot(0), { isOnline: () => online, ackMs: 500 });
    let latest: { id: string; reachedAt?: number }[] = [];
    repo.watchReports(DEMO_INCIDENT_ID, (r) => (latest = r));
    await repo.saveReport(report('mine3'));
    vi.advanceTimersByTime(5_000); // offline: not yet
    expect(latest.find((r) => r.id === 'mine3')?.reachedAt).toBeUndefined();
    online = true;
    repo.kick();
    vi.advanceTimersByTime(600);
    const reached = latest.find((r) => r.id === 'mine3')?.reachedAt;
    expect(reached).toBe(10_000 + 5_000 + 500);
    // A later change syncs again, but the report reached the team the first time.
    await repo.updateReport(DEMO_INCIDENT_ID, 'mine3', { verified: { by: 'demo-you', at: 1 } });
    vi.advanceTimersByTime(600);
    expect(latest.find((r) => r.id === 'mine3')?.reachedAt).toBe(reached);
    expect(latest.filter((r) => r.id !== 'mine3').every((r) => r.reachedAt === undefined)).toBe(true);
  });

  it('keeps the storage privacy boundary: personal names never stored', async () => {
    const repo = new DemoRepo(seedSnapshot(0), { isOnline: () => true });
    let latest: { id: string; triage?: { personalNames: string[] } }[] = [];
    repo.watchReports(DEMO_INCIDENT_ID, (r) => (latest = r));
    const r = report('mine2');
    expect(r.triage!.personalNames).toEqual(['Maria']);
    await repo.saveReport(r);
    expect(latest.find((x) => x.id === 'mine2')?.triage?.personalNames).toEqual([]);
  });

  it('a teammate report arrives through the listener and is remembered', () => {
    const repo = new DemoRepo(seedSnapshot(0), { isOnline: () => true });
    expect(repo.teammateArrived).toBe(false);
    repo.receive(teammateReport(DEMO_INCIDENT_ID, 0));
    expect(repo.teammateArrived).toBe(true);
  });
});

describe('demo seed data', () => {
  const snap = seedSnapshot(Date.UTC(2026, 10, 14, 15));
  it('is de-identified like real stored reports', () => {
    const all = [...snap.reports, teammateReport(snap.incident.id, 0)];
    for (const r of all) {
      expect(r.noteRedacted).not.toMatch(/\b\d{1,5}\s+[A-Z][a-z]+\s+(Street|Avenue|Road|Lane|Court)\b/);
      expect(r.triage?.personalNames).toEqual([]);
      expect(r.area).not.toMatch(/^\d/);
    }
    expect(new Set(all.map((r) => r.id)).size).toBe(all.length);
  });
  it('produces a sitrep payload whose most urgent line is the trapped person', () => {
    const p = buildSitrepPayload(snap.incident.name, snap.reports, 50, 0);
    expect(p.total).toBe(9);
    expect(p.text.split('\n').find((l) => l.startsWith('R01'))).toContain('trapped');
  });
});

describe('DemoEngine staged trouble (the demo shows how Lantern handles real hardware)', () => {
  it('a staged busy cloud throws the same 429 Firebase AI Logic throws, once, and the runner reads it as such', async () => {
    const e = engine('unsupported', true);
    e.stage('busy-cloud');
    expect(e.staged('busy-cloud')).toBe(true);
    const res = await runTask(e, {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 0 },
      ctx: { online: true, device: 'unsupported', policy: DEFAULT_POLICY, photoConsent: 'granted', override: 'auto', cloudCallsUsed: 0 },
      cloudModel: 'gemini-test',
      build: () => ({ text: triageText(SAMPLE_NOTES.flood, 'Elm Street', 0), images: [] }),
    });
    expect(res).toMatchObject({ status: 'defer', cause: 'cloud_rate_limit', retryAfterMs: 20_000, transient: true });
    expect(e.staged('busy-cloud')).toBe(false);
    expect((await e.generate(req('only_in_cloud'))).source).toBe('in_cloud');
  });

  it("with Gemini Nano ready, PREFER_IN_CLOUD falls back to the device on that error, like the SDK", async () => {
    const e = engine('available', true);
    e.stage('busy-cloud');
    expect((await e.generate(req('prefer_in_cloud'))).source).toBe('on_device');
  });

  it('a staged slow run applies to the next on-device assessment only, not to live extraction', async () => {
    const e = engine('available', true);
    e.stage('slow-device');
    await e.generate({ ...req('only_on_device'), task: 'extract' });
    expect(e.staged('slow-device')).toBe(true);
    await e.generate(req('only_on_device'));
    expect(e.staged('slow-device')).toBe(false);
  });
});

describe('the demo starts as the device in hand (run 59): a phone or tablet has no built-in AI', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const ANDROID_PHONE = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
  const ANDROID_TABLET = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
  const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
  const LINUX_HEADLESS = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36';

  it('phones: iPhone, Android with Mobile, or a client hint that says mobile', () => {
    expect(handheld({ userAgent: IPHONE, maxTouchPoints: 5 })).toBe('phone');
    expect(handheld({ userAgent: ANDROID_PHONE, maxTouchPoints: 5 })).toBe('phone');
    expect(handheld({ userAgent: ANDROID_TABLET, userAgentData: { mobile: true } })).toBe('phone');
  });

  it("tablets: an iPad, even when Safari sends a Mac's user agent, and Android without Mobile", () => {
    expect(handheld({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', maxTouchPoints: 5 })).toBe('tablet');
    expect(handheld({ userAgent: MAC, maxTouchPoints: 5 })).toBe('tablet');
    expect(handheld({ userAgent: ANDROID_TABLET, maxTouchPoints: 5, userAgentData: { mobile: false } })).toBe('tablet');
  });

  it('desktops keep Gemini Nano: a Mac, Windows (a Windows tablet too: touch, desktop Chrome) and the headless Chromium the tests and the film use', () => {
    expect(handheld({ userAgent: MAC, maxTouchPoints: 0 })).toBeNull();
    expect(handheld({ userAgent: WINDOWS, maxTouchPoints: 10 })).toBeNull();
    expect(handheld({ userAgent: LINUX_HEADLESS, userAgentData: { mobile: false } })).toBeNull();
    expect(handheld({ userAgent: '' })).toBeNull();
  });
});
