import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import type { DeviceAvailability } from '../../src/ai/types';
import { createController } from '../../src/app/controller';
import { imageSize } from '../../src/data/imageSize';
import type { Triage } from '../../src/data/model';
import { MemoryEvidenceStore, type StoredPhoto } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repoCore';
import { setUiLang } from '../../src/i18n';
import {
  buildTeamBatch,
  buildTeamBatchResult,
  buildTeamRequest,
  buildTeamResult,
  looksLikeTeamFile,
  parseTeamFile,
  SAMPLE_REQUEST_ID,
  sampleTeamRequest,
  TEAM_REQUEST_FORMAT,
  TEAM_RESULT_FORMAT,
  TEAM_BATCH_MAX,
  teamFileName,
  type TeamRequest,
  type TeamResult,
} from '../../src/data/teamAssess';

/**
 * Team-laptop files: a phone with no built-in AI passes one report's photos and note to a
 * teammate's Gemini Nano laptop, which sends back only the assessment. Both files come from
 * another device, so parsing is strict and rebuilds every field.
 */

const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==';
const T0 = Date.UTC(2026, 10, 17, 15);
const tri = (over: Partial<Triage> = {}): Triage => ({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['gas_leak'],
  needs: ['medical'],
  waterLineInches: 24,
  occupants: 1,
  summary: 'Water about 2 ft inside; oxygen user without power.',
  confidence: 'high',
  personalNames: ['Maria'],
  ...over,
});
const incident = { id: 'riverside01', name: 'Riverside flood' };
const request = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    ...buildTeamRequest(incident, { id: 'rep1abc', createdAt: T0 }, { note: 'Maria (78) uses oxygen. 412 Elm St.', area: '412 Elm Street', photos: [{ base64: JPEG, width: 1024, height: 768 }] }, new Date(T0)),
    ...over,
  });

describe('the request file (phone → team laptop)', () => {
  it('carries the photos and the note as typed, the area without its house number, and the note language', () => {
    const req = buildTeamRequest(incident, { id: 'rep1abc', createdAt: T0 }, { note: 'Doña Rosa usa oxígeno.', area: 'Calle Olmo 412', lang: 'es', photos: [{ base64: JPEG, width: 10, height: 10, hint: 'flood' }] });
    expect(req).toMatchObject({ format: TEAM_REQUEST_FORMAT, version: 1, reportId: 'rep1abc', note: 'Doña Rosa usa oxígeno.', lang: 'es' });
    expect(req.area).not.toContain('412');
    expect(req.photos).toEqual([{ base64: JPEG, width: 10, height: 10, hint: 'flood' }]);
    const parsed = parseTeamFile(JSON.stringify(req));
    expect(parsed).toMatchObject({ ok: true, kind: 'request', file: { reportId: 'rep1abc', incident, lang: 'es' } });
  });

  it('keeps at most three photos', () => {
    const p = { base64: JPEG, width: 1, height: 1 };
    expect(buildTeamRequest(incident, { id: 'r1', createdAt: T0 }, { note: '', area: '', photos: [p, p, p, p] }).photos).toHaveLength(3);
    expect(parseTeamFile(request({ photos: [p, p, p, p] }))).toEqual({ ok: false, error: 'bad_file' });
  });

  it('accepts JPEG photos only, as clean base64', () => {
    expect(parseTeamFile(request({ photos: [{ base64: PNG, width: 1, height: 1 }] }))).toEqual({ ok: false, error: 'bad_file' });
    expect(parseTeamFile(request({ photos: [{ base64: `${JPEG}<script>`, width: 1, height: 1 }] }))).toEqual({ ok: false, error: 'bad_file' });
    expect(parseTeamFile(request({ photos: [{ base64: JPEG, width: 0, height: 1 }] }))).toEqual({ ok: false, error: 'bad_file' });
    expect(parseTeamFile(request({ photos: [{ base64: '/9j/' + 'A'.repeat(3_000_000), width: 1, height: 1 }] }))).toEqual({ ok: false, error: 'bad_file' });
  });

  it('refuses what is not one, a newer version, a bad id or an empty request', () => {
    expect(parseTeamFile('not json')).toEqual({ ok: false, error: 'not_json' });
    expect(parseTeamFile(JSON.stringify({ format: 'lantern-handoff', version: 1 }))).toEqual({ ok: false, error: 'not_team_file' });
    expect(parseTeamFile(request({ version: 2 }))).toEqual({ ok: false, error: 'newer_version' });
    expect(parseTeamFile(request({ reportId: '../etc' }))).toEqual({ ok: false, error: 'bad_file' });
    expect(parseTeamFile(request({ incident: { id: 'a b', name: 'x' } }))).toEqual({ ok: false, error: 'bad_file' });
    expect(parseTeamFile(request({ photos: [], note: '  ' }))).toEqual({ ok: false, error: 'bad_file' });
    expect(parseTeamFile('x'.repeat(10 * 1024 * 1024 + 1))).toEqual({ ok: false, error: 'too_big' });
  });

  it('runs the area rules again and drops unknown fields', () => {
    const parsed = parseTeamFile(request({ area: '77 Oak Avenue', extra: 'drop me' }));
    expect(parsed.ok && parsed.kind === 'request' && parsed.file.area).not.toContain('77');
    expect(parsed.ok && 'extra' in parsed.file).toBe(false);
  });
});

describe('the sample request (Command → Hand off → Try a sample request)', () => {
  // The bundled sample itself, as the hosted app serves it: it has to pass the same strict parser.
  const manifest = JSON.parse(readFileSync('public/samples/manifest.json', 'utf8')) as { samples: { file: string; note: string; note_es: string; hint: string }[] };
  const sample = manifest.samples[0];
  const bytes = readFileSync(`public/samples/${sample.file}`);
  const size = imageSize(new Uint8Array(bytes))!;
  const photo = { base64: bytes.toString('base64'), ...size };

  it('is made from the first bundled sample, its drawing, note and hint, and opens like a file from a phone', () => {
    expect(size.width).toBeGreaterThan(0);
    const parsed = parseTeamFile(JSON.stringify(sampleTeamRequest(sample, photo, 'en', new Date(T0))));
    expect(parsed).toMatchObject({ ok: true, kind: 'request', file: { reportId: SAMPLE_REQUEST_ID, incident: { id: 'sample-team', name: 'Sample request' }, area: 'Juniper Lane', note: sample.note } });
    if (!parsed.ok || parsed.kind !== 'request') throw new Error('not a request');
    expect(parsed.file.photos).toEqual([{ ...photo, hint: sample.hint }]);
    expect(parsed.file.lang).toBeUndefined();
  });

  it('in Spanish, carries the Spanish note and its language', () => {
    const parsed = parseTeamFile(JSON.stringify(sampleTeamRequest(sample, photo, 'es', new Date(T0))));
    expect(parsed).toMatchObject({ ok: true, kind: 'request', file: { incident: { name: 'Solicitud de ejemplo' }, note: sample.note_es, lang: 'es' } });
  });
});

describe('the result file (team laptop → phone)', () => {
  it('carries the assessment without names, and the names apart for the phone to redact its own note', () => {
    const res = buildTeamResult({ incident, reportId: 'rep1abc' }, tri({ personalNames: ['Maria', ' Maria ', ''] }), 1234.4, new Date(T0));
    expect(res).toMatchObject({ format: TEAM_RESULT_FORMAT, incidentId: 'riverside01', reportId: 'rep1abc', names: ['Maria'], ms: 1234 });
    expect(res.triage.personalNames).toEqual([]);
    const parsed = parseTeamFile(JSON.stringify(res));
    expect(parsed).toMatchObject({ ok: true, kind: 'result', file: { reportId: 'rep1abc', names: ['Maria'], triage: { damageLevel: 'major', personalNames: [] } } });
  });

  it('refuses an invalid assessment, too many names or a bad time', () => {
    const ok = buildTeamResult({ incident, reportId: 'rep1abc' }, tri(), 900);
    const bad = (over: Record<string, unknown>) => parseTeamFile(JSON.stringify({ ...ok, ...over }));
    expect(bad({ triage: { ...ok.triage, damageLevel: 'apocalyptic' } })).toEqual({ ok: false, error: 'bad_file' });
    expect(bad({ triage: undefined })).toEqual({ ok: false, error: 'bad_file' });
    expect(bad({ names: Array.from({ length: 21 }, (_, i) => `n${i}`) })).toEqual({ ok: false, error: 'bad_file' });
    expect(bad({ names: ['x'.repeat(61)] })).toEqual({ ok: false, error: 'bad_file' });
    expect(bad({ ms: -1 })).toEqual({ ok: false, error: 'bad_file' });
    expect(bad({ reportId: 'a/b' })).toEqual({ ok: false, error: 'bad_file' });
  });
});

describe('telling the files apart', () => {
  it('is cheap and names files by report, not by house', () => {
    expect(looksLikeTeamFile(request())).toBe(true);
    expect(looksLikeTeamFile(JSON.stringify(buildTeamResult({ incident, reportId: 'r1' }, tri(), 1)))).toBe(true);
    expect(looksLikeTeamFile('{"format":"lantern-handoff","version":1}')).toBe(false);
    expect(teamFileName('request', 'rep1abc')).toBe('lantern-assess-rep1abc.json');
    expect(teamFileName('result', 'r-1/2')).toBe('lantern-result-r12.json');
  });
});

// ---------- the round trip, through two controllers ----------

class Engine implements InferenceEngine {
  calls: EngineRequest[] = [];
  fail = false;
  level: Triage['damageLevel'] = 'major';
  needs: Triage['needs'] = ['medical'];
  /** The answer to the trapped check. */
  trapped = true;
  /** Holds a run until the test releases it. */
  gate: Promise<void> | null = null;
  constructor(public device: DeviceAvailability) {}
  async generate(req: EngineRequest): Promise<EngineResult> {
    this.calls.push(req);
    if (this.gate) await this.gate;
    if (req.mode !== 'only_in_cloud' && this.device !== 'available') throw new Error('On-device model is not available.');
    if (this.fail) throw new Error('The model crashed (simulated).');
    const source = req.mode === 'only_in_cloud' ? 'in_cloud' : 'on_device';
    if (req.variant === 'trapped-check') return { text: JSON.stringify({ trapped: this.trapped, quote: '' }), source, cloudBytes: 0 };
    return { text: JSON.stringify({ ...tri(), damageLevel: this.level, needs: this.needs }), source, cloudBytes: source === 'in_cloud' ? 1000 : 0 };
  }
  async deviceAvailability() {
    return this.device;
  }
  async initializeDevice() {}
}

const photo: StoredPhoto = { blob: new Blob(['x']), base64: JPEG, mimeType: 'image/jpeg', width: 1024, height: 768 };

async function device(kind: 'phone' | 'laptop', uid: string) {
  const repo = new MemoryRepo();
  const engine = new Engine(kind === 'phone' ? 'unavailable' : 'available');
  let n = 0;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `${kind}${++n}abcdef`, now: () => T0 });
  c.actions.setOnline(kind === 'laptop');
  c.actions.setUser(uid);
  c.actions.setIncident({ id: 'riverside01', name: 'Riverside flood', createdAt: 0, createdBy: uid });
  repo.watchReports('riverside01', (r) => c.actions.setReports(r));
  await c.actions.refreshDevice();
  return { c, repo, engine };
}

describe('assess on a team laptop', () => {
  beforeEach(() => setUiLang('en'));

  it('a phone with no built-in AI saves the report, the laptop assesses it on its own device, the phone applies it and syncs', async () => {
    const phone = await device('phone', 'volunteer-1');
    const id = (await phone.c.actions.assess({ photos: [photo], note: 'Water 2 ft. Maria (78) uses oxygen.', area: '412 Elm Street' }))!;
    expect(phone.c.state.reports.value.find((r) => r.id === id)?.ai.status).toBe('awaiting');
    expect(phone.repo.reports.get(id)?.noteRedacted).toBe(''); // held back: no device has found the names yet

    const file = (await phone.c.actions.teamRequestFile(id))!;
    expect(file.name).toBe(`lantern-assess-${id.slice(0, 10)}.json`);
    expect(phone.engine.calls.filter((r) => r.mode === 'only_in_cloud')).toEqual([]);

    const laptop = await device('laptop', 'team-lead');
    const opened = await laptop.c.actions.openTeamFile(file.text);
    expect(opened).toMatchObject({ ok: true, kind: 'request', request: { reportId: id, note: 'Water 2 ft. Maria (78) uses oxygen.' } });
    if (!opened.ok || opened.kind !== 'request') throw new Error('no request');
    const done = await laptop.c.actions.assessTeamRequest(opened.request, [photo]);
    expect(done).toMatchObject({ ok: true, triage: { damageLevel: 'major' } });
    expect(laptop.engine.calls.map((r) => r.mode)).toEqual(['only_on_device']);
    expect(laptop.engine.calls[0].text).toContain('Maria'); // on-device sees the note as typed, as on the phone's own device
    expect(laptop.repo.reports.size).toBe(0); // nothing stored on the laptop
    if (!done.ok) throw new Error('not assessed');
    expect(done.text).not.toContain(JPEG.slice(0, 40)); // the result carries no photo

    const applied = await phone.c.actions.openTeamFile(done.text);
    expect(applied).toEqual({ ok: true, kind: 'result', reportId: id, level: 'major', already: false });
    const synced = phone.repo.reports.get(id)!;
    expect(synced.ai).toMatchObject({ status: 'done', source: 'on_device', via: 'team_laptop' });
    expect(synced.noteRedacted).toBe('Water 2 ft. [person] (78) uses oxygen.');
    expect(synced.triage?.personalNames ?? []).toEqual([]); // names never stored
    expect(await phone.c.actions.openTeamFile(done.text)).toMatchObject({ ok: true, already: true });
  });

  it('once the result is applied, the report is never run again on the phone: not by the sweep, not by Try now, not with consent', async () => {
    const phone = await device('phone', 'volunteer-1');
    const id = (await phone.c.actions.assess({ photos: [photo], note: 'Water 2 ft. Maria (78) uses oxygen.', area: 'Elm Street' }))!;
    const laptop = await device('laptop', 'team-lead');
    const opened = await laptop.c.actions.openTeamFile((await phone.c.actions.teamRequestFile(id))!.text);
    if (!opened.ok || opened.kind !== 'request') throw new Error('no request');
    const done = await laptop.c.actions.assessTeamRequest(opened.request, [photo]);
    if (!done.ok) throw new Error('not assessed');
    expect(await phone.c.actions.openTeamFile(done.text)).toMatchObject({ ok: true, already: false });

    // Later the phone could run it itself: online, a yes for the cloud, even its own model.
    const before = phone.engine.calls.length;
    phone.c.actions.setOnline(true);
    phone.c.actions.setSessionConsent('granted');
    expect(await phone.c.actions.processDeferred(false)).toBe(0);
    expect(await phone.c.actions.retry(id, true)).toBe(false);
    phone.engine.device = 'available';
    await phone.c.actions.refreshDevice();
    expect(await phone.c.actions.processDeferred(false)).toBe(0);
    expect(phone.engine.calls.length).toBe(before);
    expect(phone.repo.reports.get(id)?.ai).toMatchObject({ status: 'done', via: 'team_laptop' });
  });

  it('a result that lands while the phone is running the same report wins; the late run does not overwrite it', async () => {
    const phone = await device('phone', 'volunteer-1');
    const id = (await phone.c.actions.assess({ photos: [photo], note: 'Water 2 ft. Maria (78) uses oxygen.', area: 'Elm Street' }))!;
    const laptop = await device('laptop', 'team-lead');
    const opened = await laptop.c.actions.openTeamFile((await phone.c.actions.teamRequestFile(id))!.text);
    if (!opened.ok || opened.kind !== 'request') throw new Error('no request');
    const done = await laptop.c.actions.assessTeamRequest(opened.request, [photo]);
    if (!done.ok) throw new Error('not assessed');

    // The phone's own model becomes ready, and its automatic sweep starts on the report; the team result arrives mid-run.
    phone.engine.level = 'minor';
    let release!: () => void;
    phone.engine.gate = new Promise((r) => (release = r));
    const before = phone.engine.calls.length;
    phone.engine.device = 'available';
    const refreshed = phone.c.actions.refreshDevice();
    await expect.poll(() => phone.engine.calls.length).toBe(before + 1); // the phone's own run has started
    expect(await phone.c.actions.openTeamFile(done.text)).toMatchObject({ ok: true, level: 'major' });
    release();
    await refreshed;
    await expect.poll(() => phone.c.state.busy.value.size).toBe(0);
    expect(phone.repo.reports.get(id)).toMatchObject({ triage: { damageLevel: 'major' }, ai: { via: 'team_laptop' } });
  });

  it("the laptop never sends a teammate's photos to the cloud: not with this session's consent, a cloud override, or a failed run", async () => {
    const laptop = await device('laptop', 'team-lead');
    laptop.c.actions.setSessionConsent('granted');
    laptop.c.actions.setOverride('cloud');
    const req = JSON.parse(request()) as TeamRequest;
    expect(await laptop.c.actions.assessTeamRequest(req, [photo])).toMatchObject({ ok: true });
    laptop.engine.fail = true;
    expect(await laptop.c.actions.assessTeamRequest(req, [photo])).toMatchObject({ ok: false, reason: 'failed' });
    laptop.engine.device = 'unavailable';
    await laptop.c.actions.refreshDevice();
    expect(await laptop.c.actions.assessTeamRequest(req, [photo])).toMatchObject({ ok: false, reason: 'no_device' });
    expect(laptop.engine.calls.map((r) => r.mode)).toEqual(['only_on_device', 'only_on_device']);
  });

  it('a "trapped" from the laptop\'s Gemini Nano is asked again there, on the device: two noes take it off the result, a yes keeps it', async () => {
    const laptop = await device('laptop', 'team-lead');
    laptop.engine.needs = ['trapped', 'medical'];
    laptop.engine.trapped = false;
    const req = JSON.parse(request()) as TeamRequest;
    const dropped = await laptop.c.actions.assessTeamRequest(req, [photo]);
    if (!dropped.ok) throw new Error('not assessed');
    expect(dropped.triage.needs).toEqual(['medical']);
    const checks = laptop.engine.calls.filter((r) => r.variant === 'trapped-check');
    expect(checks.map((r) => r.mode)).toEqual(['only_on_device', 'only_on_device']);
    expect(checks[0].text).toContain('Maria (78) uses oxygen.');
    laptop.engine.trapped = true;
    const kept = await laptop.c.actions.assessTeamRequest(req, [photo]);
    if (!kept.ok) throw new Error('not assessed');
    expect(kept.triage.needs).toEqual(['trapped', 'medical']);
  });

  it('a laptop whose Gemini Nano is still downloading says so, not that it never can; neither one runs anything', async () => {
    const laptop = await device('laptop', 'team-lead');
    laptop.c.actions.setSessionConsent('granted');
    const req = JSON.parse(request()) as TeamRequest;
    for (const d of ['downloadable', 'downloading'] as const) {
      laptop.engine.device = d;
      await laptop.c.actions.refreshDevice();
      const res = await laptop.c.actions.assessTeamRequest(req, [photo]);
      expect(res).toMatchObject({ ok: false, reason: 'no_device', message: expect.stringMatching(/^Gemini Nano isn't ready on this device yet: finish its download in Hybrid AI\. .*never sends a teammate's photos to the cloud/) });
    }
    laptop.engine.device = 'unsupported';
    await laptop.c.actions.refreshDevice();
    expect(await laptop.c.actions.assessTeamRequest(req, [photo])).toMatchObject({ ok: false, message: expect.stringMatching(/^This device can't run Gemini Nano/) });
    expect(laptop.engine.calls).toEqual([]);
  });

  it('a result applies only to my own report that is still waiting, in the open incident', async () => {
    const phone = await device('phone', 'volunteer-1');
    const id = (await phone.c.actions.assess({ photos: [photo], note: 'Roof gone.', area: 'Oak Ave' }))!;
    const result = (over: Record<string, unknown> = {}) => JSON.stringify({ ...buildTeamResult({ incident, reportId: id }, tri(), 900), ...over });
    expect(await phone.c.actions.openTeamFile(result({ incidentId: 'other01' }))).toEqual({ ok: false, error: 'no_incident' });
    expect(await phone.c.actions.openTeamFile(result({ reportId: 'someoneelse1' }))).toEqual({ ok: false, error: 'no_report' });
    expect(await phone.c.actions.openTeamFile('{"format":"lantern-assess-result","version":1}')).toEqual({ ok: false, error: 'bad_file' });
    await phone.c.actions.openTeamFile(result());
    expect(await phone.c.actions.openTeamFile(result({ triage: { ...tri(), personalNames: [], damageLevel: 'minor' } }))).toEqual({ ok: false, error: 'not_waiting' });
    // No request file for a report that already has its assessment, or one whose photos are gone.
    expect(await phone.c.actions.teamRequestFile(id)).toBeNull();
  });

  it("a result whose summary names someone is stored with that name redacted, as the note is", async () => {
    const phone = await device('phone', 'volunteer-1');
    const id = (await phone.c.actions.assess({ photos: [photo], note: 'Water 2 ft. Maria uses oxygen.', area: 'Oak Ave' }))!;
    // A file from an older laptop build, or edited by hand: the names apart, but one still in the summary.
    const file = JSON.stringify(buildTeamResult({ incident, reportId: id }, tri({ summary: 'Maria relies on oxygen; water 2 ft.', personalNames: ['Maria'] }), 900));
    expect(await phone.c.actions.openTeamFile(file)).toMatchObject({ ok: true, kind: 'result', already: false });
    const synced = phone.repo.reports.get(id)!;
    expect(synced.triage?.summary).toBe('[person] relies on oxygen; water 2 ft.');
    expect(synced.noteRedacted).toBe('Water 2 ft. [person] uses oxygen.');
  });

  it('a note longer than a request file holds is cut to fit, and the phone shares only the part the laptop read', async () => {
    const phone = await device('phone', 'volunteer-1');
    // Phone numbers redact shorter, so without the cut the redacted note would pull in a tail no device read for names.
    const head = 'Water 2 ft. Maria (78) uses oxygen. Call 732-555-0142 or 732-555-0143. '.repeat(40);
    const note = `${head}${'Roof tarp needed. '.repeat(68)}Ask for Zed at the shelter.`;
    expect(note.length).toBeGreaterThan(4000);
    const area = `Elm Street ${'near the mill road '.repeat(20)}`;
    const id = (await phone.c.actions.assess({ photos: [photo], note, area }))!;
    const file = (await phone.c.actions.teamRequestFile(id))!;
    const parsed = parseTeamFile(file.text);
    if (!parsed.ok || parsed.kind !== 'request') throw new Error(`refused: ${JSON.stringify(parsed)}`);
    expect(parsed.file.note.length).toBeLessThanOrEqual(4000);
    expect(parsed.file.note.endsWith('…')).toBe(true);
    expect(parsed.file.note).not.toContain('Zed');
    expect(parsed.file.area.length).toBeLessThanOrEqual(200);

    const laptop = await device('laptop', 'team-lead');
    const done = await laptop.c.actions.assessTeamRequest(parsed.file, [photo]);
    if (!done.ok) throw new Error('not assessed');
    await phone.c.actions.openTeamFile(done.text);
    const stored = phone.repo.reports.get(id)!.noteRedacted;
    expect(stored.length).toBeLessThanOrEqual(4000);
    expect(stored).not.toContain('Maria');
    expect(stored).not.toContain('Zed');
    expect(stored.startsWith('Water 2 ft. [person] (78) uses oxygen. Call [phone] or [phone].')).toBe(true);
  });

  it('a phone number, email, house number or "Name (age)" across the cut is never stored in part', async () => {
    const head = 'tarp '.repeat(799); // 3,995 characters: each token starts there and runs past the cut at 3,999
    for (const [token, leaks] of [
      ['732-555-0142', ['732', '555', '0142']],
      ['rosa.diaz@example.org', ['rosa', 'diaz', '@']],
      ['Rosa (81)', ['Rosa', '(8']],
      ['412 Elm Street', ['412']],
      ['Dr. Okafor', ['Okafor', 'Dr.']],
    ] as const) {
      const phone = await device('phone', 'volunteer-1');
      const id = (await phone.c.actions.assess({ photos: [photo], note: `${head}${token} and more after it.`, area: 'Elm Street' }))!;
      const file = (await phone.c.actions.teamRequestFile(id))!;
      const parsed = parseTeamFile(file.text);
      if (!parsed.ok || parsed.kind !== 'request') throw new Error('refused');
      expect(parsed.file.note, token).toBe(`${head.trimEnd()}…`); // cut before the token, at a space
      const laptop = await device('laptop', 'team-lead');
      const done = await laptop.c.actions.assessTeamRequest(parsed.file, [photo]);
      if (!done.ok) throw new Error('not assessed');
      await phone.c.actions.openTeamFile(done.text);
      const stored = phone.repo.reports.get(id)!.noteRedacted;
      for (const bit of leaks) expect(stored, token).not.toContain(bit);
    }
  });
});

describe('a whole shift at once (batch files)', () => {
  beforeEach(() => setUiLang('en'));

  it('the phone puts every waiting report in one file; the laptop assesses each on its own device; one results file applies them all', async () => {
    const phone = await device('phone', 'volunteer-1');
    const ids: string[] = [];
    for (const note of ['Water 2 ft. Maria (78) uses oxygen.', 'Tree on the roof, no one home.', 'Shingles gone, family of four inside.'])
      ids.push((await phone.c.actions.assess({ photos: [photo], note, area: 'Elm Street' }))!);
    expect(phone.c.derived.teamWaiting.value).toBe(3);
    const file = (await phone.c.actions.teamBatchFile())!;
    expect(file).toMatchObject({ count: 3, left: 0 });
    expect(file.name).toMatch(/^lantern-assess-batch-3-\d{4}-\d{4}\.json$/);
    expect(looksLikeTeamFile(file.text)).toBe(true);
    expect(phone.engine.calls.filter((r) => r.mode === 'only_in_cloud')).toEqual([]);

    const laptop = await device('laptop', 'team-lead');
    const opened = await laptop.c.actions.openTeamFile(file.text);
    if (!opened.ok || opened.kind !== 'batch') throw new Error('no batch');
    expect(opened.skipped).toBe(0);
    expect(opened.batch.requests.map((r) => r.reportId)).toEqual(ids); // oldest first
    const results: TeamResult[] = [];
    for (const req of opened.batch.requests) {
      const d = await laptop.c.actions.assessTeamRequest(req, req.photos);
      if (d.ok) results.push(JSON.parse(d.text) as TeamResult);
    }
    expect(laptop.engine.calls.map((r) => r.mode)).toEqual(['only_on_device', 'only_on_device', 'only_on_device']);
    expect(laptop.repo.reports.size).toBe(0); // nothing stored on the laptop
    const back = JSON.stringify(buildTeamBatchResult('riverside01', results));
    expect(back).not.toContain(JPEG.slice(0, 40)); // the results carry no photo

    expect(await phone.c.actions.openTeamFile(back)).toEqual({ ok: true, kind: 'batch_result', applied: 3, already: 0, other: 0, levels: ['major', 'major', 'major'] });
    expect(phone.c.derived.teamWaiting.value).toBe(0);
    expect(phone.repo.reports.get(ids[0]!)!.noteRedacted).toBe('Water 2 ft. [person] (78) uses oxygen.');
    expect(phone.repo.reports.get(ids[0]!)!.ai).toMatchObject({ status: 'done', source: 'on_device', via: 'team_laptop' });
    expect(await phone.c.actions.openTeamFile(back)).toMatchObject({ ok: true, kind: 'batch_result', applied: 0, already: 3 });
  });

  it('holds at most TEAM_BATCH_MAX reports; the rest wait for the next file', async () => {
    const phone = await device('phone', 'volunteer-1');
    for (let i = 0; i < TEAM_BATCH_MAX + 2; i++) await phone.c.actions.assess({ photos: [], note: `House ${i}: roof damage.`, area: 'Oak Avenue' });
    expect(await phone.c.actions.teamBatchFile()).toMatchObject({ count: TEAM_BATCH_MAX, left: 2 });
  });

  it('a phone with nothing waiting makes no file', async () => {
    const phone = await device('phone', 'volunteer-1');
    expect(await phone.c.actions.teamBatchFile()).toBeNull();
  });

  it('leaves out an invalid item, a duplicate and one from another incident, and refuses a batch with none valid', () => {
    const ok = buildTeamRequest(incident, { id: 'rep1abc', createdAt: T0 }, { note: 'Roof gone.', area: 'Elm Street', photos: [{ base64: JPEG, width: 10, height: 10 }] }, new Date(T0));
    const other = { ...ok, reportId: 'rep2abc', incident: { id: 'otherinc1', name: 'Other' } };
    const bad = { ...ok, reportId: 'rep3abc', photos: [{ base64: PNG, width: 1, height: 1 }] };
    const batch = { ...buildTeamBatch(incident, [ok], new Date(T0)), requests: [ok, ok, other, bad, 'nope'] };
    expect(parseTeamFile(JSON.stringify(batch))).toMatchObject({ ok: true, kind: 'batch', skipped: 4, file: { incident, requests: [{ reportId: 'rep1abc' }] } });
    expect(parseTeamFile(JSON.stringify({ ...batch, requests: [bad] }))).toEqual({ ok: false, error: 'bad_file' });
    expect(parseTeamFile(JSON.stringify({ ...batch, requests: Array(TEAM_BATCH_MAX + 1).fill(ok) }))).toEqual({ ok: false, error: 'bad_file' });
    expect(parseTeamFile(JSON.stringify({ ...batch, version: 2 }))).toEqual({ ok: false, error: 'newer_version' });
  });

  it('a results file keeps only valid results for its own incident', () => {
    const r = buildTeamResult({ incident, reportId: 'rep1abc' }, tri(), 1200, new Date(T0));
    const wrong = { ...r, reportId: 'rep2abc', incidentId: 'otherinc1' };
    const parsed = parseTeamFile(JSON.stringify({ ...buildTeamBatchResult(incident.id, [r], new Date(T0)), results: [r, wrong, { junk: 1 }] }));
    expect(parsed).toMatchObject({ ok: true, kind: 'batch_result', skipped: 2, file: { incidentId: incident.id, results: [{ reportId: 'rep1abc', names: ['Maria'] }] } });
  });
});
