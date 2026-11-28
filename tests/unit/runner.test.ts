import { describe, expect, it, vi } from 'vitest';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import { estimateCloudBytes } from '../../src/ai/engine';
import { DEFAULT_POLICY } from '../../src/ai/policy';
import { classifyError, runTask } from '../../src/ai/runner';
import { SITREP, TRIAGE, limitImages, triageText } from '../../src/ai/tasks';
import type { RouteContext, RoutingPolicy } from '../../src/ai/types';
import { applyReceipt, EMPTY_LEDGER, formatBytes, formatMs, shownMs } from '../../src/ai/ledger';

const GOOD_TRIAGE = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['standing_water'],
  needs: ['medical'],
  waterLineInches: 24,
  occupants: 2,
  summary: 'Flooded living room, water about two feet deep.',
  confidence: 'high',
  personalNames: [],
});

type Step = (req: EngineRequest) => EngineResult | Error;

/** A scripted engine: each call consumes the next step. */
function scripted(steps: Step[]): InferenceEngine & { calls: EngineRequest[] } {
  const calls: EngineRequest[] = [];
  return {
    calls,
    async generate(req) {
      calls.push(req);
      const step = steps.shift();
      if (!step) throw new Error('unexpected call');
      const out = step(req);
      if (out instanceof Error) throw out;
      return out;
    },
    async deviceAvailability() {
      return 'available';
    },
    async initializeDevice() {},
  };
}

const ok = (source: 'on_device' | 'in_cloud', text = GOOD_TRIAGE): Step => (req) => ({
  text,
  source,
  cloudBytes: source === 'in_cloud' ? 1000 + req.images.length * 5000 : 0,
});
const fail = (err: Error): Step => () => err;

function ctx(over: Omit<Partial<RouteContext>, 'policy'> & { policy?: Partial<RoutingPolicy> } = {}): RouteContext {
  return { online: true, device: 'available', photoConsent: 'unknown', override: 'auto', cloudCallsUsed: 0, ...over, policy: { ...DEFAULT_POLICY, ...(over.policy ?? {}) } };
}

const images = [
  { mimeType: 'image/jpeg' as const, base64: 'AAAA' },
  { mimeType: 'image/jpeg' as const, base64: 'BBBB' },
];

function triageRun(engine: InferenceEngine, c: RouteContext, imgs = images) {
  return runTask(engine, {
    spec: TRIAGE,
    meta: { kind: 'triage', photos: imgs.length },
    ctx: c,
    cloudModel: c.policy.cloudModel,
    build: (budget) => ({ text: triageText('water in living room, grandma needs meds', 'Elm St', imgs.length), images: limitImages(imgs, budget) }),
  });
}

function aiError(code: string, message: string, status?: number) {
  const e = new Error(`AI: ${message} (AI/${code})`) as Error & { code: string; customErrorData?: { status?: number } };
  e.code = code;
  if (status) e.customErrorData = { status };
  return e;
}
function domError(name: string, message = name) {
  const e = new Error(message);
  e.name = name;
  return e;
}

describe('runTask', () => {
  it('runs on-device and records a zero-byte receipt', async () => {
    const engine = scripted([ok('on_device')]);
    const res = await triageRun(engine, ctx());
    expect(res.status).toBe('done');
    expect(res.source).toBe('on_device');
    expect(res.value?.damageLevel).toBe('major');
    expect(engine.calls[0].mode).toBe('only_on_device');
    expect(engine.calls[0].system).toContain('FEMA');
    expect(engine.calls[0].schema).toBeDefined();
    expect(res.receipt.attempts).toHaveLength(1);
    expect(res.receipt.attempts[0]).toMatchObject({ ok: true, source: 'on_device', cloudBytes: 0, photosSentToCloud: 0, images: 2 });
  });

  it('retries with one photo when the on-device input is too large', async () => {
    const engine = scripted([fail(domError('QuotaExceededError', 'The input is too large.')), ok('on_device')]);
    const res = await triageRun(engine, ctx());
    expect(res.status).toBe('done');
    expect(engine.calls.map((c) => c.images.length)).toEqual([2, 1]);
    expect(res.receipt.attempts[1].reason).toMatch(/Input too large/);
    // What the Route receipt shows: two lines, the first with this error.
    expect(res.receipt.attempts).toHaveLength(2);
    expect(res.receipt.attempts[0]).toMatchObject({ ok: false, error: 'Too much input for Gemini Nano.', cause: 'device_too_large', images: 2 });
    expect(res.receipt.attempts[1]).toMatchObject({ ok: true, source: 'on_device', images: 1 });
  });

  it('falls back to the cloud when the device run throws — only with consent', async () => {
    const engine = scripted([fail(domError('UnknownError', 'Model crashed')), ok('in_cloud')]);
    const res = await triageRun(engine, ctx({ photoConsent: 'granted' }));
    expect(res.status).toBe('done');
    expect(res.source).toBe('in_cloud');
    expect(engine.calls.map((c) => c.mode)).toEqual(['prefer_on_device', 'only_in_cloud']);
    expect(res.receipt.attempts[1]).toMatchObject({ ok: true, photosSentToCloud: 2 });
  });

  it('does NOT send photos to the cloud after a device failure without consent', async () => {
    const engine = scripted([fail(domError('UnknownError', 'Model crashed'))]);
    const res = await triageRun(engine, ctx());
    // A temporary device error: the report is saved and waits for an automatic retry.
    expect(res.status).toBe('defer');
    expect(res).toMatchObject({ cause: 'device_busy', transient: true, error: 'Gemini Nano hit a temporary error.' });
    expect(engine.calls).toHaveLength(1);
    expect(res.receipt.attempts.every((a) => a.photosSentToCloud === 0)).toBe(true);
  });

  it('asks again just before a fallback would send photos: a no since the plan keeps them here; a device fallback is not asked', async () => {
    // Planned with a yes; by the time Gemini Nano fails, the rules say no (the team's policy turned never).
    let asked = 0;
    const engine = scripted([fail(domError('UnknownError', 'Model crashed'))]);
    const c = ctx({ photoConsent: 'granted' });
    const res = await runTask(engine, {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 2 },
      ctx: c,
      cloudModel: c.policy.cloudModel,
      build: (budget) => ({ text: triageText('water in living room', 'Elm St', 2), images: limitImages(images, budget) }),
      photosMayStillLeave: () => (asked++, false),
    });
    expect(asked).toBe(1);
    expect(engine.calls.map((r) => r.mode)).toEqual(['prefer_on_device']);
    expect(res).toMatchObject({ status: 'defer', cause: 'device_busy' });
    expect(res.receipt.attempts.every((a) => a.photosSentToCloud === 0)).toBe(true);
    // Still a yes: the fallback goes as planned.
    const yes = scripted([fail(domError('UnknownError', 'Model crashed')), ok('in_cloud')]);
    const sent = await runTask(yes, {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 2 },
      ctx: c,
      cloudModel: c.policy.cloudModel,
      build: (budget) => ({ text: triageText('water in living room', 'Elm St', 2), images: limitImages(images, budget) }),
      photosMayStillLeave: () => true,
    });
    expect(sent).toMatchObject({ status: 'done', source: 'in_cloud' });
    // Cloud first with Gemini Nano behind it: no photo goes anywhere new, so nothing is asked.
    asked = 0;
    const cloudFirst = scripted([fail(aiError('fetch-error', 'Error fetching from https://x: [503 ] Unavailable', 503)), ok('on_device')]);
    const c2 = ctx({ photoConsent: 'granted', policy: { triageMode: 'prefer_in_cloud' } });
    const res2 = await runTask(cloudFirst, {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 2 },
      ctx: c2,
      cloudModel: c2.policy.cloudModel,
      build: (budget) => ({ text: triageText('water in living room', 'Elm St', 2), images: limitImages(images, budget) }),
      photosMayStillLeave: () => (asked++, false),
    });
    expect(res2).toMatchObject({ status: 'done', source: 'on_device' });
    expect(asked).toBe(0);
  });

  it('treats unusable on-device output as a device failure and falls back (with consent)', async () => {
    const engine = scripted([ok('on_device', 'I think the house is damaged.'), ok('in_cloud')]);
    const res = await triageRun(engine, ctx({ photoConsent: 'granted' }));
    expect(res.status).toBe('done');
    expect(res.receipt.attempts[0]).toMatchObject({ ok: false, source: 'on_device' });
    expect(res.receipt.attempts[0].error).toBe("The model's answer was not a usable report.");
    expect(res.receipt.attempts[0].detail).toBeTruthy();
  });

  it('defers triage when the cloud leg fails for connectivity', async () => {
    const engine = scripted([fail(aiError('error', 'Error fetching from https://x: Failed to fetch'))]);
    const res = await triageRun(engine, ctx({ device: 'unsupported', photoConsent: 'granted' }));
    expect(res.status).toBe('defer');
    expect(res.failure).toBe('network');
  });

  it('returns needs_consent without calling the engine', async () => {
    const engine = scripted([]);
    const res = await triageRun(engine, ctx({ device: 'downloadable' }));
    expect(res.status).toBe('needs_consent');
    expect(engine.calls).toHaveLength(0);
  });

  it('situation report: cloud fails for a large incident -> trimmed on-device redraft', async () => {
    const engine = scripted([fail(aiError('fetch-error', 'Error fetching: [503 Service Unavailable]', 503)), ok('on_device', '## Situation\nDraft')]);
    const budgets: (number | undefined)[] = [];
    const res = await runTask(engine, {
      spec: SITREP,
      meta: { kind: 'sitrep', photos: 0, items: 80 },
      ctx: ctx(),
      cloudModel: 'gemini-3.5-flash-lite',
      build: (budget) => {
        budgets.push(budget?.maxItems);
        return { text: `lines:${budget?.maxItems}`, images: [] };
      },
    });
    expect(res.status).toBe('done');
    expect(res.source).toBe('on_device');
    expect(budgets).toEqual([200, 30]);
    expect(engine.calls.map((c) => c.mode)).toEqual(['only_in_cloud', 'only_on_device']);
  });

  it('the SITREP drill (run 49): the cloud stream is cut partway on purpose, Gemini Nano redrafts, and the receipt says it was a drill', async () => {
    const modes: string[] = [];
    const seen: { onDevice: boolean; previous?: { ok: boolean; staged?: true } }[] = [];
    const engine: InferenceEngine = {
      async generate(req) {
        modes.push(req.mode);
        if (req.mode === 'only_in_cloud') {
          req.onText?.('## Situation\nThe cloud starts');
          return new Promise<EngineResult>(() => {}); // still streaming when the drill cuts it
        }
        return { text: '## Situation\nDevice draft', source: 'on_device', cloudBytes: 0 };
      },
      deviceAvailability: async () => 'available',
      initializeDevice: async () => {},
    };
    const res = await runTask(engine, {
      spec: SITREP,
      meta: { kind: 'sitrep', photos: 0, items: 4 },
      ctx: ctx(),
      cloudModel: 'm',
      drill: { dropAfterMs: 15 },
      onAttempt: ({ onDevice, previous }) => seen.push({ onDevice, previous }),
      build: () => ({ text: 'Incident: test', images: [] }),
      onText: () => {},
    });
    expect(res.status).toBe('done');
    expect(res.source).toBe('on_device');
    expect(modes).toEqual(['only_in_cloud', 'only_on_device']);
    const [cut, redraft] = res.receipt.attempts;
    expect(cut).toMatchObject({ mode: 'only_in_cloud', ok: false, staged: true, error: 'Signal cut on purpose (drill).' });
    expect(cut.cloudBytes).toBeGreaterThan(0); // the request did reach the cloud
    expect(redraft).toMatchObject({ mode: 'only_on_device', ok: true, source: 'on_device', cloudBytes: 0 });
    expect(res.receipt.totalMs).toBe(shownMs(cut.ms) + shownMs(redraft.ms)); // run 81: the total is the legs as shown
    // The rows as shown add up to the summary: 836 ms and 2.1 s (2,140 on the clock) read 2.9 s, not 3.0.
    expect([shownMs(836), shownMs(2_140), shownMs(1_650), formatMs(836 + shownMs(2_140))]).toEqual([836, 2_100, 1_600, '2.9 s']);
    expect(seen.map((s) => s.onDevice)).toEqual([false, true]);
    expect(seen[1].previous).toMatchObject({ ok: false, staged: true });
    // Without the drill, the same stream isn't cut by Lantern.
    const plain = scripted([ok('in_cloud', '## Situation\nCloud draft')]);
    const done = await runTask(plain, { spec: SITREP, meta: { kind: 'sitrep', photos: 0, items: 4 }, ctx: ctx(), cloudModel: 'm', build: () => ({ text: 'x', images: [] }) });
    expect(done.receipt.attempts).toHaveLength(1);
    expect(done.receipt.attempts[0].staged).toBeUndefined();
  });

  describe('the route not taken (run 55: the result card shows the other way and its cost)', () => {
    // Like the real engines: a cloud answer counts estimateCloudBytes of the request it got.
    const sized = (source: 'on_device' | 'in_cloud'): Step => (req) => ({ text: GOOD_TRIAGE, source, cloudBytes: source === 'in_cloud' ? estimateCloudBytes(req) : 0 });
    // The cloud's input differs from the device's: its note is redacted (controller.ts runPhotoTask).
    const run = (engine: InferenceEngine, c: RouteContext, kind: 'triage' | 'secondOpinion' = 'triage', more: { inputLanguage?: 'es'; translateNote?: boolean } = {}) =>
      runTask(engine, {
        ...more,
        spec: TRIAGE,
        meta: { kind, photos: images.length },
        ctx: c,
        cloudModel: c.policy.cloudModel,
        build: (budget, mode) => ({
          text: triageText(mode === 'only_on_device' ? 'Ana Ruiz trapped upstairs, call 555-0142' : '[person] trapped upstairs, call [phone]', 'Elm St', images.length),
          images: limitImages(images, budget),
        }),
      });

    it('on the device with no signal: the cloud request it would have sent, sized as that cloud attempt counts it', async () => {
      const device = await run(scripted([sized('on_device')]), ctx({ online: false }));
      const cloud = await run(scripted([sized('in_cloud')]), ctx({ device: 'unsupported', photoConsent: 'granted' }));
      expect(device.receipt.notTaken).toEqual({ route: 'in_cloud', bytes: cloud.receipt.attempts[0].cloudBytes, photos: 2, offline: true, needsYes: true });
      expect(device.receipt.notTaken?.route === 'in_cloud' && device.receipt.notTaken.bytes).toBeGreaterThan(0);
      // Would send, not sent: the ledger still counts nothing for it.
      expect(applyReceipt(EMPTY_LEDGER, device.receipt)).toMatchObject({ bytesToCloud: 0, photosToCloud: 0 });
      // Run 112: a Spanish note's cloud request, taken with the photo after a yes, asks for its English too; the figure counts it.
      const deviceEs = await run(scripted([sized('on_device')]), ctx({ online: false }), 'triage', { inputLanguage: 'es' });
      const cloudEs = await run(scripted([sized('in_cloud')]), ctx({ device: 'unsupported', photoConsent: 'granted' }), 'triage', { inputLanguage: 'es', translateNote: true });
      expect(deviceEs.receipt.notTaken).toMatchObject({ route: 'in_cloud', bytes: cloudEs.receipt.attempts[0].cloudBytes });
      expect(cloudEs.receipt.attempts[0].cloudBytes).toBeGreaterThan(cloud.receipt.attempts[0].cloudBytes);
    });

    it('online with no yes yet says the cloud needs one; a no (or the team keeping photos) gives no cloud figure at all', async () => {
      const asked = await run(scripted([sized('on_device')]), ctx());
      expect(asked.receipt.notTaken).toMatchObject({ route: 'in_cloud', offline: false, needsYes: true });
      const no = await run(scripted([sized('on_device')]), ctx({ photoConsent: 'denied' }));
      expect(no.receipt.notTaken).toBeUndefined();
      const team = await run(scripted([sized('on_device')]), ctx({ photoConsent: 'granted', policy: { cloudPhotoPolicy: 'never' } }));
      expect(team.receipt.notTaken).toBeUndefined();
    });

    it('in the cloud: on this device would have sent 0 B, and why it could not run there', async () => {
      const res = await run(scripted([sized('in_cloud')]), ctx({ device: 'unsupported', photoConsent: 'granted' }));
      expect(res.receipt.notTaken).toEqual({ route: 'on_device', device: 'unsupported' });
    });

    it('none where both sides ran (a device failure, then the cloud), nor for a second opinion', async () => {
      const both = await run(scripted([fail(domError('UnknownError', 'Model crashed')), sized('in_cloud')]), ctx({ photoConsent: 'granted' }));
      expect(both.source).toBe('in_cloud');
      expect(both.receipt.notTaken).toBeUndefined();
      const second = await run(scripted([sized('in_cloud')]), ctx({ photoConsent: 'granted' }), 'secondOpinion');
      expect(second.receipt.notTaken).toBeUndefined();
    });
  });

  it('feeds the privacy ledger', async () => {
    const engine = scripted([ok('on_device'), fail(domError('UnknownError')), ok('in_cloud')]);
    const r1 = await triageRun(engine, ctx());
    const r2 = await triageRun(engine, ctx({ photoConsent: 'granted' }));
    let l = applyReceipt(EMPTY_LEDGER, r1.receipt);
    l = applyReceipt(l, r2.receipt);
    expect(l).toMatchObject({ onDeviceRuns: 1, cloudRuns: 1, photosOnDevice: 2, photosToCloud: 2, fallbacks: 1, failedRuns: 0 });
    // Run 81: the ledger adds each send as its receipt row shows it (11000 B reads 10.7 KB), so its total
    // is the rows' sum: 65.2 KB and 3.3 KB make 68.5 KB, never 68.4.
    expect(l.bytesToCloud).toBe(10957);
    expect(formatBytes(l.bytesToCloud)).toBe(formatBytes(r2.receipt.attempts[1].cloudBytes));
    const sent = (bytes: number) => ({ ...r2.receipt, attempts: [{ ...r2.receipt.attempts[1], cloudBytes: bytes }] });
    expect([formatBytes(66_720), formatBytes(3_340), formatBytes(66_720 + 3_340)]).toEqual(['65.2 KB', '3.3 KB', '68.4 KB']); // the exact sum
    expect(formatBytes(applyReceipt(applyReceipt(EMPTY_LEDGER, sent(66_720)), sent(3_340)).bytesToCloud)).toBe('68.5 KB');
    expect(applyReceipt(EMPTY_LEDGER, sent(900)).bytesToCloud).toBe(900); // under 1 KB, to the byte
  });
});

describe('classifyError', () => {
  it('maps SDK and DOM errors to failure kinds', () => {
    expect(classifyError(aiError('error', 'Error fetching from u: Failed to fetch'), 'only_in_cloud')).toBe('network');
    expect(classifyError(aiError('fetch-error', 'Error fetching from u: [404 Not Found] model', 404), 'only_in_cloud')).toBe('cloud');
    expect(classifyError(aiError('api-not-enabled', 'Local LanguageModel API not available in this environment.'), 'only_on_device')).toBe('device');
    expect(classifyError(aiError('api-not-enabled', 'The Firebase AI SDK requires the Firebase AI API'), 'only_in_cloud')).toBe('cloud');
    expect(classifyError(aiError('unsupported', 'Inference mode is ONLY_ON_DEVICE, but an on-device model is not available.'), 'only_on_device')).toBe('device');
    expect(classifyError(domError('QuotaExceededError'), 'only_on_device')).toBe('quota');
    expect(classifyError(domError('NotSupportedError'), 'prefer_on_device')).toBe('device');
    expect(classifyError(domError('AbortError'), 'only_in_cloud')).toBe('abort');
    expect(classifyError(new TypeError('Failed to fetch'), 'prefer_in_cloud')).toBe('network');
    expect(classifyError(new Error('???'), 'prefer_in_cloud', false)).toBe('network');
  });
});

describe('runTask on slow or stuck hardware', () => {
  /** An engine whose device leg never answers (a stuck GPU), and whose cloud leg works. */
  function stuckDevice(): InferenceEngine & { calls: EngineRequest[] } {
    const calls: EngineRequest[] = [];
    return {
      calls,
      generate(req) {
        calls.push(req);
        if (req.mode === 'only_in_cloud') return Promise.resolve({ text: GOOD_TRIAGE, source: 'in_cloud', cloudBytes: 900 });
        return new Promise(() => {}); // never settles: the SDK passes no signal or timeout to Chrome
      },
      async deviceAvailability() {
        return 'available';
      },
      async initializeDevice() {},
    };
  }

  it('gives up on a stuck on-device run after device_timeout_s and falls back — only with consent', async () => {
    vi.useFakeTimers();
    try {
      const engine = stuckDevice();
      const pending = triageRun(engine, ctx({ photoConsent: 'granted', policy: { deviceTimeoutS: 20 } }));
      await vi.advanceTimersByTimeAsync(20_000);
      const res = await pending;
      expect(res.status).toBe('done');
      expect(res.source).toBe('in_cloud');
      expect(res.receipt.attempts[0]).toMatchObject({ ok: false, cause: 'device_timeout', error: 'Gemini Nano took too long.' });
      // Run 81: the receipt's total is its legs added up, so the summary and the badge agree with the rows.
      expect(res.receipt.totalMs).toBe(res.receipt.attempts.reduce((n, a) => n + shownMs(a.ms), 0));
      expect(formatMs(res.receipt.totalMs)).toBe('20.0 s');

      const noConsent = triageRun(stuckDevice(), ctx({ policy: { deviceTimeoutS: 20 } }));
      await vi.advanceTimersByTimeAsync(20_000);
      // Saved for a retry; the photos never left.
      expect(await noConsent).toMatchObject({ status: 'defer', cause: 'device_timeout', transient: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a streaming on-device run resets the watchdog on every chunk, and stale chunks are ignored after it fires', async () => {
    vi.useFakeTimers();
    try {
      let push: (s: string) => void = () => {};
      const engine: InferenceEngine = {
        generate(req) {
          if (req.mode === 'only_in_cloud') return Promise.resolve({ text: '## From the cloud', source: 'in_cloud', cloudBytes: 10 });
          push = (s) => req.onText?.(s);
          return new Promise(() => {});
        },
        async deviceAvailability() {
          return 'available';
        },
        async initializeDevice() {},
      };
      const seen: string[] = [];
      const pending = runTask(engine, {
        spec: SITREP,
        meta: { kind: 'sitrep', photos: 0, items: 80 },
        ctx: ctx({ policy: { deviceTimeoutS: 10, sitrepMode: 'prefer_on_device' } }),
        cloudModel: 'm',
        build: () => ({ text: 'lines', images: [] }),
        onText: (t) => seen.push(t),
      });
      // 3 chunks 8 s apart: each resets the 10 s watchdog.
      for (const t of ['## A', '## AB', '## ABC']) {
        await vi.advanceTimersByTimeAsync(8_000);
        push(t);
      }
      expect(seen).toEqual(['## A', '## AB', '## ABC']);
      await vi.advanceTimersByTimeAsync(10_000); // now silent for 10 s → give up → cloud fallback
      push('## stale chunk from the abandoned device run');
      const res = await pending;
      expect(res).toMatchObject({ status: 'done', source: 'in_cloud', value: '## From the cloud' });
      expect(seen).not.toContain('## stale chunk from the abandoned device run');
    } finally {
      vi.useRealTimers();
    }
  });

  it('"Save for later" stops a run even though the device leg ignores the signal', async () => {
    const stop = new AbortController();
    const engine = stuckDevice();
    const pending = runTask(engine, {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 2 },
      ctx: ctx({ photoConsent: 'granted' }),
      cloudModel: 'm',
      build: (budget) => ({ text: 'note', images: limitImages(images, budget) }),
      signal: stop.signal,
    });
    stop.abort();
    const res = await pending;
    // Stopped: no cloud fallback, no photos out.
    expect(res).toMatchObject({ status: 'failed', failure: 'abort', cause: 'cancelled' });
    expect(engine.calls).toHaveLength(1);
  });

  it('passes a cloud timeout to the engine, and the SDK timing out defers the report', async () => {
    const timeout = Object.assign(new Error('Timeout has expired.'), { name: 'AbortError' });
    const engine = scripted([fail(timeout)]);
    const res = await triageRun(engine, ctx({ device: 'unsupported', photoConsent: 'granted' }));
    expect(engine.calls[0].timeoutMs).toBe(60_000);
    expect(res).toMatchObject({ status: 'defer', failure: 'network', cause: 'cloud_timeout', transient: true });
  });

  it('a 429 defers with the wait the server asked for, in the interface language', async () => {
    const e = aiError('fetch-error', 'Error fetching from https://x/y: [429 Too Many Requests] Resource has been exhausted', 429) as Error & {
      customErrorData: { status: number; errorDetails?: unknown[] };
    };
    e.customErrorData.errorDetails = [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '42s' }];
    const res = await triageRun(scripted([fail(e)]), ctx({ device: 'unsupported', photoConsent: 'granted', lang: 'es' }));
    expect(res).toMatchObject({ status: 'defer', cause: 'cloud_rate_limit', retryAfterMs: 42_000, transient: true });
    expect(res.error).toBe('La IA en la nube está ocupada (demasiadas solicitudes ahora).');
    expect(res.receipt.attempts[0].detail).toBe('[429 Too Many Requests] Resource has been exhausted');
  });

  it("the ledger counts a cloud request that may have arrived: a broken connection or a stop while online, text before a break; not a stop on the device", async () => {
    const cloudCtx = ctx({ device: 'unsupported', photoConsent: 'granted' });
    // The connection broke with no status: the photos may well have gone up first.
    const broken = scripted([fail(new TypeError('Failed to fetch'))]);
    const res = await triageRun(broken, cloudCtx);
    expect(res.receipt.attempts[0]).toMatchObject({ ok: false, cause: 'offline', photosSentToCloud: broken.calls[0].images.length });
    expect(res.receipt.attempts[0].cloudBytes).toBeGreaterThan(0);

    // The volunteer stops while the cloud request is out.
    const stop = new AbortController();
    const hanging: InferenceEngine = { generate: () => new Promise(() => {}), deviceAvailability: async () => 'unsupported', initializeDevice: async () => {} };
    const run = runTask(hanging, {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 1 },
      ctx: cloudCtx,
      cloudModel: 'm',
      signal: stop.signal,
      build: () => ({ text: 'note', images: [images[0]] }),
    });
    stop.abort();
    expect((await run).receipt.attempts[0]).toMatchObject({ ok: false, cause: 'cancelled', photosSentToCloud: 1 });

    // A situation report whose stream broke after some text: it certainly arrived.
    const partial: InferenceEngine = {
      async generate(req) {
        req.onText?.('## Situation');
        throw new TypeError('network error');
      },
      deviceAvailability: async () => 'unsupported',
      initializeDevice: async () => {},
    };
    vi.stubGlobal('navigator', { onLine: false });
    try {
      const sit = await runTask(partial, {
        spec: SITREP,
        meta: { kind: 'sitrep', photos: 0, items: 2 },
        ctx: ctx({ device: 'unsupported' }),
        cloudModel: 'm',
        build: () => ({ text: 'Incident: test', images: [] }),
        onText: () => {},
        plan: { decision: 'run', mode: 'only_in_cloud', expected: 'in_cloud', reason: 'test', photosMayLeaveDevice: false },
      });
      expect(sit.receipt.attempts[0].cloudBytes).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }

    // Stopped while Gemini Nano works: nothing left the device.
    const stop2 = new AbortController();
    const slowDevice: InferenceEngine = { generate: () => new Promise(() => {}), deviceAvailability: async () => 'available', initializeDevice: async () => {} };
    const local = runTask(slowDevice, {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 1 },
      ctx: ctx({ device: 'available', photoConsent: 'granted' }),
      cloudModel: 'm',
      signal: stop2.signal,
      build: () => ({ text: 'note', images: [images[0]] }),
    });
    stop2.abort();
    const localRes = await local;
    expect(localRes.receipt.attempts[0]).toMatchObject({ mode: 'prefer_on_device', ok: false, cause: 'cancelled', cloudBytes: 0, photosSentToCloud: 0 });
  });

  it('the ledger counts what left the device: a cloud error with a status sent the photos; no answer at all sent nothing', async () => {
    const e429 = aiError('fetch-error', 'Error fetching from https://x/y: [429 Too Many Requests] Resource has been exhausted', 429);
    const engine = scripted([fail(e429)]);
    const res = await triageRun(engine, ctx({ device: 'unsupported', photoConsent: 'granted' }));
    const sentImages = engine.calls[0].images.length;
    expect(sentImages).toBeGreaterThan(0);
    expect(res.receipt.attempts[0]).toMatchObject({ ok: false, photosSentToCloud: sentImages });
    expect(res.receipt.attempts[0].cloudBytes).toBeGreaterThan(engine.calls[0].images[0].base64.length);

    // Offline as it started (the browser said so): nothing left.
    vi.stubGlobal('navigator', { onLine: false });
    try {
      const offline = await triageRun(scripted([fail(new TypeError('Failed to fetch'))]), ctx({ device: 'unsupported', photoConsent: 'granted' }));
      expect(offline.receipt.attempts[0]).toMatchObject({ ok: false, cloudBytes: 0, photosSentToCloud: 0 });
    } finally {
      vi.unstubAllGlobals();
    }

    // Only on the device: an error that looks like a cloud timeout still sent nothing.
    const timeout = Object.assign(new Error('Timeout has expired.'), { name: 'AbortError' });
    const local = scripted([fail(timeout)]);
    const onDevice = await triageRun(local, ctx({ device: 'available', photoConsent: 'denied' }));
    expect(local.calls[0].mode).toBe('only_on_device');
    expect(onDevice.receipt.attempts[0]).toMatchObject({ ok: false, cloudBytes: 0, photosSentToCloud: 0 });
  });
});
