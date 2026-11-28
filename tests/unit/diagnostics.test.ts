import { describe, expect, it } from 'vitest';
import { createController } from '../../src/app/controller';
import { browserFrom, buildDiagnostics, CAPABILITY_PROBES, probeCapabilities } from '../../src/ai/diagnostics';
import type { InferenceEngine } from '../../src/ai/engine';
import { DEFAULT_POLICY } from '../../src/ai/policy';
import type { Receipt } from '../../src/ai/types';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repoCore';

const TRIAGE = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['gas_leak'],
  needs: ['power_dependent_medical'],
  waterLineInches: 24,
  occupants: 2,
  summary: 'Maria (78) on oxygen; water two feet deep at 412 Elm Street.',
  confidence: 'high',
  personalNames: ['Maria'],
});

describe('diagnostics report', () => {
  it('probes text, Spanish and image input separately (Chrome gates image input by device class)', async () => {
    const seen: unknown[] = [];
    const g = {
      LanguageModel: {
        async availability(o: { expectedInputs: { type: string; languages?: string[] }[] }) {
          seen.push(o);
          if (o.expectedInputs.some((i) => i.type === 'image')) return 'unavailable';
          if (o.expectedInputs.some((i) => i.languages?.includes('es'))) return 'downloadable';
          return 'available';
        },
      },
    };
    expect(await probeCapabilities(g)).toEqual({ 'text (en)': 'available', 'text (en+es)': 'downloadable', 'text+image (en)': 'unavailable' });
    expect(seen).toHaveLength(CAPABILITY_PROBES.length);
    expect(await probeCapabilities({})).toEqual({ 'text (en)': 'unsupported', 'text (en+es)': 'unsupported', 'text+image (en)': 'unsupported' });
    const throwing = { LanguageModel: { availability: async () => Promise.reject(Object.assign(new Error('x'), { name: 'NotAllowedError' })) } };
    expect((await probeCapabilities(throwing))['text (en)']).toBe('error: NotAllowedError');
  });

  it('lists requests as they finished, each aged from its finish: one that waited for Gemini Nano reads in order', () => {
    // §5 step 6 on the stand-in: the saved report runs 4 s on the device; the new Assess starts 1 s later, waits for it
    // (one call at a time) and finishes 7 s after it started. Aged from the start, the list read 8 s, then 9 s.
    const plan = { decision: 'run', mode: 'only_on_device' } as unknown as Receipt['plan'];
    const run = (id: string, at: number, ms: number): Receipt => ({
      id, task: 'triage', at, plan, totalMs: ms, photos: 1, source: 'on_device',
      attempts: [{ mode: 'only_on_device', source: 'on_device', ms, ok: true, images: 1 } as Receipt['attempts'][number]],
    });
    const text = buildDiagnostics({
      version: '1.0.0', build: 'production', browser: 'Chrome 148', platform: 'macOS', online: true, promptApi: true,
      device: 'available', capabilities: {}, download: { progress: null, stalled: false, error: null }, appCheck: 'off',
      cloudProblem: null, cloudCalls: { used: 0, cap: 20 }, policy: DEFAULT_POLICY, policySources: {},
      // And one that failed: a cold model timing out at 90 s is aged from the timeout, not from 92 s back.
      receipts: [run('new', 1_000, 7_000), run('saved', 0, 4_000), { ...run('cold', -92_000, 90_000), source: undefined, attempts: [{ mode: 'only_on_device', source: 'on_device', ms: 90_000, ok: false, cause: 'device_timeout', images: 1 } as Receipt['attempts'][number]] }],
      now: 9_000,
    });
    const ages = text.split('\n').filter((l) => /^ {2}\d+ s ago +triage/.test(l)).map((l) => Number(/\d+/.exec(l)![0]));
    expect(ages).toEqual([1, 5, 11]);
    expect(text).toMatch(/11 s ago +triage +run · only_on_device→on_device 90000 ms, 1 photo FAIL device_timeout/);
    expect(text).toContain('(newest first, by when each finished):');
  });

  it('names the browser', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';
    expect(browserFrom(mac)).toBe('Chrome 148.0.0.0');
    expect(browserFrom(mac, '148.0.7778.97')).toBe('Chrome 148.0.7778.97');
    expect(browserFrom('Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1')).toBe('Safari 19.1');
    expect(browserFrom('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe('Firefox 140.0');
  });

  it('after real work it lists routes and failures, but never notes, names, places or report text', async () => {
    let n = 0;
    const engine: InferenceEngine = {
      async deviceAvailability() {
        return 'available';
      },
      async initializeDevice() {},
      async generate(req) {
        if (n++ === 0) throw Object.assign(new Error('Other generic failures occurred.'), { name: 'UnknownError' });
        return { text: TRIAGE, source: req.mode === 'only_in_cloud' ? 'in_cloud' : 'on_device', cloudBytes: 0 };
      },
    };
    const repo = new MemoryRepo();
    const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `id${n}abcdefgh` });
    c.actions.setOnline(true);
    await c.actions.refreshDevice();
    c.actions.setUser('u1');
    c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'u1' });
    repo.watchReports('incident01', (r) => c.actions.setReports(r));
    const note = 'Maria (78) on oxygen, call 732-555-0142. Water two feet deep.';
    await c.actions.assess({ photos: [], note, area: '412 Elm Street' }); // Gemini Nano busy: the cloud
    await c.actions.assess({ photos: [], note, area: '412 Elm Street' }); // then on the device

    const { policy, sources } = c.state.policy.value;
    const text = buildDiagnostics({
      version: '1.0.0',
      build: 'production',
      browser: 'Chrome 148.0.7778.97',
      platform: 'macOS',
      online: true,
      promptApi: true,
      device: c.state.device.value,
      capabilities: { 'text (en)': 'available', 'text+image (en)': 'available' },
      download: { progress: null, stalled: false, error: null },
      appCheck: 'Debug token (local)',
      cloudProblem: c.state.cloudProblem.value,
      cloudCalls: { used: c.state.cloudCallsUsed.value, cap: policy.cloudCallsPerSession },
      policy,
      policySources: sources,
      receipts: c.state.receipts.value,
      now: Date.now(),
    });
    expect(text).toContain('Browser: Chrome 148.0.7778.97');
    expect(text).toMatch(/text\+image \(en\)\s+available/);
    expect(text).toContain('FAIL device_busy (UnknownError: Other generic failures occurred.)');
    expect(text).toMatch(/triage\s+run · prefer_on_device→on_device \d+ ms ok/);
    expect(text).toContain('device timeout 90 s');
    for (const secret of ['Maria', '732', 'oxygen', 'Elm', '412', 'Riverside', 'two feet']) expect(text).not.toContain(secret);
  });

  it('a day on Gemini Nano: the live note reading, a retry with fewer photos and its cause, and the situation report, with nothing from the reports', async () => {
    const tooLarge = Object.assign(new Error('The input is too large.'), { name: 'QuotaExceededError' });
    const engine: InferenceEngine = {
      async deviceAvailability() {
        return 'available';
      },
      async initializeDevice() {},
      async generate(req) {
        if (req.task === 'triage' && req.images.length > 1) throw tooLarge;
        const text =
          req.task === 'extract'
            ? JSON.stringify({ occupants: 2, needs: ['power_dependent_medical'], hazards: ['gas_leak'], personalNames: ['Maria'] })
            : req.task === 'sitrep'
              ? '## Situation\nOne structure with major damage; one resident depends on power.\n'
              : TRIAGE;
        req.onText?.(text);
        return { text, source: 'on_device', cloudBytes: 0 };
      },
    };
    const repo = new MemoryRepo();
    let n = 0;
    const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `id${++n}abcdefgh` });
    c.actions.setOnline(false);
    await c.actions.refreshDevice();
    c.actions.setUser('u1');
    c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'u1' });
    repo.watchReports('incident01', (r) => c.actions.setReports(r));
    const note = 'Maria (78) on oxygen, call 732-555-0142. Water two feet deep.';
    const photo = { blob: new Blob(['x'], { type: 'image/jpeg' }), mimeType: 'image/jpeg' as const, base64: 'AAAA', width: 10, height: 10 };
    await c.actions.extract(note);
    await c.actions.assess({ photos: [photo, photo], note, area: '412 Elm Street' });
    await c.actions.generateSitrep();

    const { policy, sources } = c.state.policy.value;
    const text = buildDiagnostics({
      version: '1.0.0',
      build: 'production',
      browser: 'Chrome 148.0.7778.97',
      platform: 'macOS',
      online: false,
      promptApi: true,
      device: c.state.device.value,
      capabilities: { 'text (en)': 'available', 'text+image (en)': 'available' },
      download: { progress: null, stalled: false, error: null },
      appCheck: 'Debug token (local)',
      cloudProblem: c.state.cloudProblem.value,
      cloudCalls: { used: c.state.cloudCallsUsed.value, cap: policy.cloudCallsPerSession },
      policy,
      policySources: sources,
      receipts: c.state.receipts.value,
      now: Date.now(),
    });
    const lines = text.split('\n');
    const request = (task: string) => lines.find((l) => new RegExp(`^  \\S.* ${task}\\s+run`).test(l));
    expect(text).toContain('Last 3 AI requests since this page opened (newest first, by when each finished):');
    expect(request('sitrep')).toMatch(/sitrep\s+run · \w+→on_device \d+ ms ok$/);
    // Two photos were too much for Gemini Nano: the same run tried again with one, on the device.
    expect(request('triage')).toMatch(
      /triage\s+run · (\w+)→- \d+ ms, 2 photos FAIL device_too_large \(QuotaExceededError: The input is too large\.\) ; \1→on_device \d+ ms, 1 photo ok$/,
    );
    expect(request('extract')).toMatch(/extract\s+run · only_on_device→on_device \d+ ms ok$/);
    expect(text).toContain('Cloud calls this session: 0 / ');
    for (const secret of ['Maria', '732', 'oxygen', 'Elm', '412', 'Riverside', 'two feet', 'Situation', 'resident']) expect(text).not.toContain(secret);
  });
});
