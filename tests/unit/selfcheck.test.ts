import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildDiagnostics } from '../../src/ai/diagnostics';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import { DEFAULT_POLICY } from '../../src/ai/policy';
import { excerpt, selfCheckCases, selfCheckLines, summarize, triageQuality, type SampleEntry, type SelfCheckRow } from '../../src/ai/selfcheck';
import { TRIAGE, triageText } from '../../src/ai/tasks';
import type { DeviceAvailability } from '../../src/ai/types';
import { createController } from '../../src/app/controller';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repoCore';
import { scriptedRespond } from '../../src/demo/scripted';
import { setUiLang } from '../../src/i18n';

/**
 * Diagnostics' on-device check: the bundled samples through the real triage prompt on this
 * device's Gemini Nano only. It must tell clean JSON from repaired and invalid output, compare the
 * level with the guide's reference without calling a difference wrong, count names without
 * printing them, and keep nothing.
 */

const SAMPLES = (JSON.parse(readFileSync('public/samples/manifest.json', 'utf8')) as { samples: SampleEntry[] }).samples;
const CASES = selfCheckCases(SAMPLES);
const scripted = (note: string) => scriptedRespond(TRIAGE.system, triageText(note, '', 1));

describe('the cases and the reference', () => {
  it('runs every bundled sample in English, then the flood note in Spanish; each has the guide’s level and its names', () => {
    expect(CASES.map((c) => [c.file, c.lang, c.reference, c.names])).toEqual([
      ['illustration-flood.jpg', 'en', 'major', ['Maria']],
      ['illustration-tree-on-roof.jpg', 'en', 'major', []],
      ['illustration-roof-shingles.jpg', 'en', 'minor', []],
      ['illustration-flood.jpg', 'es', 'major', ['Doña Rosa']],
    ]);
    expect(CASES[3].note).toContain('Doña Rosa');
    // The names really are in the notes the check sends.
    for (const c of CASES) for (const n of c.names) expect(c.note).toContain(n);
  });

  it('the demo’s scripted model gives every reference level, so a simulated run is all "as the reference"', () => {
    for (const c of CASES) expect(JSON.parse(scripted(c.note)).damageLevel).toBe(c.reference);
  });
});

describe('JSON quality', () => {
  it('clean: a bare object with the schema’s values', () => {
    expect(triageQuality(scripted(CASES[0].note))).toEqual({ quality: 'clean', issues: [] });
  });

  it('repaired: fenced or wrapped in prose, a synonym for the level, a hazard outside the list, no summary', () => {
    const ok = JSON.parse(scripted(CASES[1].note));
    expect(triageQuality('```json\n' + JSON.stringify(ok) + '\n```')).toEqual({ quality: 'repaired', issues: ['JSON wrapped in prose or a code fence'] });
    expect(triageQuality(`Here is the assessment: ${JSON.stringify(ok)} Hope this helps.`).quality).toBe('repaired');
    const r = triageQuality(JSON.stringify({ ...ok, damageLevel: 'severe', hazards: ['debris', 'flooding'], summary: '' }));
    expect(r.quality).toBe('repaired');
    expect(r.issues).toEqual(['damageLevel "severe"', 'no summary', 'hazards "flooding"']);
  });

  it('invalid: no JSON object, or nothing at all', () => {
    expect(triageQuality('The house has major damage.')).toEqual({ quality: 'invalid', issues: ['no usable JSON object'] });
    expect(triageQuality('  ')).toEqual({ quality: 'invalid', issues: ['empty output'] });
  });

  it('an excerpt of invalid output takes the sample’s names out and stays short', () => {
    expect(excerpt('Maria   needs\noxygen; Maria is 78', ['Maria'])).toBe('[name] needs oxygen; [name] is 78');
    expect(excerpt('x'.repeat(400), [])).toHaveLength(161);
  });
});

describe('the report lines', () => {
  const t = (note: string, over: Record<string, unknown> = {}) => ({ ...JSON.parse(scripted(note)), ...over });
  const rows: SelfCheckRow[] = [
    { case: CASES[0], photos: 1, run: { ok: true, ms: 4210, raw: scripted(CASES[0].note), triage: t(CASES[0].note) } },
    {
      case: CASES[1],
      photos: 1,
      run: { ok: true, ms: 6100, raw: '```json\n' + JSON.stringify(t(CASES[1].note, { damageLevel: 'minor' })) + '\n```', triage: t(CASES[1].note, { damageLevel: 'minor' }) },
    },
    { case: CASES[2], photos: 1, run: { ok: false, ms: 3000, raw: 'Maria? The roof is missing shingles.', cause: 'bad_output', detail: 'No JSON object in model output' } },
    { case: CASES[3], photos: 1 },
  ];

  it('per sample: time, JSON quality, the level beside the reference, names found; then what the queue runs on', () => {
    const lines = selfCheckLines(rows, { simulated: false, stopped: true, at: 0, now: 0 });
    expect(lines[0]).toBe('On-device check (just now): 4 bundled fictional samples, on this device only, nothing kept');
    expect(lines[1]).toMatch(/^ {2}Flooded home \(drawing\) +en 1 photo · 4\.2 s · JSON clean · major \(as the reference\) · confidence high · names 1\/1$/);
    expect(lines[2]).toBe('    hazards gas_leak,standing_water · needs power_dependent_medical · water 24 in · occupants 1 · name left in the summary: no');
    expect(lines[3]).toMatch(/Tree on roof \(drawing\) +en 1 photo · 6\.1 s · JSON repaired \(JSON wrapped in prose or a code fence\) · minor \(differs from the reference, major\)/);
    expect(lines[4]).toBe('    hazards downed_power_lines · needs mobility_assistance · water 0 in · occupants 3 · name left in the summary: no');
    expect(lines[5]).toMatch(/Missing shingles \(drawing\) +en 1 photo · 3\.0 s · FAIL bad_output \(No JSON object in model output\) · JSON invalid \(no usable JSON object\)$/);
    expect(lines[6]).toBe('    output: "[name]? The roof is missing shingles."');
    expect(lines[7]).toMatch(/Flooded home \(drawing\) +es 1 photo · not run \(stopped\)$/);
    expect(lines[8]).toBe('  Summary: 2/4 answered (stopped) · 1 clean JSON · 1/2 as the reference · median 5.2 s');
    expect(lines[9]).toMatch(/quoted only where a sample got invalid JSON/);
    // No names and no note text: counts, levels and the schema's values only.
    const text = lines.join('\n');
    for (const n of ['Maria', 'Doña Rosa', 'oxygen', 'concentrator']) expect(text).not.toContain(n);
  });

  it('flags a name left in the summary (one the model wrote but did not list), without printing it', () => {
    const leak = t(CASES[3].note, { summary: 'Doña Rosa uses oxygen; water 2 ft inside.' });
    const lines = selfCheckLines([{ case: CASES[3], photos: 1, run: { ok: true, ms: 900, raw: JSON.stringify(leak), triage: leak } }], { simulated: false, stopped: false, at: 0, now: 0 });
    expect(lines[2]).toMatch(/name left in the summary: YES$/);
    expect(lines.join('\n')).not.toContain('Doña Rosa');
  });

  it('says when the demo simulated it, and how long ago it ran when the report is built', () => {
    const lines = selfCheckLines([rows[0]], { simulated: true, stopped: false, at: 0, now: 3 * 60_000 });
    expect(lines[0]).toMatch(/^On-device check \(3 min ago\): 1 bundled fictional samples.*SIMULATED by the demo: scripted output, not Gemini Nano$/);
    expect(summarize([rows[0]])).toEqual({ ran: 1, answered: 1, clean: 1, matches: 1, compared: 1, medianMs: 4210 });
  });

  it('Diagnostics appends the lines, and its last line says when a fictional sample’s output is quoted', () => {
    const base = {
      version: '1.0.0',
      build: 'production' as const,
      browser: 'Chrome 148',
      platform: 'macOS',
      online: true,
      promptApi: true,
      device: 'available',
      capabilities: {},
      download: { progress: null, stalled: false, error: null },
      appCheck: 'off',
      cloudProblem: null,
      cloudCalls: { used: 0, cap: 20 },
      policy: DEFAULT_POLICY,
      policySources: {},
      receipts: [],
      now: 0,
    };
    const plain = buildDiagnostics({ ...base, selfCheck: selfCheckLines([rows[0]], { simulated: false, stopped: false, at: 0, now: 0 }) });
    expect(plain).toContain('On-device check (just now)');
    expect(plain.split('\n').at(-1)).toBe('No notes, names, photos, places or report text are included.');
    const quoted = buildDiagnostics({ ...base, selfCheck: selfCheckLines(rows, { simulated: false, stopped: false, at: 0, now: 0 }) });
    expect(quoted.split('\n').at(-1)).toBe("No notes, names, photos or places from reports are included; the only model output quoted is a fictional sample's.");
  });
});

// ---------- the controller's run ----------

class Engine implements InferenceEngine {
  calls: EngineRequest[] = [];
  reply: (req: EngineRequest) => string = (req) => scriptedRespond(req.system, req.text);
  throws: Error | null = null;
  constructor(public device: DeviceAvailability) {}
  async generate(req: EngineRequest): Promise<EngineResult> {
    this.calls.push(req);
    if (req.signal?.aborted) throw Object.assign(new Error('Stopped by the user.'), { name: 'AbortError' });
    if (this.throws) throw this.throws;
    return { text: this.reply(req), source: req.mode === 'only_in_cloud' ? 'in_cloud' : 'on_device', cloudBytes: 0 };
  }
  async deviceAvailability() {
    return this.device;
  }
  async initializeDevice() {}
}

async function laptop(device: DeviceAvailability = 'available') {
  const repo = new MemoryRepo();
  const engine = new Engine(device);
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => 'x1abcdefgh', now: () => 0 });
  c.actions.setOnline(true);
  c.actions.setUser('tester');
  c.actions.setIncident({ id: 'riverside01', name: 'Riverside flood', createdAt: 0, createdBy: 'tester' });
  await c.actions.refreshDevice();
  return { c, engine, repo };
}

const PHOTO = { base64: '/9j/4AAQ', hint: 'Floodwater about 2 ft up the outside walls.' };

describe('checkOnDevice', () => {
  beforeEach(() => setUiLang('en'));

  it('runs the triage prompt on this device only, even with photo consent and a cloud override; records nothing', async () => {
    const { c, engine, repo } = await laptop();
    c.actions.setSessionConsent('granted');
    const run = await c.actions.checkOnDevice({ note: CASES[3].note, lang: 'es', photos: [PHOTO] });
    expect(run).toMatchObject({ ok: true, triage: { damageLevel: 'major', personalNames: ['Doña Rosa'] } });
    expect(triageQuality(run.raw!).quality).toBe('clean');
    expect(engine.calls.map((r) => [r.mode, r.task, r.images.length, r.inputLanguage])).toEqual([['only_on_device', 'triage', 1, 'es']]);
    expect(engine.calls[0].system).toBe(TRIAGE.system);
    expect(engine.calls[0].text).toContain('Doña Rosa'); // on-device sees the note as written, as a real report would be
    // Nothing kept: no receipt, no ledger entry, no report, no cloud call.
    expect(c.state.receipts.value).toEqual([]);
    expect(c.state.ledger.value).toMatchObject({ onDeviceRuns: 0, cloudRuns: 0, failedRuns: 0, deviceMs: [] });
    expect(c.state.cloudCallsUsed.value).toBe(0);
    expect(c.state.reports.value).toEqual([]);
    expect(repo.reports.size).toBe(0);
  });

  it('invalid output: not ok, with the raw text for the report; a thrown error: its cause; never a second, cloud attempt', async () => {
    const { c, engine } = await laptop();
    engine.reply = () => 'Major damage, I think.';
    const bad = await c.actions.checkOnDevice({ note: CASES[0].note, lang: 'en', photos: [PHOTO] });
    expect(bad).toMatchObject({ ok: false, raw: 'Major damage, I think.', cause: 'bad_output' });
    expect(bad.triage).toBeUndefined();
    engine.throws = new Error('The model crashed (simulated).');
    const threw = await c.actions.checkOnDevice({ note: CASES[1].note, lang: 'en', photos: [] });
    expect(threw).toMatchObject({ ok: false, raw: null });
    expect(threw.cause).toBeTruthy();
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_on_device', 'only_on_device']);
    expect(c.state.receipts.value).toEqual([]);
  });

  it('a stopped run is not ok; a device that is not ready runs nothing', async () => {
    const { c, engine } = await laptop();
    const ac = new AbortController();
    ac.abort();
    expect(await c.actions.checkOnDevice({ note: CASES[2].note, lang: 'en', photos: [PHOTO] }, ac.signal)).toMatchObject({ ok: false });
    const off = await laptop('downloadable');
    expect(await off.c.actions.checkOnDevice({ note: CASES[2].note, lang: 'en', photos: [PHOTO] })).toEqual({ ok: false, ms: 0, raw: null, cause: 'device downloadable' });
    expect(off.engine.calls).toEqual([]);
    expect(engine.calls.length).toBeLessThanOrEqual(1);
  });
});
