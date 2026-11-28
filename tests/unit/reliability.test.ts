import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createController, DOWNLOAD_STALL_MS } from '../../src/app/controller';
import { CLOUD_TIMEOUT_MS } from '../../src/ai/runner';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import type { DeviceAvailability } from '../../src/ai/types';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo, type ReportView } from '../../src/data/repoCore';
import { setUiLang } from '../../src/i18n';

/**
 * What a volunteer (or a judge) sees when real hardware and real networks misbehave: a busy cloud,
 * a slow first on-device run, a download that was already running before a reload, a download
 * Chrome refuses. Controller level, with a scripted engine.
 */

const TRIAGE = JSON.stringify({
  damageLevel: 'minor',
  structureType: 'single_family',
  hazards: [],
  needs: [],
  waterLineInches: null,
  occupants: 1,
  summary: 'Shingles missing on the north side.',
  confidence: 'high',
  personalNames: [],
});
const PHOTO = { blob: new Blob(['x'], { type: 'image/jpeg' }), mimeType: 'image/jpeg' as const, base64: 'AAAA', width: 10, height: 10 };

function rateLimited(retryDelay = '20s') {
  const e = new Error('AI: Error fetching from https://firebasevertexai.googleapis.com/v1beta/projects/p/models/m:generateContent: [429 Too Many Requests] Resource has been exhausted (AI/fetch-error)') as Error & {
    code: string;
    customErrorData: unknown;
  };
  e.code = 'fetch-error';
  e.customErrorData = { status: 429, errorDetails: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay }] };
  return e;
}

class Engine implements InferenceEngine {
  device: DeviceAvailability = 'unsupported';
  calls: EngineRequest[] = [];
  next: ((req: EngineRequest) => Promise<EngineResult>)[] = [];
  initCalls = 0;
  init: (onProgress: (p: number) => void) => Promise<void> = async () => {};
  async generate(req: EngineRequest) {
    this.calls.push(req);
    const step = this.next.shift();
    if (!step) return { text: TRIAGE, source: req.mode === 'only_in_cloud' ? ('in_cloud' as const) : ('on_device' as const), cloudBytes: 0 };
    return step(req);
  }
  async deviceAvailability() {
    return this.device;
  }
  initializeDevice(onProgress: (p: number) => void) {
    this.initCalls++;
    return this.init(onProgress);
  }
}

async function setup(engine: Engine, repo = new MemoryRepo(), evidence = new MemoryEvidenceStore()) {
  let n = 0;
  const c = createController({ engine, repo, evidence, newId: () => `rep${++n}abcdef` });
  c.actions.setOnline(true);
  c.actions.setUser('volunteer-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'volunteer-1' });
  repo.watchReports('incident01', (r) => c.actions.setReports(r));
  await c.actions.refreshDevice();
  return { c, repo };
}

beforeEach(() => setUiLang('en'));
afterEach(() => vi.useRealTimers());

describe('a busy cloud (429)', () => {
  it('saves the report with a plain reason, retries after the wait the server asked for, then backs off', async () => {
    vi.useFakeTimers();
    const engine = new Engine();
    engine.next.push(async () => Promise.reject(rateLimited('20s')));
    const { c } = await setup(engine);
    c.actions.setSessionConsent('granted');

    const id = (await c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' }))!;
    const saved = c.state.reports.value.find((r) => r.id === id)!;
    expect(saved.ai).toEqual({ status: 'awaiting', reason: 'The cloud AI is busy (too many requests right now). Saved; Lantern retries by itself.' });
    expect(c.state.nextRetryAt.value).not.toBeNull();
    expect(c.state.cloudProblem.value).toMatchObject({ cause: 'cloud_rate_limit', detail: expect.stringMatching(/^\[429/) });
    expect(c.state.toasts.value.at(-1)?.text).toMatch(/^The cloud AI is busy/);

    // Still busy at the first retry (after 30 s: the backoff floor is above the 20 s hint).
    engine.next.push(async () => Promise.reject(rateLimited('1s')));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(engine.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(engine.calls).toHaveLength(2);
    // Backed off: the next try is a minute later.
    await vi.advanceTimersByTimeAsync(59_000);
    expect(engine.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(engine.calls).toHaveLength(3);
    expect(c.state.reports.value.find((r) => r.id === id)?.triage?.damageLevel).toBe('minor');
    expect(c.state.nextRetryAt.value).toBeNull();
    // A cloud success clears the problem shown in Hybrid AI.
    expect(c.state.cloudProblem.value).toBeNull();
  });

  it('a problem waiting cannot fix (App Check) is explained, and no timer is set', async () => {
    const engine = new Engine();
    const e = Object.assign(new Error('AI: Error fetching from https://x/y: [401 ] Firebase App Check token is invalid. (AI/fetch-error)'), {
      code: 'fetch-error',
      customErrorData: { status: 401 },
    });
    engine.next.push(async () => Promise.reject(e));
    const { c } = await setup(engine);
    c.actions.setSessionConsent('granted');
    const id = (await c.actions.assess({ photos: [PHOTO], note: 'Shingles gone', area: '' }))!;
    expect(c.state.reports.value.find((r) => r.id === id)?.ai).toMatchObject({
      status: 'awaiting',
      reason: 'The cloud refused this copy of Lantern (App Check). Saved; Lantern retries when Gemini Nano is ready or the cloud is fixed.',
    });
    expect(c.state.nextRetryAt.value).toBeNull();
    expect(c.state.cloudProblem.value?.fix).toMatch(/debug token/);
  });
});

describe('a connection that says online and carries nothing (lie-fi)', () => {
  it('a background retry that never hears back ends after CLOUD_TIMEOUT_MS, cancelled, and the next saved report still gets its turn', async () => {
    vi.useFakeTimers();
    const engine = new Engine();
    engine.next.push(async () => Promise.reject(rateLimited('1s')), async () => Promise.reject(rateLimited('1s')));
    const { c } = await setup(engine);
    c.actions.setSessionConsent('granted');
    await c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    await c.actions.assess({ photos: [PHOTO], note: 'Porch roof down', area: 'Elm St' });
    expect(c.state.reports.value.filter((r) => r.ai.status === 'awaiting')).toHaveLength(2);

    // The first retry's request goes out and nothing ever comes back, even when it is cancelled.
    engine.next.push(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(engine.calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(CLOUD_TIMEOUT_MS - 1);
    expect(engine.calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(engine.calls[2].signal?.aborted).toBe(true);
    expect(engine.calls).toHaveLength(4);
    const reports = c.state.reports.value;
    expect(reports.filter((r) => r.triage)).toHaveLength(1);
    expect(reports.find((r) => !r.triage)?.ai).toEqual({ status: 'awaiting', reason: 'The cloud AI took too long to answer. Saved; Lantern retries by itself.' });
    expect(c.state.nextRetryAt.value).not.toBeNull();
    expect(c.state.busy.value.size).toBe(0);
  });

  it('a situation report whose cloud stream stalls is drafted by Gemini Nano, never saved with the partial text', async () => {
    vi.useFakeTimers();
    const engine = new Engine();
    engine.device = 'available';
    const { c, repo } = await setup(engine);
    await c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    let partialShown = '';
    engine.next.push(
      (req) => {
        req.onText?.('## Situation\nFrom the cl');
        partialShown = c.state.sitrep.value?.text ?? '';
        return new Promise(() => {});
      },
      async (req) => {
        req.onText?.('## Situation\nDrafted here.');
        return { text: '## Situation\nDrafted here.', source: 'on_device', cloudBytes: 0 };
      },
    );
    const pending = c.actions.generateSitrep();
    await vi.advanceTimersByTimeAsync(CLOUD_TIMEOUT_MS);
    await pending;
    expect(partialShown).toBe('## Situation\nFrom the cl');
    expect(engine.calls.slice(1).map((r) => r.mode)).toEqual(['only_in_cloud', 'only_on_device']);
    expect(engine.calls[1].signal?.aborted).toBe(true);
    expect(c.state.sitrep.value).toMatchObject({ running: false, text: '## Situation\nDrafted here.', source: 'on_device' });
    expect(repo.sitreps.map((x) => x.markdown)).toEqual(['## Situation\nDrafted here.']);
    // Hybrid AI hears about the cloud's problem (the SDK's own fallback would have hidden it).
    expect(c.state.cloudProblem.value).toMatchObject({ cause: 'cloud_timeout' });
  });

  it('with no Gemini Nano, a stalled situation report says why, saves nothing, and Generate works again', async () => {
    vi.useFakeTimers();
    const engine = new Engine();
    const { c, repo } = await setup(engine);
    c.actions.setSessionConsent('granted');
    await c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    engine.next.push((req) => {
      req.onText?.('## Situation\nFrom the cl');
      return new Promise(() => {});
    });
    const pending = c.actions.generateSitrep();
    await vi.advanceTimersByTimeAsync(CLOUD_TIMEOUT_MS);
    await pending;
    expect(c.state.sitrep.value).toMatchObject({ running: false, text: '', error: 'The cloud AI took too long to answer.' });
    expect(repo.sitreps).toEqual([]);
    // Not stuck: the next press runs.
    await c.actions.generateSitrep();
    expect(c.state.sitrep.value).toMatchObject({ running: false, source: 'in_cloud' });
    expect(repo.sitreps).toHaveLength(1);
  });

  it('after a one-time yes and a cloud that never answers, the automatic retry sends nothing to the cloud', async () => {
    vi.useFakeTimers();
    const engine = new Engine();
    const { c } = await setup(engine);
    engine.next.push(() => new Promise(() => {}));
    const pending = c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    c.state.consentRequest.value!.resolve('once');
    await vi.advanceTimersByTimeAsync(CLOUD_TIMEOUT_MS);
    const id = (await pending)!;
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_in_cloud']);
    // Straight away the card says what will move it on, and no countdown promises a retry that can't send.
    const needsYes = 'Saved on this device. Sending the photo to the cloud needs your yes: press Try now.';
    expect(c.state.reports.value.find((r) => r.id === id)?.ai).toEqual({ status: 'awaiting', reason: `The cloud AI took too long to answer. ${needsYes}` });
    expect(c.state.nextRetryAt.value).toBeNull();
    expect(c.state.toasts.value.at(-1)?.text).toBe('The cloud AI took too long to answer. Saved on this device; Try now on the report sends it.');
    // The yes was for that one send: nothing else goes up.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_in_cloud']);
    expect(c.state.nextRetryAt.value).toBeNull();
    // Coming back online re-runs the queue: still nothing sent, and the card says the same.
    c.actions.setOnline(false);
    c.actions.setOnline(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_in_cloud']);
    expect(c.state.reports.value.find((r) => r.id === id)?.ai).toEqual({ status: 'awaiting', reason: needsYes });
  });

  it('a no (Keep on device) keeps its own words: nothing sent, and no "Try now sends it"', async () => {
    const engine = new Engine();
    const { c } = await setup(engine);
    const pending = c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    c.state.consentRequest.value!.resolve('deny');
    await pending;
    expect(engine.calls).toEqual([]);
    // No built-in model here and photos may not go without a yes: nothing assesses it by itself, so no promise,
    // and the card says what's next, so no toast repeats it.
    expect(c.state.toasts.value.filter((t) => /Saved|automatically/.test(t.text))).toEqual([]);
    expect(c.state.reports.value[0]?.ai).toMatchObject({ status: 'awaiting', reason: expect.stringMatching(/Saved — to assess it without the cloud, use a team laptop\.$/) });
  });

  it('a one-time yes and a busy cloud: Try now asks again, and with the yes it is assessed', async () => {
    vi.useFakeTimers();
    const engine = new Engine();
    const { c } = await setup(engine);
    engine.next.push(async () => Promise.reject(rateLimited('20s')));
    const pending = c.actions.assess({ photos: [PHOTO, PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    c.state.consentRequest.value!.resolve('once');
    const id = (await pending)!;
    expect(c.state.reports.value.find((r) => r.id === id)?.ai).toEqual({
      status: 'awaiting',
      reason: 'The cloud AI is busy (too many requests right now). Saved on this device. Sending the photos to the cloud needs your yes: press Try now.',
    });
    expect(c.state.nextRetryAt.value).toBeNull();
    const again = c.actions.retry(id);
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    c.state.consentRequest.value!.resolve('once');
    expect(await again).toBe(true);
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_in_cloud', 'only_in_cloud']);
    expect(c.state.reports.value.find((r) => r.id === id)?.triage).toBeDefined();
  });
});

describe('a second press while the first is still working', () => {
  it('the cloud second opinion: one question about the photo, one send', async () => {
    const engine = new Engine();
    const { c } = await setup(engine);
    const pending = c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    c.state.consentRequest.value!.resolve('once');
    const id = (await pending)!;
    expect(c.state.reports.value.find((r) => r.id === id)?.triage).toBeDefined();
    // Pressed twice before the photos have loaded: the second press is the same request, not another.
    const first = c.actions.secondOpinion(id);
    const second = c.actions.secondOpinion(id);
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    c.state.consentRequest.value!.resolve('once');
    await Promise.all([first, second]);
    expect(c.state.consentRequest.value).toBeNull();
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_in_cloud', 'only_in_cloud']);
    expect(c.state.reports.value.find((r) => r.id === id)?.secondOpinion).toBeDefined();
    expect(c.state.busy.value.has(id)).toBe(false);
  });
});

describe('a slow first on-device run', () => {
  it('shows where it runs while it runs, and "Save for later" keeps the report without sending photos', async () => {
    const engine = new Engine();
    engine.device = 'available';
    engine.next.push(() => new Promise(() => {})); // the model is still loading into GPU memory
    const { c } = await setup(engine);

    const pending = c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    await vi.waitFor(() => expect(c.state.activeRun.value).not.toBeNull());
    expect(c.state.activeRun.value).toMatchObject({ task: 'triage', onDevice: true, attempt: 0 });
    c.state.activeRun.value!.cancel!();
    const id = (await pending)!;

    expect(c.state.activeRun.value).toBeNull();
    expect(c.state.reports.value.find((r) => r.id === id)?.ai).toMatchObject({ status: 'awaiting', reason: expect.stringMatching(/^Stopped by you\. Saved on this device/) });
    expect(engine.calls).toHaveLength(1);
    expect(engine.calls[0].mode).toBe('only_on_device');
    expect(c.state.nextRetryAt.value).toBeNull();
  });

  it('background retries never show the run panel', async () => {
    const engine = new Engine();
    engine.device = 'available';
    const { c } = await setup(engine);
    c.actions.setOnline(false);
    let seen = false;
    const stop = c.state.activeRun.subscribe((v) => (seen ||= v !== null));
    await c.actions.retry('missing', false);
    await c.actions.processDeferred(false);
    stop();
    expect(seen).toBe(false);
  });
});

describe('Gemini Nano download states', () => {
  it('a download already running (reload mid-download) is followed with progress, without a click', async () => {
    const engine = new Engine();
    engine.device = 'downloading';
    let finish: () => void = () => {};
    let report: (p: number) => void = () => {};
    engine.init = (onProgress) =>
      new Promise<void>((resolve) => {
        report = onProgress;
        finish = () => {
          engine.device = 'available';
          resolve();
        };
      });
    const { c } = await setup(engine);
    expect(engine.initCalls).toBe(1);
    expect(c.state.downloadProgress.value).toBe(0);
    report(0.42);
    expect(c.state.downloadProgress.value).toBe(0.42);
    // Polling while it runs doesn't start a second follow.
    await c.actions.refreshDevice();
    expect(engine.initCalls).toBe(1);
    finish();
    await vi.waitFor(() => expect(c.state.device.value).toBe('available'));
    expect(c.state.downloadProgress.value).toBeNull();
    expect(c.state.toasts.value.at(-1)?.text).toMatch(/On-device AI is ready/);
  });

  it('if Chrome refuses to be followed without a click, Lantern stays quiet and does not loop', async () => {
    const engine = new Engine();
    engine.device = 'downloading';
    engine.init = async () => {
      throw Object.assign(new Error('Requires a user gesture when availability is "downloading" or "downloadable".'), { name: 'NotAllowedError' });
    };
    const { c } = await setup(engine);
    await vi.waitFor(() => expect(c.state.downloadProgress.value).toBeNull());
    await c.actions.refreshDevice();
    await c.actions.refreshDevice();
    expect(engine.initCalls).toBe(1);
    expect(c.state.downloadError.value).toBeNull();
    expect(c.state.device.value).toBe('downloading');
  });

  it('a download Chrome rejects says why in words, keeps the technical detail, and offers the fix', async () => {
    const engine = new Engine();
    engine.device = 'downloadable';
    engine.init = async () => {
      throw Object.assign(new Error('The device is unable to create a session to run the model. Please check the result of availability() first.'), { name: 'InvalidStateError' });
    };
    const { c } = await setup(engine);
    expect(engine.initCalls).toBe(0); // downloadable: only a click starts it
    await c.actions.enableOnDevice();
    expect(c.state.downloadError.value).toMatch(/^Gemini Nano can't run this request on this device\. chrome:\/\/on-device-internals shows why/);
    expect(c.state.downloadErrorDetail.value).toMatch(/^InvalidStateError: The device is unable to create a session/);
  });

  it('a click that Chrome did not count as a gesture asks for another click', async () => {
    const engine = new Engine();
    engine.device = 'downloadable';
    engine.init = async () => {
      throw Object.assign(new Error('Requires a user gesture when availability is "downloading" or "downloadable".'), { name: 'NotAllowedError' });
    };
    const { c } = await setup(engine);
    await c.actions.enableOnDevice();
    expect(c.state.downloadError.value).toBe('Chrome needs a click to start the Gemini Nano download. Try again.');
  });

  it('flags a download with no progress for a while, and clears the flag when progress resumes', async () => {
    vi.useFakeTimers();
    const engine = new Engine();
    engine.device = 'downloadable';
    let report: (p: number) => void = () => {};
    engine.init = (onProgress) =>
      new Promise<void>(() => {
        report = onProgress;
      });
    const { c } = await setup(engine);
    void c.actions.enableOnDevice();
    report(0.1);
    await vi.advanceTimersByTimeAsync(DOWNLOAD_STALL_MS - 1000);
    expect(c.state.downloadStalled.value).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.state.downloadStalled.value).toBe(true);
    report(0.2);
    expect(c.state.downloadStalled.value).toBe(false);
    // At 100% Chrome is unpacking: that is not a stall.
    report(1);
    await vi.advanceTimersByTimeAsync(DOWNLOAD_STALL_MS * 2);
    expect(c.state.downloadStalled.value).toBe(false);
  });
});

describe('a note too long for Gemini Nano', () => {
  // The fake throws the error failures.ts recognises for an over-long on-device prompt (a
  // DOMException named QuotaExceededError) past a size it picks. What Chrome throws, and at what
  // size, wasn't read from a primary source here.
  class SizeLimitedEngine extends Engine {
    limit = 6000;
    async generate(req: EngineRequest) {
      if (req.mode !== 'only_in_cloud' && req.text.length > this.limit) {
        this.calls.push(req);
        throw new DOMException('The input is too large.', 'QuotaExceededError');
      }
      return super.generate(req);
    }
  }

  it('is saved as failed with the reason, tried once per photo budget, and the cloud after a yes recovers it', async () => {
    const engine = new SizeLimitedEngine();
    engine.device = 'available';
    const { c } = await setup(engine);
    c.actions.setOnline(false);
    const note = `Water 2 ft. ${'Siding torn off, roof tarp needed. '.repeat(250)}`; // about 8,800 characters
    const id = (await c.actions.assess({ photos: [PHOTO, PHOTO], note, area: 'Oak Ave' }))!;
    const saved = c.state.reports.value.find((r) => r.id === id)!;
    expect(saved.ai).toMatchObject({ status: 'failed', error: expect.stringMatching(/^Too much input for Gemini Nano/) });
    expect(engine.calls.map((r) => [r.mode, r.images.length])).toEqual([
      ['only_on_device', 2], // offline: on the device only
      ['only_on_device', 1], // retried once with one photo: still too large, and no cloud offline
    ]);
    expect(engine.calls.every((r) => r.mode !== 'only_in_cloud')).toBe(true);

    // Back online, with a yes for photos: coming back sends it to the cloud, which takes the whole
    // note. Try now meanwhile finds it already being assessed (its button is disabled then): one send.
    c.actions.setOnline(true);
    c.actions.setSessionConsent('granted');
    expect(await c.actions.retry(id)).toBe(false);
    await vi.waitFor(() => expect(c.state.reports.value.find((r) => r.id === id)?.ai).toMatchObject({ status: 'done', source: 'in_cloud' }));
    expect(engine.calls.filter((r) => r.mode === 'only_in_cloud')).toHaveLength(1);
  });
});

describe("this device's storage is full", () => {
  class FullStore extends MemoryEvidenceStore {
    error: unknown = new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    override async save() {
      throw this.error;
    }
  }
  async function setupFull() {
    const engine = new Engine();
    engine.device = 'available';
    const repo = new MemoryRepo();
    const evidence = new FullStore();
    const c = createController({ engine, repo, evidence, newId: () => 'rep1abcdef' });
    c.actions.setOnline(true);
    c.actions.setUser('volunteer-1');
    c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'volunteer-1' });
    repo.watchReports('incident01', (r) => c.actions.setReports(r));
    await c.actions.refreshDevice();
    return { c, engine, repo, evidence };
  }

  it('says so in plain words, in the interface language: nothing saved, nothing run, nothing sent, and the form keeps the draft', async () => {
    const { c, engine, repo } = await setupFull();
    await expect(c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' })).rejects.toThrow(
      "This device's storage is full, so the report wasn't saved and nothing was sent. Your photos and note are still in the form: free some space, then press Assess damage again.",
    );
    expect(engine.calls).toEqual([]);
    expect(c.state.reports.value).toEqual([]);
    expect(repo.reports.size).toBe(0);
    expect(c.state.busy.value.size).toBe(0);

    setUiLang('es');
    await expect(c.actions.assess({ photos: [PHOTO], note: 'Faltan tejas', area: 'Oak Ave' })).rejects.toThrow(
      'El almacenamiento de este dispositivo está lleno, así que el informe no se guardó y no se envió nada. Sus fotos y la nota siguen en el formulario: libere espacio y vuelva a pulsar Evaluar daños.',
    );
  });

  it('a store the browser refuses (a private window, say) is said plainly too, never as the raw browser error', async () => {
    const { c, evidence } = await setupFull();
    evidence.error = new DOMException('Failed to execute transaction on IDBDatabase: The database connection is closing.', 'InvalidStateError');
    const err = await c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' }).catch((e: Error) => e);
    expect((err as Error).message).toBe(
      "This browser wouldn't let Lantern save the report on this device, so nothing was sent. Your photos and note are still in the form: press Assess damage again.",
    );
    expect((err as Error).message).not.toMatch(/IDBDatabase|InvalidStateError/);
  });

  it("a page that may not store anything at all doesn't say to press again (Chromium's own SecurityError in a sandboxed frame)", async () => {
    const { c, engine, evidence } = await setupFull();
    // What headless Chromium 141 threw at once for indexedDB.open in an iframe sandboxed without allow-same-origin.
    evidence.error = new DOMException("Failed to execute 'open' on 'IDBFactory': access to the Indexed Database API is denied in this context.", 'SecurityError');
    const err = await c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' }).catch((e: Error) => e);
    expect((err as Error).message).toBe(
      "This browser doesn't let this page save anything on this device, so the report wasn't saved and nothing was sent. Your photos and note are still in the form. Pressing again won't help here: open Lantern in its own browser tab, with site data allowed for it.",
    );
    expect((err as Error).message).not.toMatch(/press Assess damage again|IDBFactory|SecurityError/);
    expect(engine.calls).toEqual([]);
    setUiLang('es');
    const es = await c.actions.assess({ photos: [PHOTO], note: 'Faltan tejas', area: 'Oak Ave' }).catch((e: Error) => e);
    expect((es as Error).message).toMatch(/^Este navegador no deja que esta página guarde nada.*Volver a pulsar no servirá aquí/);
  });
});

describe('a connection that comes and goes: each saved report is assessed once', () => {
  /** A promise the test opens when it wants: holds a cloud call or a load in flight. */
  function gate() {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    return { p, open };
  }
  /** Until nothing is busy for a few turns in a row (every engine call here answers at once unless held). */
  async function settled(c: Awaited<ReturnType<typeof setup>>['c']) {
    for (let quiet = 0; quiet < 3; ) {
      await new Promise((r) => setTimeout(r, 0));
      quiet = c.state.busy.value.size === 0 ? quiet + 1 : 0;
    }
  }
  const WORDS = ['north', 'south', 'east'];
  const triage = (e: Engine) => e.calls.filter((x) => x.task === 'triage');
  const which = (req: EngineRequest) => WORDS.find((w) => req.text.includes(`${w} side`));
  async function savedOffline(c: Awaited<ReturnType<typeof setup>>['c'], n: number, photos: boolean) {
    c.actions.setOnline(false);
    for (const w of WORDS.slice(0, n)) await c.actions.assess({ photos: photos ? [PHOTO] : [], note: `Roof gone on the ${w} side.`, area: 'Oak Ave' });
    expect(c.state.reports.value.map((r) => r.ai.status)).toEqual(Array(n).fill('awaiting'));
  }

  it('a reconnect while the first send is still out: photos sent once each (after Allow for this session), one toast', async () => {
    const engine = new Engine();
    const { c } = await setup(engine);
    c.state.sessionConsent.value = 'granted';
    await savedOffline(c, 3, true);
    const held = gate();
    engine.next.push(async (req) => {
      await held.p;
      return { text: TRIAGE, source: 'in_cloud', cloudBytes: req.images.length };
    });
    c.actions.setOnline(true);
    await vi.waitFor(() => expect(triage(engine)).toHaveLength(1));
    // The signal drops and comes back while that send is out.
    c.actions.setOnline(false);
    c.actions.setOnline(true);
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    held.open();
    await settled(c);
    expect(c.state.reports.value.map((r) => r.ai.status)).toEqual(['done', 'done', 'done']);
    expect(triage(engine).map(which).sort()).toEqual(['east', 'north', 'south']);
    expect(triage(engine).every((x) => x.images.length === 1 && x.mode === 'only_in_cloud')).toBe(true);
    expect(c.state.toasts.value.filter((t) => /saved reports? assessed/.test(t.text)).map((t) => t.text)).toEqual(['3 saved reports assessed.']);
  });

  it('two triggers in one moment (back online as Gemini Nano becomes ready): one run each', async () => {
    const engine = new Engine();
    const { c } = await setup(engine);
    await savedOffline(c, 2, false);
    engine.device = 'available';
    const ready = c.actions.refreshDevice();
    c.actions.setOnline(true);
    await ready;
    await settled(c);
    expect(c.state.reports.value.map((r) => r.ai.status)).toEqual(['done', 'done']);
    expect(triage(engine).map(which).sort()).toEqual(['north', 'south']);
    expect(triage(engine).map((x) => x.mode)).toEqual(['prefer_on_device', 'prefer_on_device']); // online, with Gemini Nano ready
  });

  it("a finished report whose update hasn't come back from the repo yet is not run again", async () => {
    /** Firestore shows a write in its snapshot a moment after it: hold the views' updates until told. */
    class LateRepo extends MemoryRepo {
      hold = false;
      private late: (() => void)[] = [];
      override watchReports(id: string, cb: (r: ReportView[], full: boolean) => void) {
        return super.watchReports(id, (r, full) => (this.hold ? this.late.push(() => cb(r, full)) : cb(r, full)));
      }
      deliver() {
        const l = this.late;
        this.late = [];
        l.forEach((f) => f());
      }
    }
    const engine = new Engine();
    const repo = new LateRepo();
    const { c } = await setup(engine, repo);
    await savedOffline(c, 1, false);
    repo.hold = true;
    c.actions.setOnline(true);
    await settled(c);
    expect(triage(engine)).toHaveLength(1);
    expect(c.state.reports.value[0].ai.status).toBe('awaiting'); // the update is still on its way
    c.actions.setOnline(false);
    c.actions.setOnline(true);
    await settled(c);
    expect(triage(engine)).toHaveLength(1);
    repo.hold = false;
    repo.deliver();
    expect(c.state.reports.value[0].ai.status).toBe('done');
    c.actions.setOnline(false);
    c.actions.setOnline(true);
    await settled(c);
    expect(triage(engine)).toHaveLength(1);
  });

  it('one that failed offline mid-pass is still assessed when the signal comes back during that pass', async () => {
    /** Holds the pass's second load, so the signal can come back while the pass is still going. */
    class HeldEvidence extends MemoryEvidenceStore {
      loads = 0;
      second = gate();
      override async load(id: string) {
        if (++this.loads === 2) await this.second.p;
        return super.load(id);
      }
    }
    const engine = new Engine();
    const evidence = new HeldEvidence();
    const { c } = await setup(engine, new MemoryRepo(), evidence);
    await savedOffline(c, 2, false);
    const dropped = gate();
    engine.next.push(async () => {
      await dropped.p;
      throw new TypeError('Failed to fetch');
    });
    c.actions.setOnline(true);
    await vi.waitFor(() => expect(triage(engine)).toHaveLength(1));
    c.actions.setOnline(false);
    dropped.open(); // the first send dies with the signal: no timer, it waits for the signal
    await vi.waitFor(() => expect(evidence.loads).toBe(2));
    c.actions.setOnline(true); // back while the pass holds the second report
    evidence.second.open();
    await settled(c);
    expect(c.state.reports.value.map((r) => r.ai.status)).toEqual(['done', 'done']);
    expect(c.state.nextRetryAt.value).toBeNull();
  });
});

describe('reopening Lantern with a report saved on an earlier visit', () => {
  /** Visit 1 saves a note-only report offline with no model; visit 2 is a new controller on the same storage. */
  async function saveThenReopen(second: { online: boolean; device: DeviceAvailability; reportsFirst: boolean }) {
    const repo = new MemoryRepo();
    const evidence = new MemoryEvidenceStore();
    const first = await setup(new Engine(), repo, evidence);
    first.c.actions.setOnline(false);
    await first.c.actions.assess({ photos: [], note: 'Roof gone on the north side.', area: 'Oak Ave' });
    expect([...repo.reports.values()].map((r) => r.ai.status)).toEqual(['awaiting']);

    const engine = new Engine();
    engine.device = second.device;
    let n = 100;
    const c = createController({ engine, repo, evidence, newId: () => `rep${++n}abcdef` });
    // A browser starts from navigator.onLine; there is no online event on opening.
    c.state.online.value = second.online;
    c.state.realOnline.value = second.online;
    c.actions.setUser('volunteer-1');
    c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'volunteer-1' });
    const watch = () => repo.watchReports('incident01', (r) => c.actions.setReports(r));
    if (second.reportsFirst) watch();
    await c.actions.refreshDevice();
    if (!second.reportsFirst) watch();
    return { c, engine };
  }
  const assessedOnce = async (c: ReturnType<typeof createController>, engine: Engine) => {
    await vi.waitFor(() => expect(c.state.reports.value.map((r) => r.ai.status)).toEqual(['done']));
    expect(engine.calls.filter((x) => x.task === 'triage')).toHaveLength(1);
    expect(c.state.toasts.value.at(-1)?.text).toBe('1 saved report assessed.');
  };

  it('opened online on a phone with no built-in AI: assessed in the cloud by itself, as the card says', async () => {
    const { c, engine } = await saveThenReopen({ online: true, device: 'unsupported', reportsFirst: true });
    await assessedOnce(c, engine);
    expect(engine.calls[0].mode).toBe('only_in_cloud');
  });

  it('opened offline with Gemini Nano ready: assessed on this device, nothing to the cloud', async () => {
    const { c, engine } = await saveThenReopen({ online: false, device: 'available', reportsFirst: false });
    await assessedOnce(c, engine);
    expect(engine.calls[0].mode).toBe('only_on_device');
  });

  it('opened offline with no model: nothing runs, then the signal coming back assesses it once', async () => {
    const { c, engine } = await saveThenReopen({ online: false, device: 'unsupported', reportsFirst: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(engine.calls).toEqual([]);
    expect(c.state.reports.value[0].ai.status).toBe('awaiting');
    c.actions.setOnline(true);
    await assessedOnce(c, engine);
  });

  /** Two reports saved offline on visit 1; visit 2 opens with them (the pass is the reopen's own). */
  async function twoSavedThenReopen(device: DeviceAvailability, online: boolean, reportsFirst: boolean, engine: Engine) {
    const repo = new MemoryRepo();
    const evidence = new MemoryEvidenceStore();
    const first = await setup(new Engine(), repo, evidence);
    first.c.actions.setOnline(false);
    for (const w of ['north', 'south']) await first.c.actions.assess({ photos: [], note: `Roof gone on the ${w} side.`, area: 'Oak Ave' });
    engine.device = device;
    let n = 100;
    const c = createController({ engine, repo, evidence, newId: () => `rep${++n}abcdef` });
    c.state.online.value = online;
    c.state.realOnline.value = online;
    c.actions.setUser('volunteer-1');
    c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'volunteer-1' });
    const watch = () => repo.watchReports('incident01', (r) => c.actions.setReports(r));
    if (reportsFirst) watch();
    await c.actions.refreshDevice();
    if (!reportsFirst) watch();
    await vi.waitFor(() => expect(c.state.busy.value.size).toBe(0));
    await new Promise((r) => setTimeout(r, 0));
    return c;
  }

  it("the reopen's own pass doesn't go round again on its reports' updates: a busy cloud's wait holds", async () => {
    const engine = new Engine();
    engine.next.push(async (req) => ({ text: TRIAGE, source: 'in_cloud', cloudBytes: req.text.length }));
    engine.next.push(async () => Promise.reject(rateLimited('20s')));
    const c = await twoSavedThenReopen('unsupported', true, true, engine);
    expect(engine.calls.filter((x) => x.task === 'triage')).toHaveLength(2);
    expect(c.state.reports.value.map((r) => r.ai.status).sort()).toEqual(['awaiting', 'done']);
    expect(c.state.nextRetryAt.value).not.toBeNull();
  });

  it('nor when Gemini Nano is ready and the reports arrived before the first device check: a failed run is not run again at once', async () => {
    const engine = new Engine();
    engine.next.push(async () => ({ text: TRIAGE, source: 'on_device', cloudBytes: 0 }));
    engine.next.push(async () => Promise.reject(Object.assign(new Error('Other generic failures occurred.'), { name: 'UnknownError' })));
    const c = await twoSavedThenReopen('available', false, true, engine);
    expect(engine.calls.filter((x) => x.task === 'triage')).toHaveLength(2);
    expect(c.state.reports.value.map((r) => r.ai.status).sort()).toEqual(['awaiting', 'done']);
  });

  it("a report this visit already tried isn't sent again on the next update, ahead of the wait a busy cloud asked for", async () => {
    const engine = new Engine();
    engine.next.push(async () => Promise.reject(rateLimited('20s')));
    const { c, repo } = await setup(engine);
    const id = (await c.actions.assess({ photos: [], note: 'Roof gone on the north side.', area: 'Oak Ave' }))!;
    expect(c.state.reports.value[0].ai.status).toBe('awaiting');
    expect(c.state.nextRetryAt.value).not.toBeNull();
    await repo.updateReport('incident01', id, { area: 'Oak Avenue' }); // any later snapshot
    await new Promise((r) => setTimeout(r, 0));
    expect(engine.calls).toHaveLength(1);
  });
});

describe("Go offline's toast and the save toast promise only what reconnecting does", () => {
  // Every branch of the toasts against what then happens, not against the router's own words: save a
  // photo report offline, come back, and see whether it was assessed by itself, whether Try now asks
  // for a yes, and whether its photo could ever leave without the session's cloud limit in the way.
  const GO_OFFLINE = {
    en: {
      device: 'Offline (simulated). The AI keeps working on this device; reports wait here and sync when the signal is back.',
      runs: 'Offline (simulated). Reports are saved on this device and assessed and synced when the signal is back.',
      plain: 'Offline (simulated). Reports are saved on this device and sync when the signal is back.',
      asks: 'A photo still needs your yes before it goes to the cloud.',
      stays: 'Photos stay on this device.',
    },
    es: {
      device: 'Sin conexión (simulado). La IA sigue funcionando en este dispositivo; los informes esperan aquí y se sincronizan al volver la señal.',
      runs: 'Sin conexión (simulado). Los informes se guardan en este dispositivo y se evalúan y sincronizan al volver la señal.',
      plain: 'Sin conexión (simulado). Los informes se guardan en este dispositivo y se sincronizan al volver la señal.',
      asks: 'Una foto sigue necesitando su sí antes de ir a la nube.',
      stays: 'Las fotos se quedan en este dispositivo.',
    },
  };
  type Outcome = 'device' | 'runs' | 'asks' | 'stays' | 'plain';
  const kindOf = (text: string, lang: 'en' | 'es'): Outcome | string => {
    const t = GO_OFFLINE[lang];
    if (text === t.device) return 'device';
    if (text === t.runs) return 'runs';
    if (text === `${t.plain} ${t.asks}`) return 'asks';
    if (text === `${t.plain} ${t.stays}`) return 'stays';
    if (text === t.plain) return 'plain';
    return `unknown: ${text}`;
  };
  const DEVICES: DeviceAvailability[] = ['available', 'downloading', 'downloadable', 'unavailable', 'unsupported'];
  const MODES = ['prefer_on_device', 'only_on_device', 'prefer_in_cloud', 'only_in_cloud'] as const;
  const combos: { consent: 'unknown' | 'granted' | 'denied'; cloudPhotoPolicy: 'ask' | 'allow' | 'never'; triageMode: (typeof MODES)[number]; override: 'auto' | 'device' | 'cloud'; limit: boolean }[] = [];
  for (const consent of ['unknown', 'granted', 'denied'] as const)
    for (const cloudPhotoPolicy of ['ask', 'allow', 'never'] as const)
      for (const limit of [false, true]) {
        for (const triageMode of MODES) combos.push({ consent, cloudPhotoPolicy, triageMode, override: 'auto', limit });
        for (const override of ['device', 'cloud'] as const) combos.push({ consent, cloudPhotoPolicy, triageMode: 'prefer_on_device', override, limit });
      }

  async function walk(device: DeviceAvailability, k: (typeof combos)[number]) {
    const engine = new Engine();
    engine.device = device;
    let finishDownload = () => {};
    if (device === 'downloading')
      engine.init = () =>
        new Promise<void>((resolve) => {
          finishDownload = () => {
            engine.device = 'available';
            resolve();
          };
        });
    const { c } = await setup(engine);
    const p = c.state.policy.value;
    c.actions.setPolicy({ ...p, policy: { ...p.policy, cloudPhotoPolicy: k.cloudPhotoPolicy, triageMode: k.triageMode } });
    c.actions.setSessionConsent(k.consent);
    c.actions.setOverride(k.override);
    if (k.limit) c.state.cloudCallsUsed.value = p.policy.cloudCallsPerSession;
    setUiLang('es');
    await c.actions.setSimulatedOffline(true);
    const toastEs = c.state.toasts.value.at(-1)!.text;
    setUiLang('en');
    await c.actions.setSimulatedOffline(true);
    const toastEn = c.state.toasts.value.at(-1)!.text;

    const id = (await c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' }))!;
    const saveToast = c.state.toasts.value.at(-1)!.text;
    const assessed = () => !!c.state.reports.value.find((r) => r.id === id)?.triage;
    const photoToCloud = () => engine.calls.some((r) => r.mode === 'only_in_cloud' && r.images.length > 0);
    const tryNow = async (): Promise<'asks' | 'runs' | 'nothing'> => {
      const pressed = c.actions.retry(id);
      await new Promise((r) => setTimeout(r, 0));
      if (c.state.consentRequest.value) {
        c.state.consentRequest.value.resolve('deny');
        await pressed;
        return 'asks';
      }
      await pressed;
      return assessed() ? 'runs' : 'nothing';
    };

    let outcome: Outcome;
    let odd = '';
    let staleCard = '';
    if (assessed()) outcome = 'device';
    else {
      await c.actions.setSimulatedOffline(false);
      await c.actions.processDeferred();
      if (device === 'downloading') {
        finishDownload();
        await vi.waitFor(() => expect(c.state.device.value).toBe('available'));
        await c.actions.processDeferred();
      }
      if (c.state.consentRequest.value) odd = 'the background pass asked for a yes';
      if (assessed()) outcome = 'runs';
      else {
        // Still waiting after the pass: the card says what a plan made now says, not the offline words it was saved with.
        const plan = c.plan({ kind: 'triage', photos: 1 });
        const card = c.state.reports.value.find((r) => r.id === id)!.ai;
        const reason = card.status === 'awaiting' ? card.reason : `(${card.status})`;
        if (plan.decision === 'defer' && reason !== plan.reason) staleCard = `card "${reason}", a plan now says "${plan.reason}"`;
        if (plan.decision === 'needs_consent' && !reason.includes('needs your yes')) staleCard = `card "${reason}", a plan now needs a yes`;
        const first = await tryNow();
        if (first === 'runs') odd = 'Try now ran it without a yes, the background pass did not';
        if (first === 'asks') outcome = 'asks';
        else {
          const sentBefore = photoToCloud();
          c.state.cloudCallsUsed.value = 0; // the next session's budget
          const lifted = await tryNow();
          outcome = lifted === 'nothing' ? 'stays' : 'plain';
          if (outcome === 'stays' && (sentBefore || photoToCloud())) odd = 'a photo went to the cloud';
        }
      }
    }
    const problems: string[] = [];
    if (odd) problems.push(odd);
    if (staleCard) problems.push(staleCard);
    if (kindOf(toastEn, 'en') !== outcome) problems.push(`Go offline says ${kindOf(toastEn, 'en')}, then ${outcome}`);
    if (kindOf(toastEs, 'es') !== kindOf(toastEn, 'en')) problems.push(`Spanish ${kindOf(toastEs, 'es')} ≠ English ${kindOf(toastEn, 'en')}`);
    if (outcome !== 'device') {
      const promised = saveToast === 'Saved. AI assessment will run automatically when possible.';
      if (promised !== (outcome === 'runs')) problems.push(`save toast "${saveToast}", then ${outcome}`);
    }
    return { outcome, wrong: problems.length ? `${device} ${JSON.stringify(k)}: ${problems.join('; ')}` : '' };
  }

  it.each(DEVICES)('with Gemini Nano %s, for each session consent, photo policy, triage mode, route override and cloud limit', async (device) => {
    const wrong: string[] = [];
    const seen = new Set<Outcome>();
    for (const k of combos) {
      const w = await walk(device, k);
      seen.add(w.outcome);
      if (w.wrong) wrong.push(w.wrong);
    }
    expect(wrong).toEqual([]);
    // The walk itself tells the outcomes apart: each device meets each one it can.
    expect([...seen].sort()).toEqual(device === 'available' ? ['asks', 'device', 'plain', 'runs', 'stays'] : ['asks', 'plain', 'runs', 'stays']);
  }, 60_000);
});

describe('the rules change while Gemini Nano works (Remote Config updates live)', () => {
  // Planned with the session's yes, so a Gemini Nano failure would retry in the cloud. Each change
  // below lands while the device leg runs, then Gemini Nano fails: the photo must stay here.
  const changes = {
    "the team's policy turns never": (c: ReturnType<typeof createController>) => {
      const p = c.state.policy.value;
      c.actions.setPolicy({ ...p, policy: { ...p.policy, cloudPhotoPolicy: 'never' } });
    },
    "the team's triage route turns device-only": (c: ReturnType<typeof createController>) => {
      const p = c.state.policy.value;
      c.actions.setPolicy({ ...p, policy: { ...p.policy, triageMode: 'only_on_device' } });
    },
    "the session's choice turns Never": (c: ReturnType<typeof createController>) => c.actions.setSessionConsent('denied'),
    'the route override turns On-device': (c: ReturnType<typeof createController>) => c.actions.setOverride('device'),
    nothing: () => {},
  };
  it.each(Object.keys(changes) as (keyof typeof changes)[])('%s', async (change) => {
    const engine = new Engine();
    engine.device = 'available';
    const { c } = await setup(engine);
    c.actions.setSessionConsent('granted');
    let failDevice = (_e: Error) => {};
    engine.next.push(() => new Promise((_resolve, reject) => (failDevice = reject)));
    const pending = c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    await vi.waitFor(() => expect(engine.calls).toHaveLength(1));
    expect(engine.calls[0].mode).toBe('prefer_on_device');
    changes[change](c);
    failDevice(Object.assign(new Error('Other generic failures occurred.'), { name: 'UnknownError' }));
    const id = (await pending)!;
    const card = c.state.reports.value.find((r) => r.id === id)!;
    if (change === 'nothing') {
      // The plan's own fallback, as before: the yes still stands.
      expect(engine.calls.map((r) => r.mode)).toEqual(['prefer_on_device', 'only_in_cloud']);
      expect(c.state.ledger.value.photosToCloud).toBe(1);
      expect(card.ai).toMatchObject({ status: 'done', source: 'in_cloud' });
      return;
    }
    expect(engine.calls.map((r) => r.mode)).toEqual(['prefer_on_device']);
    expect(c.state.ledger.value.photosToCloud).toBe(0);
    expect(card.ai).toEqual({ status: 'awaiting', reason: 'Gemini Nano hit a temporary error. Saved; Lantern retries by itself.' });
  });
});

describe('a rule that changes while a report waits: it takes the new route now, and its card says so', () => {
  const setPhotoPolicy = (c: ReturnType<typeof createController>, cloudPhotoPolicy: 'ask' | 'allow' | 'never') => {
    const p = c.state.policy.value;
    c.actions.setPolicy({ ...p, policy: { ...p.policy, cloudPhotoPolicy } });
  };
  /** No built-in AI: a photo report saved offline, then the signal back, so it waits for a yes. */
  async function waitingForYes(engine = new Engine()) {
    const { c } = await setup(engine);
    c.actions.setOnline(false);
    const id = (await c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' }))!;
    c.actions.setOnline(true);
    const needsYes = 'Saved on this device. Sending the photo to the cloud needs your yes: press Try now.';
    await vi.waitFor(() => expect(c.state.reports.value.find((r) => r.id === id)?.ai).toEqual({ status: 'awaiting', reason: needsYes }));
    expect(engine.calls).toEqual([]);
    return { c, id, engine };
  }
  const ai = (c: ReturnType<typeof createController>, id: string) => c.state.reports.value.find((r) => r.id === id)?.ai;

  it("the team's never: the card says so with no press and nothing is sent; then the team's allow sends it", async () => {
    const { c, id, engine } = await waitingForYes();
    setPhotoPolicy(c, 'never');
    await vi.waitFor(() =>
      expect(ai(c, id)).toEqual({
        status: 'awaiting',
        reason: 'This browser has no built-in model and policy keeps photos on device. Saved — to assess it without the cloud, use a team laptop.',
      }),
    );
    expect(engine.calls).toEqual([]);
    setPhotoPolicy(c, 'allow');
    await vi.waitFor(() => expect(ai(c, id)).toMatchObject({ status: 'done', source: 'in_cloud' }));
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_in_cloud']);
    expect(c.state.toasts.value.at(-1)?.text).toBe('1 saved report assessed.');
    expect(c.state.consentRequest.value).toBeNull();
  });

  it("the session's Allowed in Hybrid AI sends it, as its words say (without asking this session)", async () => {
    const { c, id, engine } = await waitingForYes();
    c.actions.setSessionConsent('granted');
    await vi.waitFor(() => expect(ai(c, id)).toMatchObject({ status: 'done', source: 'in_cloud' }));
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_in_cloud']);
  });

  it("the dialog's Allow for this session, on a new report, sends the one already waiting too", async () => {
    const { c, id, engine } = await waitingForYes();
    const pending = c.actions.assess({ photos: [PHOTO], note: 'Tree on the roof', area: 'Elm St' });
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    c.state.consentRequest.value!.resolve('session');
    const second = (await pending)!;
    await vi.waitFor(() => expect(ai(c, id)).toMatchObject({ status: 'done', source: 'in_cloud' }));
    expect(ai(c, second)).toMatchObject({ status: 'done', source: 'in_cloud' });
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_in_cloud', 'only_in_cloud']);
  });

  it('the route override back to Auto with Gemini Nano ready: assessed on this device, nothing to the cloud', async () => {
    const engine = new Engine();
    engine.device = 'available';
    const { c } = await setup(engine);
    c.actions.setOverride('cloud');
    c.actions.setOnline(false);
    const id = (await c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' }))!;
    c.actions.setOnline(true);
    await vi.waitFor(() => expect(ai(c, id)).toMatchObject({ status: 'awaiting', reason: expect.stringContaining('needs your yes') }));
    expect(engine.calls).toEqual([]);
    c.actions.setOverride('auto');
    await vi.waitFor(() => expect(ai(c, id)).toMatchObject({ status: 'done', source: 'on_device' }));
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_on_device']);
  });

  it("Remote Config's answer before this device's model is checked runs nothing: then Gemini Nano, not the cloud, assesses it", async () => {
    // Visit 1 saves a photo report offline; visit 2 opens online with Gemini Nano ready, and the team's allow arrives first.
    const repo = new MemoryRepo();
    const evidence = new MemoryEvidenceStore();
    const first = await setup(new Engine(), repo, evidence);
    first.c.actions.setOnline(false);
    await first.c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    const engine = new Engine();
    engine.device = 'available';
    const c = createController({ engine, repo, evidence, newId: () => 'rep9abcdef' });
    c.state.online.value = true;
    c.state.realOnline.value = true;
    c.actions.setUser('volunteer-1');
    c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'volunteer-1' });
    repo.watchReports('incident01', (r) => c.actions.setReports(r));
    setPhotoPolicy(c, 'allow');
    await new Promise((r) => setTimeout(r, 0));
    expect(engine.calls).toEqual([]);
    await c.actions.refreshDevice();
    await vi.waitFor(() => expect(c.state.reports.value.map((r) => r.ai.status)).toEqual(['done']));
    expect(engine.calls.map((r) => r.mode)).toEqual(['prefer_on_device']);
  });

  it('a policy answer that changes nothing a route depends on runs nothing', async () => {
    const { c, engine } = await waitingForYes();
    const p = c.state.policy.value;
    c.actions.setPolicy({ ...p, policy: { ...p.policy, extractDebounceMs: p.policy.extractDebounceMs + 100 } });
    c.actions.setSessionConsent('unknown');
    c.actions.setOverride('auto');
    await new Promise((r) => setTimeout(r, 0));
    expect(engine.calls).toEqual([]);
  });
});

describe("the team's policy answers while the photo question is open (Remote Config updates live)", () => {
  const setPhotoPolicy = (c: ReturnType<typeof createController>, cloudPhotoPolicy: 'ask' | 'allow' | 'never') => {
    const p = c.state.policy.value;
    c.actions.setPolicy({ ...p, policy: { ...p.policy, cloudPhotoPolicy } });
  };
  it.each(['en', 'es'] as const)("never: the question closes, nothing is sent, a toast says why, and a late press changes nothing (%s)", async (lang) => {
    setUiLang(lang);
    const engine = new Engine();
    const { c } = await setup(engine);
    const pending = c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    const late = c.state.consentRequest.value!.resolve;
    setPhotoPolicy(c, 'never');
    await vi.waitFor(() => expect(c.state.consentRequest.value).toBeNull());
    late('once'); // the dialog's own close arriving after the team's answer
    const id = (await pending)!;
    expect(engine.calls).toEqual([]);
    expect(c.state.toasts.value.map((t) => t.text)).toContain(
      lang === 'en'
        ? "Your team's policy changed while Lantern was asking: photos now stay on this device, so nothing was sent."
        : 'La política de su equipo cambió mientras Lantern preguntaba: ahora las fotos se quedan en este dispositivo, así que no se envió nada.',
    );
    expect(c.state.reports.value.find((r) => r.id === id)?.ai).toMatchObject({ status: 'awaiting' });
    expect(c.state.ledger.value.photosToCloud).toBe(0);
  });
  it('allow: the question closes and the photo goes as the team says, with its words; Keep on device pressed late sends nothing more', async () => {
    const engine = new Engine();
    const { c } = await setup(engine);
    const pending = c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    const late = c.state.consentRequest.value!.resolve;
    setPhotoPolicy(c, 'allow');
    late('deny');
    const id = (await pending)!;
    expect(engine.calls.map((r) => r.mode)).toEqual(['only_in_cloud']);
    expect(c.state.toasts.value.map((t) => t.text)).toContain("Your team's policy changed while Lantern was asking: photos now go to the cloud without asking.");
    expect(c.state.reports.value.find((r) => r.id === id)?.ai).toMatchObject({
      status: 'done',
      source: 'in_cloud',
      reason: "Using the cloud because this browser has no built-in model (the team's policy allows photos).",
    });
  });
  it('a policy answer that leaves photos at ask keeps the question open', async () => {
    const engine = new Engine();
    const { c } = await setup(engine);
    const pending = c.actions.assess({ photos: [PHOTO], note: 'Shingles gone on north side', area: 'Oak Ave' });
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    const p = c.state.policy.value;
    c.actions.setPolicy({ ...p, policy: { ...p.policy, secondOpinionAt: 'medium' } });
    expect(c.state.consentRequest.value).not.toBeNull();
    c.state.consentRequest.value!.resolve('deny');
    await pending;
    expect(engine.calls).toEqual([]);
  });
});

describe('a live read still running when the form changes', () => {
  const EXTRACT = JSON.stringify({ occupants: 1, needs: ['power_dependent_medical'], hazards: ['gas_leak'], personalNames: ['Maria'] });
  async function slowRead() {
    const engine = new Engine();
    engine.device = 'available';
    let finish!: () => void;
    engine.next.push(async () => {
      await new Promise<void>((r) => (finish = r));
      return { text: EXTRACT, source: 'on_device', cloudBytes: 0 };
    });
    const { c } = await setup(engine);
    const reading = c.actions.extract('Maria (78) uses an oxygen concentrator; gas smell.');
    await vi.waitFor(() => expect(c.state.extraction.value.status).toBe('running'));
    return { c, engine, reading, finish: () => finish() };
  }

  it('Assess clears the form: the read that finishes after it puts no chips back, and still counts in the ledger', async () => {
    const { c, reading, finish } = await slowRead();
    const ran = c.state.receipts.value.length;
    c.actions.clearExtraction();
    finish();
    await reading;
    expect(c.state.extraction.value).toEqual({ status: 'idle' });
    expect(c.state.receipts.value.length).toBe(ran + 1);
  });

  it('a newer note wins over an older read that finishes last', async () => {
    const { c, reading, finish } = await slowRead();
    await c.actions.extract('short');
    finish();
    await reading;
    expect(c.state.extraction.value).toEqual({ status: 'idle' });
  });

  it('with nothing newer, the read shows as before', async () => {
    const { c, reading, finish } = await slowRead();
    finish();
    await reading;
    expect(c.state.extraction.value.status).toBe('done');
  });
});
