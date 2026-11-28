import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAI, GoogleAIBackend, type AI } from 'firebase/ai';
import { FirebaseEngine } from '../../src/ai/firebaseEngine';
import { DEFAULT_POLICY } from '../../src/ai/policy';
import { runTask } from '../../src/ai/runner';
import { diagnose } from '../../src/ai/failures';
import { EXTRACT, SECOND_OPINION, SITREP, TRIAGE, sitrepText, triageText } from '../../src/ai/tasks';
import { TRIAGE_SCHEMA } from '../../src/ai/schemas';
import { estimateCloudBytes, type EngineRequest } from '../../src/ai/engine';
import { buildSitrepPayload } from '../../src/data/stats';
import { seedSnapshot } from '../../src/demo/seed';
import type { RouteContext } from '../../src/ai/types';
import { installFakeLanguageModel, interceptCloud, uninstallFakeLanguageModel } from './fakeChrome';
import { createController } from '../../src/app/controller';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { effect } from '@preact/signals';

/**
 * These tests run the real Firebase AI Logic browser SDK (firebase/ai, browser build).
 * Only the two edges are simulated: Chrome's on-device model and the Gemini HTTP endpoint.
 */

const TRIAGE_JSON = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['standing_water', 'downed_power_lines'],
  needs: ['power_dependent_medical'],
  waterLineInches: 30,
  occupants: 2,
  summary: 'Water about 30 inches in the living room; a resident relies on an oxygen concentrator.',
  confidence: 'high',
  personalNames: ['Rosa'],
});

// 1x1 transparent PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const win = globalThis as unknown as Record<string, unknown>;
const realFetch = globalThis.fetch;
let app: FirebaseApp;
let ai: AI;
let n = 0;

beforeAll(() => {
  // jsdom has no createImageBitmap; the SDK uses it to hand photos to the on-device model.
  win.createImageBitmap = async (blob: Blob) => ({ __bitmap: true, size: blob.size });
});

beforeEach(() => {
  app = initializeApp({ apiKey: 'test-api-key', projectId: 'demo-lantern', appId: '1:123:web:abc' }, `test-${n++}`);
  ai = getAI(app, { backend: new GoogleAIBackend() });
});

afterEach(async () => {
  uninstallFakeLanguageModel(win);
  globalThis.fetch = realFetch;
  await deleteApp(app);
});

function triageReq(mode: EngineRequest['mode']): EngineRequest {
  return {
    task: 'triage',
    mode,
    system: TRIAGE.system,
    schema: TRIAGE.schema,
    text: triageText('Rosa (81) on oxygen, power out, water to the couch', 'Elm St', 1),
    images: [{ mimeType: 'image/png', base64: PNG }],
    cloudModel: 'gemini-3.5-flash-lite',
  };
}

function ctx(over: Partial<RouteContext> = {}): RouteContext {
  return { online: true, device: 'available', photoConsent: 'unknown', override: 'auto', cloudCallsUsed: 0, policy: DEFAULT_POLICY, ...over };
}

describe('FirebaseEngine on the real Firebase AI Logic SDK', () => {
  it('PREFER_ON_DEVICE runs on Gemini Nano with our system prompt, image and JSON schema — nothing leaves the device', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    const cloud = interceptCloud(realFetch, () => ({ text: 'should not be called' }));
    globalThis.fetch = cloud.fetch;

    const res = await new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite').generate(triageReq('prefer_on_device'));

    expect(res.source).toBe('on_device');
    expect(res.cloudBytes).toBe(0);
    expect(JSON.parse(res.text).damageLevel).toBe('major');
    expect(cloud.calls).toHaveLength(0);

    // The SDK created a session with our system prompt (initialPrompts) and multimodal inputs...
    const create = lm.createCalls.at(-1)!;
    expect(create.initialPrompts).toEqual([{ role: 'system', content: [{ type: 'text', value: TRIAGE.system }] }]);
    expect(create.expectedInputs).toEqual([{ type: 'text', languages: ['en'] }, { type: 'image' }]);
    // ...and prompted with our JSON Schema as the response constraint, the photo as an image bitmap.
    const call = lm.promptCalls.at(-1)!;
    expect(call.options).toEqual({ responseConstraint: TRIAGE_SCHEMA });
    const content = (call.contents as { role: string; content: { type: string; value: unknown }[] }[])[0];
    expect(content.role).toBe('user');
    expect(content.content.map((c) => c.type)).toEqual(['image', 'text']);
    expect((content.content[0].value as { __bitmap: boolean }).__bitmap).toBe(true);
  });

  it('PREFER_ON_DEVICE falls back to the cloud when this browser has no built-in model', async () => {
    const cloud = interceptCloud(realFetch, () => ({ text: TRIAGE_JSON }));
    globalThis.fetch = cloud.fetch;

    const res = await new FirebaseEngine(ai, () => 'x').generate(triageReq('prefer_on_device'));

    expect(res.source).toBe('in_cloud');
    expect(cloud.calls).toHaveLength(1);
    // The receipt counts this fallback's body to the byte (a PNG photo, the schema, the note).
    expect(res.cloudBytes).toBe(new TextEncoder().encode(cloud.calls[0].raw).length);
    const { url, body } = cloud.calls[0];
    expect(url).toContain('/models/gemini-3.5-flash-lite:generateContent');
    expect(body.systemInstruction).toBeDefined();
    expect(JSON.stringify(body.systemInstruction)).toContain('FEMA');
    expect(body.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseJsonSchema: TRIAGE_SCHEMA });
    const parts = (body.contents as { parts: Record<string, unknown>[] }[])[0].parts;
    expect(parts[0]).toEqual({ inlineData: { mimeType: 'image/png', data: PNG } });
  });

  it('PREFER_ON_DEVICE uses the cloud while the model is still downloading', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'downloading';
    const cloud = interceptCloud(realFetch, () => ({ text: TRIAGE_JSON }));
    globalThis.fetch = cloud.fetch;
    const res = await new FirebaseEngine(ai, () => 'x').generate(triageReq('prefer_on_device'));
    expect(res.source).toBe('in_cloud');
    expect(lm.promptCalls).toHaveLength(0);
  });

  it('ONLY_ON_DEVICE never touches the network, even if the model is unavailable (it throws instead)', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'unavailable';
    const cloud = interceptCloud(realFetch, () => ({ text: TRIAGE_JSON }));
    globalThis.fetch = cloud.fetch;
    await expect(new FirebaseEngine(ai, () => 'x').generate(triageReq('only_on_device'))).rejects.toMatchObject({ code: 'api-not-enabled' });
    expect(cloud.calls).toHaveLength(0);
  });

  it('ONLY_IN_CLOUD skips the device even when Nano is ready', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    const cloud = interceptCloud(realFetch, () => ({ text: TRIAGE_JSON }));
    globalThis.fetch = cloud.fetch;
    const res = await new FirebaseEngine(ai, () => 'x').generate(triageReq('only_in_cloud'));
    expect(res.source).toBe('in_cloud');
    expect(lm.promptCalls).toHaveLength(0);
  });

  it('PREFER_IN_CLOUD falls back to Gemini Nano when the network is down (SDK built-in fallback)', async () => {
    installFakeLanguageModel(win, () => '## Situation\nDrafted on-device.');
    const cloud = interceptCloud(realFetch, () => 'network-down');
    globalThis.fetch = cloud.fetch;
    const res = await new FirebaseEngine(ai, () => 'x').generate({
      task: 'sitrep',
      mode: 'prefer_in_cloud',
      system: SITREP.system,
      text: 'Incident: test',
      images: [],
      cloudModel: 'gemini-3.5-flash-lite',
    });
    expect(cloud.calls).toHaveLength(1);
    expect(res.source).toBe('on_device');
    expect(res.text).toContain('Drafted on-device');
  });

  it('streams a cloud situation report and reports in_cloud', async () => {
    const report = '## Situation\n12 structures assessed. ## Priority actions\n1. R01 — person trapped.';
    const cloud = interceptCloud(realFetch, () => ({ text: report }));
    globalThis.fetch = cloud.fetch;
    const seen: string[] = [];
    const res = await new FirebaseEngine(ai, () => 'x').generate({
      task: 'sitrep',
      mode: 'prefer_in_cloud',
      system: SITREP.system,
      text: 'Incident: test',
      images: [],
      cloudModel: 'gemini-3.5-flash-lite',
      onText: (t) => seen.push(t),
    });
    expect(cloud.calls[0].url).toContain(':streamGenerateContent');
    expect(res.source).toBe('in_cloud');
    expect(res.text).toBe(report);
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.at(-1)).toBe(report);
  });

  it('streams on-device too', async () => {
    installFakeLanguageModel(win, () => '## Situation\nOffline draft from 3 reports.');
    globalThis.fetch = interceptCloud(realFetch, () => 'network-down').fetch;
    const seen: string[] = [];
    const res = await new FirebaseEngine(ai, () => 'x').generate({
      task: 'sitrep',
      mode: 'only_on_device',
      system: SITREP.system,
      text: 'Incident: test',
      images: [],
      cloudModel: 'x',
      onText: (t) => seen.push(t),
    });
    expect(res.source).toBe('on_device');
    expect(seen.at(-1)).toBe('## Situation\nOffline draft from 3 reports.');
  });

  it('initializeDevice downloads Gemini Nano through the SDK and reports progress', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'downloadable';
    lm.downloadSteps = [0.1, 0.5, 1];
    const progress: number[] = [];
    const engine = new FirebaseEngine(ai, () => 'x');
    await engine.initializeDevice((p) => progress.push(p));
    expect(progress).toEqual([0.1, 0.5, 1]);
    expect(await engine.deviceAvailability()).toBe('available');
  });

  it('end to end: runner + real SDK — device crash falls back to cloud only because consent was given', async () => {
    installFakeLanguageModel(win, () => {
      const e = new Error('The model execution failed.');
      e.name = 'UnknownError';
      throw e;
    });
    const cloud = interceptCloud(realFetch, () => ({ text: TRIAGE_JSON }));
    globalThis.fetch = cloud.fetch;
    const engine = new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite');
    const build = () => ({ text: triageText('note', 'Elm St', 1), images: [{ mimeType: 'image/png' as const, base64: PNG }] });

    const noConsent = await runTask(engine, { spec: TRIAGE, meta: { kind: 'triage', photos: 1 }, ctx: ctx(), cloudModel: 'gemini-3.5-flash-lite', build });
    // Saved for an automatic retry; the photo stays on the device.
    expect(noConsent).toMatchObject({ status: 'defer', cause: 'device_busy', transient: true });
    expect(cloud.calls).toHaveLength(0);

    const withConsent = await runTask(engine, {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 1 },
      ctx: ctx({ photoConsent: 'granted' }),
      cloudModel: 'gemini-3.5-flash-lite',
      build,
    });
    expect(withConsent.status).toBe('done');
    expect(withConsent.source).toBe('in_cloud');
    expect(withConsent.receipt.attempts.map((a) => [a.mode, a.ok])).toEqual([
      ['prefer_on_device', false],
      ['only_in_cloud', true],
    ]);
    expect(cloud.calls).toHaveLength(1);
  });
});

describe('cloud first (a situation report with Gemini Nano ready), through the real SDK', () => {
  const NANO = '## Situation\nDrafted on this device.';
  const sitrep = (engine: FirebaseEngine, onText: (t: string) => void = () => {}) =>
    runTask(engine, {
      spec: SITREP,
      meta: { kind: 'sitrep', photos: 0, items: 3 },
      ctx: ctx({ device: 'available' }),
      cloudModel: 'gemini-3.5-flash-lite',
      build: () => ({ text: 'Incident: test', images: [] }),
      onText,
      cloudTimeoutMs: 100,
    });

  it("why not the SDK's PREFER_IN_CLOUD: a timeout isn't handed to Gemini Nano, and a failed cloud leg leaves no trace", async () => {
    const lm = installFakeLanguageModel(win, () => NANO);
    const req = { task: 'sitrep' as const, mode: 'prefer_in_cloud' as const, system: SITREP.system, text: 'Incident: test', images: [], cloudModel: 'gemini-3.5-flash-lite' };
    globalThis.fetch = interceptCloud(realFetch, () => 'hang').fetch;
    const timedOut = await new FirebaseEngine(ai, () => 'x').generate({ ...req, timeoutMs: 50 }).catch((e: Error) => e);
    expect(timedOut).toMatchObject({ name: 'AbortError', message: 'Timeout has expired.' });
    expect(lm.promptCalls).toHaveLength(0);

    // A 503 reached the server, but what comes back says only "on device".
    const cloud = interceptCloud(realFetch, () => ({ status: 503, message: 'The model is overloaded.' }));
    globalThis.fetch = cloud.fetch;
    const res = await new FirebaseEngine(ai, () => 'x').generate(req);
    expect(cloud.calls).toHaveLength(1);
    expect(res).toMatchObject({ source: 'on_device', cloudBytes: 0 });

    // A stream that breaks partway is past the SDK's fallback: thrown as is, Gemini Nano never asked.
    globalThis.fetch = interceptCloud(realFetch, () => ({ stallAfter: '## Situation\nFrom the cl', drop: true })).fetch;
    const prompts = lm.promptCalls.length;
    const broken = await new FirebaseEngine(ai, () => 'x').generate({ ...req, onText: () => {} }).catch((e: Error) => e);
    expect(broken).toMatchObject({ name: 'TypeError', message: 'network error' });
    expect(lm.promptCalls).toHaveLength(prompts);
  });

  it('Lantern runs it as ONLY_IN_CLOUD, then ONLY_ON_DEVICE: a 503 is in the receipt and the ledger, and Gemini Nano writes the report', async () => {
    installFakeLanguageModel(win, () => NANO);
    const cloud = interceptCloud(realFetch, () => ({ status: 503, message: 'The model is overloaded.' }));
    globalThis.fetch = cloud.fetch;
    const res = await sitrep(new FirebaseEngine(ai, () => 'x'));
    expect(res).toMatchObject({ status: 'done', source: 'on_device', value: NANO });
    expect(res.receipt.attempts.map((a) => [a.mode, a.ok, a.cause])).toEqual([
      ['only_in_cloud', false, 'cloud_server'],
      ['only_on_device', true, undefined],
    ]);
    expect(res.receipt.attempts[0].cloudBytes).toBeGreaterThan(0);
    expect(cloud.calls).toHaveLength(1);
  });

  it('a cloud stream that stalls is cancelled and Gemini Nano writes the report, not starting from the partial text', async () => {
    installFakeLanguageModel(win, () => NANO);
    const cloud = interceptCloud(realFetch, () => ({ stallAfter: '## Situation\nFrom the cl' }));
    globalThis.fetch = cloud.fetch;
    const seen: string[] = [];
    const res = await sitrep(new FirebaseEngine(ai, () => 'x'), (t) => seen.push(t));
    expect(seen[0]).toBe('## Situation\nFrom the cl');
    expect(seen.at(-1)).toBe(NANO);
    expect(res).toMatchObject({ status: 'done', source: 'on_device', value: NANO });
    expect(res.receipt.attempts.map((a) => [a.mode, a.ok, a.cause])).toEqual([
      ['only_in_cloud', false, 'cloud_timeout'],
      ['only_on_device', true, undefined],
    ]);
    expect(cloud.calls[0].signal?.aborted).toBe(true);
  });

  it('a cloud stream that breaks partway falls back to Gemini Nano too', async () => {
    installFakeLanguageModel(win, () => NANO);
    globalThis.fetch = interceptCloud(realFetch, () => ({ stallAfter: '## Situation\nFrom the cl', drop: true })).fetch;
    const res = await sitrep(new FirebaseEngine(ai, () => 'x'));
    expect(res).toMatchObject({ status: 'done', source: 'on_device', value: NANO });
    expect(res.receipt.attempts.map((a) => [a.mode, a.ok])).toEqual([
      ['only_in_cloud', false],
      ['only_on_device', true],
    ]);
  });

  it('the cloud fails and Gemini Nano crashes: one try on the device, then the error', async () => {
    const lm = installFakeLanguageModel(win, () => {
      const e = new Error('The model execution failed.');
      e.name = 'UnknownError';
      throw e;
    });
    globalThis.fetch = interceptCloud(realFetch, () => ({ status: 503, message: 'The model is overloaded.' })).fetch;
    const res = await sitrep(new FirebaseEngine(ai, () => 'x'));
    expect(res).toMatchObject({ status: 'failed', cause: 'device_busy' });
    expect(res.receipt.attempts.map((a) => a.mode)).toEqual(['only_in_cloud', 'only_on_device']);
    expect(lm.promptCalls).toHaveLength(1);
  });
});

describe('an input too large for Gemini Nano, through the real SDK', () => {
  // The error failures.ts recognises for an over-long on-device prompt (a DOMException named
  // QuotaExceededError). The SDK's Chrome adapter passes the prompt to the session unchecked, so
  // this checks the name survives the SDK and FirebaseEngine on each path, not what Chrome throws.
  const tooLarge = () => new DOMException('The input is too large.', 'QuotaExceededError');
  const images = (call: { contents: unknown }) => JSON.stringify(call.contents).split('"type":"image"').length - 1;
  const sitrepReq = (): EngineRequest => ({ task: 'sitrep', mode: 'only_on_device', system: SITREP.system, text: 'Incident: test', images: [], cloudModel: 'x', onText: () => {} });

  it('a prompt the session refuses is read as too large, on the device only, with no cloud call', async () => {
    installFakeLanguageModel(win, () => {
      throw tooLarge();
    });
    const cloud = interceptCloud(realFetch, () => ({ text: TRIAGE_JSON }));
    globalThis.fetch = cloud.fetch;
    const err = await new FirebaseEngine(ai, () => 'x').generate(triageReq('only_on_device')).catch((e: unknown) => e);
    expect(diagnose(err, 'only_on_device', false)).toMatchObject({ kind: 'quota', cause: 'device_too_large' });
    expect(cloud.calls).toHaveLength(0);
  });

  it('runner + real SDK: two photos refused, the retry with one photo answers on the device', async () => {
    const lm = installFakeLanguageModel(win, (call) => {
      if (images(call) > 1) throw tooLarge();
      return TRIAGE_JSON;
    });
    const cloud = interceptCloud(realFetch, () => ({ text: TRIAGE_JSON }));
    globalThis.fetch = cloud.fetch;
    const two = [{ mimeType: 'image/png' as const, base64: PNG }, { mimeType: 'image/png' as const, base64: PNG }];
    const res = await runTask(new FirebaseEngine(ai, () => 'x'), {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 2 },
      ctx: ctx({ online: false }),
      cloudModel: 'gemini-3.5-flash-lite',
      build: (budget) => ({ text: triageText('note', 'Elm St', 2), images: two.slice(0, budget?.maxImages ?? 2) }),
    });
    expect(res).toMatchObject({ status: 'done', source: 'on_device' });
    expect(lm.promptCalls.map(images)).toEqual([2, 1]);
    expect(res.receipt.attempts[1].reason).toMatch(/Input too large/);
    expect(cloud.calls).toHaveLength(0);
  });

  it('a streamed reply refused at the call or partway through is read as too large too', async () => {
    globalThis.fetch = interceptCloud(realFetch, () => 'network-down').fetch;
    installFakeLanguageModel(win, () => {
      throw tooLarge();
    });
    const atCall = await new FirebaseEngine(ai, () => 'x').generate(sitrepReq()).catch((e: unknown) => e);
    expect(diagnose(atCall, 'only_on_device', false)).toMatchObject({ kind: 'quota', cause: 'device_too_large' });

    const lm = installFakeLanguageModel(win, () => '## Situation\nOffline draft from 3 reports.');
    lm.streamError = tooLarge();
    const midway = await new FirebaseEngine(ai, () => 'x').generate(sitrepReq()).catch((e: unknown) => e);
    expect(diagnose(midway, 'only_on_device', false)).toMatchObject({ kind: 'quota', cause: 'device_too_large' });
  });
});

describe('Spanish notes on the real SDK', () => {
  const esReq = (mode: EngineRequest['mode']): EngineRequest => ({
    ...triageReq(mode),
    text: triageText('Doña Rosa (81) usa oxígeno y no hay luz; agua hasta el sofá', 'Calle Olmo', 1),
    inputLanguage: 'es',
    cloud: TRIAGE.cloudEs, // as runTask sends a Spanish note (run 112)
  });

  it('declares Spanish input to Chrome and runs on-device when the device takes Spanish', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    const cloud = interceptCloud(realFetch, () => ({ text: 'should not be called' }));
    globalThis.fetch = cloud.fetch;

    const res = await new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite').generate(esReq('prefer_on_device'));

    expect(res.source).toBe('on_device');
    expect(cloud.calls).toHaveLength(0);
    const asked = lm.availabilityCalls[0] as { expectedInputs: { type: string; languages?: string[] }[] };
    expect(asked.expectedInputs).toEqual([{ type: 'text', languages: ['en', 'es'] }, { type: 'image' }]);
    expect((lm.createCalls[0] as { expectedInputs: unknown }).expectedInputs).toEqual(asked.expectedInputs);
    // Run 112: the note's English is the cloud side's alone; the device gets the plain prompt and schema.
    expect(JSON.stringify([lm.createCalls, lm.promptCalls])).not.toContain('noteEnglish');
  });

  it("why the app probes first: if the device can't take Spanish, PREFER_ON_DEVICE silently uses the cloud", async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'unavailable';
    const cloud = interceptCloud(realFetch, () => ({ text: TRIAGE_JSON }));
    globalThis.fetch = cloud.fetch;

    const res = await new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite').generate(esReq('prefer_on_device'));

    // The SDK falls back to the cloud with the photo. Lantern's router never lets that happen
    // without consent: it probes with the same Spanish options and asks first (tests/unit/spanish.test.ts).
    expect(res.source).toBe('in_cloud');
    expect(cloud.calls).toHaveLength(1);
    expect(JSON.stringify(cloud.calls[0].body)).toContain('inlineData');
    // Run 112: the cloud side asks for the note in English too, in its instruction and its schema.
    const body = cloud.calls[0].body as { systemInstruction: unknown; generationConfig: { responseJsonSchema: { properties: object } } };
    expect(JSON.stringify(body.systemInstruction)).toContain('- noteEnglish: the field note translated into plain English');
    expect(body.generationConfig.responseJsonSchema.properties).toHaveProperty('noteEnglish');
  });
});

describe('Cloud failures through the real SDK, as volunteers and owners see them', () => {
  const cloudOnly = () => ctx({ device: 'unsupported', photoConsent: 'granted' });
  const run = (engine: FirebaseEngine, c = cloudOnly()) =>
    runTask(engine, {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 1 },
      ctx: c,
      cloudModel: 'gemini-3.5-flash-lite',
      build: () => ({ text: triageText('note', 'Elm St', 1), images: [{ mimeType: 'image/png' as const, base64: PNG }] }),
    });

  it('429 RESOURCE_EXHAUSTED with RetryInfo: saved, temporary, wait 21 s — and no URL in what people see', async () => {
    const cloud = interceptCloud(realFetch, () => ({
      status: 429,
      statusText: 'Too Many Requests',
      message: 'Resource has been exhausted (e.g. check quota).',
      details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '21s' }],
    }));
    globalThis.fetch = cloud.fetch;
    const res = await run(new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite'));
    expect(res).toMatchObject({ status: 'defer', cause: 'cloud_rate_limit', transient: true, retryAfterMs: 21_000 });
    expect(res.error).toBe('The cloud AI is busy (too many requests right now).');
    expect(res.detail).toMatch(/^\[429 Too Many Requests\] Resource has been exhausted/);
    expect(JSON.stringify(res.receipt)).not.toMatch(/googleapis\.com\/v1beta|projects\/demo-lantern/);
  });

  it('401 from App Check: the owner gets the fix', async () => {
    globalThis.fetch = interceptCloud(realFetch, () => ({ status: 401, message: 'Firebase App Check token is invalid.' })).fetch;
    const res = await run(new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite'));
    expect(res).toMatchObject({ status: 'defer', cause: 'cloud_app_check', transient: false });
  });

  it('a safety-blocked answer is named as such', async () => {
    globalThis.fetch = interceptCloud(realFetch, () => ({ json: { candidates: [], promptFeedback: { blockReason: 'SAFETY' } } })).fetch;
    const res = await run(new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite'));
    expect(res.cause).toBe('cloud_blocked');
    expect(res.receipt.attempts[0].error).toBe("The cloud model's safety filter declined to answer.");
  });

  it('a cloud that never answers is abandoned by the SDK timeout the runner sets', async () => {
    const cloud = interceptCloud(realFetch, () => 'hang');
    globalThis.fetch = cloud.fetch;
    const engine = new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite');
    const res = await engine
      .generate({ ...triageReq('only_in_cloud'), timeoutMs: 50 })
      .then(() => 'answered')
      .catch((e: Error) => e);
    // A DOMException (not an Error subclass in jsdom), which the runner reads as a slow cloud.
    expect(res).toMatchObject({ name: 'AbortError', message: 'Timeout has expired.' });
    expect(diagnose(res, 'only_in_cloud').cause).toBe('cloud_timeout');
  });
});

describe('a connection that says online and carries nothing (lie-fi), through the real SDK', () => {
  const sitrep = (engine: FirebaseEngine, c: RouteContext, onText: (t: string) => void) =>
    runTask(engine, {
      spec: SITREP,
      meta: { kind: 'sitrep', photos: 0, items: 3 },
      ctx: c,
      cloudModel: 'gemini-3.5-flash-lite',
      build: () => ({ text: 'Incident: test', images: [] }),
      onText,
      cloudTimeoutMs: 100,
    });

  it("the SDK's own timeout stops counting once the headers arrive, so a stalled body would wait forever", async () => {
    globalThis.fetch = interceptCloud(realFetch, () => ({ stallAfter: '{"candidates":[' })).fetch;
    const pending = new FirebaseEngine(ai, () => 'x').generate({ ...triageReq('only_in_cloud'), timeoutMs: 50 }).then(
      () => 'answered',
      () => 'failed',
    );
    const after = await Promise.race([pending, new Promise((r) => setTimeout(() => r('still waiting'), 400))]);
    expect(after).toBe('still waiting');
  });

  it('the runner gives up on a stalled body, cancels the request (photo upload included), and counts the photo as sent', async () => {
    const cloud = interceptCloud(realFetch, () => ({ stallAfter: '{"candidates":[' }));
    globalThis.fetch = cloud.fetch;
    const res = await runTask(new FirebaseEngine(ai, () => 'x'), {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 1 },
      ctx: ctx({ device: 'unsupported', photoConsent: 'granted' }),
      cloudModel: 'gemini-3.5-flash-lite',
      build: () => ({ text: triageText('note', 'Elm St', 1), images: [{ mimeType: 'image/png' as const, base64: PNG }] }),
      cloudTimeoutMs: 100,
    });
    expect(res).toMatchObject({ status: 'defer', cause: 'cloud_timeout', transient: true, error: 'The cloud AI took too long to answer.' });
    expect(cloud.calls).toHaveLength(1);
    expect(cloud.calls[0].signal?.aborted).toBe(true);
    // It may have arrived: the ledger over-reports rather than hides what left.
    expect(res.receipt.attempts[0]).toMatchObject({ ok: false, photosSentToCloud: 1 });
    expect(res.receipt.attempts[0].cloudBytes).toBeGreaterThan(0);
  });

  it('a streamed situation report that stops partway ends, cancelled, and its partial text is not the answer', async () => {
    const cloud = interceptCloud(realFetch, () => ({ stallAfter: '## Situation' }));
    globalThis.fetch = cloud.fetch;
    const seen: string[] = [];
    const res = await sitrep(new FirebaseEngine(ai, () => 'x'), ctx({ device: 'unsupported' }), (t) => seen.push(t));
    expect(seen).toEqual(['## Situation']);
    expect(res).toMatchObject({ status: 'failed', cause: 'cloud_timeout' });
    expect(res.value).toBeUndefined();
    expect(cloud.calls[0].signal?.aborted).toBe(true);
  });
});

describe('a download Chrome refuses at once, through the real SDK', () => {
  // Firebase AI Logic 3.1.0 starts Chrome's create() without waiting, and the promise's own .finally
  // clears it before initializeDeviceModel awaits it: a create() that rejects in the same tick is
  // lost (the SDK's call resolves; the rejection is unhandled). What these assert holds whatever
  // Chrome's timing: a call that resolves without a ready model is a refusal.
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
  });
  const gesture = () => new DOMException('Requires a user gesture when availability is "downloading" or "downloadable".', 'NotAllowedError');
  const settle = () => new Promise((r) => setTimeout(r, 50));

  for (const state of ['downloadable', 'downloading'] as const) {
    it(`a refusal that comes at once rejects, with the model still ${state} (the SDK alone resolves)`, async () => {
      const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
      lm.availabilityValue = state;
      lm.create = async () => {
        throw gesture();
      };
      const engine = new FirebaseEngine(ai, () => 'x');
      const err = await engine.initializeDevice(() => {}).then(
        () => null,
        (e: Error) => e,
      );
      // Still to download: Chrome didn't start it. Downloading: Chrome is, Lantern just can't follow.
      expect(err?.name).toBe(state === 'downloadable' ? 'DownloadNotStartedError' : 'DownloadNotFollowedError');
      expect(diagnose(err, 'only_on_device').cause).toBe(state === 'downloadable' ? 'device_not_started' : 'device_not_followed');
      await settle();
      // The error the SDK loses is Chrome's, and only that one.
      expect(unhandled.map((e) => (e as Error).name)).toEqual(['NotAllowedError']);
    });
  }

  it("a refusal that comes later still arrives as Chrome's own error", async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'downloadable';
    lm.create = async () => {
      await new Promise((r) => setTimeout(r, 10));
      throw new DOMException('Not enough disk space.', 'OperationError');
    };
    const engine = new FirebaseEngine(ai, () => 'x');
    await expect(engine.initializeDevice(() => {})).rejects.toMatchObject({ name: 'OperationError' });
    await settle();
    expect(unhandled).toEqual([]);
  });

  it("controller + real SDK: following Chrome's own download tries once, quietly, not on every check", async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'downloading';
    let creates = 0;
    lm.create = async () => {
      if (++creates >= 20) lm.availabilityValue = 'available'; // on the old engine: ends the loop, so the test fails instead of hanging
      throw gesture();
    };
    const c = createController({ engine: new FirebaseEngine(ai, () => 'x'), repo: new MemoryRepo(), evidence: new MemoryEvidenceStore() });
    await c.actions.refreshDevice();
    await new Promise((r) => setTimeout(r, 200));
    await c.actions.refreshDevice();
    await settle();
    expect(creates).toBe(1);
    expect(c.state.device.value).toBe('downloading');
    expect(c.state.downloadError.value).toBeNull(); // quiet: nobody pressed anything
  });

  it('controller + real SDK: a Download press that Chrome refuses at once says so and what to do', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'downloadable';
    lm.create = async () => {
      throw gesture();
    };
    const c = createController({ engine: new FirebaseEngine(ai, () => 'x'), repo: new MemoryRepo(), evidence: new MemoryEvidenceStore() });
    await c.actions.refreshDevice();
    await c.actions.enableOnDevice();
    expect(c.state.downloadError.value).toBe("Chrome didn't start the Gemini Nano download. Try again. If it still doesn't start, chrome://on-device-internals shows why.");
    expect(c.state.downloadErrorDetail.value).toMatch(/initializeDeviceModel resolved with the model downloadable/);
    expect(c.state.device.value).toBe('downloadable');
    await settle();
  });

  it("controller + real SDK: a healthy download Chrome is already running is followed to the end, with no refusal", async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'downloading';
    let creates = 0;
    lm.create = async (options: Record<string, unknown> = {}) => {
      creates++;
      const listeners: ((e: { loaded: number }) => void)[] = [];
      (options.monitor as ((m: unknown) => void) | undefined)?.({ addEventListener: (_t: string, l: (e: { loaded: number }) => void) => listeners.push(l) });
      for (const loaded of [0.4, 0.7, 1]) {
        await new Promise((r) => setTimeout(r, 5));
        listeners.forEach((l) => l({ loaded }));
      }
      lm.availabilityValue = 'available'; // Chrome's create() resolves once the model is ready
      return { prompt: async () => TRIAGE_JSON, destroy() {} };
    };
    const c = createController({ engine: new FirebaseEngine(ai, () => 'x'), repo: new MemoryRepo(), evidence: new MemoryEvidenceStore() });
    const seen: number[] = [];
    const stop = effect(() => {
      const p = c.state.downloadProgress.value;
      if (p !== null) seen.push(p);
    });
    await c.actions.refreshDevice();
    await vi.waitFor(() => expect(c.state.device.value).toBe('available'));
    stop();
    expect(creates).toBe(1);
    expect(seen).toEqual(expect.arrayContaining([0.4, 0.7, 1]));
    expect(c.state.downloadError.value).toBeNull();
    expect(c.state.downloadProgress.value).toBeNull();
    await settle();
    expect(unhandled).toEqual([]);
  });

  it('controller + real SDK: a press refused at once, with Chrome then downloading, keeps its words: no quiet follow wipes them', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'downloadable';
    let creates = 0;
    lm.create = async () => {
      creates++;
      lm.availabilityValue = 'downloading'; // Chrome starts its own download, but refuses this page at once
      throw gesture();
    };
    const c = createController({ engine: new FirebaseEngine(ai, () => 'x'), repo: new MemoryRepo(), evidence: new MemoryEvidenceStore() });
    await c.actions.refreshDevice();
    await c.actions.enableOnDevice(); // the press
    await settle();
    expect(creates).toBe(1);
    expect(c.state.device.value).toBe('downloading');
    expect(c.state.downloadError.value).toMatch(/^Chrome is downloading Gemini Nano, but didn't let Lantern follow the download\./);
    await settle();
  });

  it('controller + real SDK: a press whose download fails later while Chrome keeps downloading is followed again, once, to the end', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'downloadable';
    let creates = 0;
    lm.create = async (options: Record<string, unknown> = {}) => {
      const n = ++creates;
      const listeners: ((e: { loaded: number }) => void)[] = [];
      (options.monitor as ((m: unknown) => void) | undefined)?.({ addEventListener: (_t: string, l: (e: { loaded: number }) => void) => listeners.push(l) });
      lm.availabilityValue = 'downloading';
      await new Promise((r) => setTimeout(r, 5));
      if (n === 1) {
        listeners.forEach((l) => l({ loaded: 0.3 }));
        await new Promise((r) => setTimeout(r, 5));
        // This page's request fails (a network drop, say); Chrome goes on downloading.
        throw new DOMException('The download was interrupted.', 'OperationError');
      }
      for (const loaded of [0.6, 1]) listeners.forEach((l) => l({ loaded }));
      lm.availabilityValue = 'available';
      return { prompt: async () => TRIAGE_JSON, destroy() {} };
    };
    const c = createController({ engine: new FirebaseEngine(ai, () => 'x'), repo: new MemoryRepo(), evidence: new MemoryEvidenceStore() });
    await c.actions.refreshDevice();
    await c.actions.enableOnDevice(); // the press
    await vi.waitFor(() => expect(c.state.device.value).toBe('available'));
    expect(creates).toBe(2);
    expect(c.state.downloadError.value).toBeNull();
    await settle();
    expect(unhandled).toEqual([]);
  });

  it('controller + real SDK: a press Chrome refuses while it downloads by itself says Chrome is downloading, keeps saying it, and clears once the model is ready', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    lm.availabilityValue = 'downloading';
    let creates = 0;
    lm.create = async () => {
      creates++;
      throw gesture();
    };
    const c = createController({ engine: new FirebaseEngine(ai, () => 'x'), repo: new MemoryRepo(), evidence: new MemoryEvidenceStore() });
    await c.actions.refreshDevice(); // the quiet follow on load, refused
    await settle();
    expect(creates).toBe(1);
    expect(c.state.downloadError.value).toBeNull();
    await c.actions.enableOnDevice(); // Continue setup
    const words = "Chrome is downloading Gemini Nano, but didn't let Lantern follow the download. Lantern checks every few seconds and switches to it once it is ready; chrome://on-device-internals shows the download.";
    expect(c.state.downloadError.value).toBe(words);
    expect(c.state.downloadErrorDetail.value).toMatch(/resolved with the model downloading/);
    // The checks while Chrome downloads (the boot polls every 3 s) don't start another follow,
    // which would also wipe the words.
    await c.actions.refreshDevice();
    await settle();
    expect(creates).toBe(2);
    expect(c.state.downloadError.value).toBe(words);
    // Chrome finishes on its own: the refusal is no longer true.
    lm.availabilityValue = 'available';
    await c.actions.refreshDevice();
    expect(c.state.device.value).toBe('available');
    expect(c.state.downloadError.value).toBeNull();
    expect(c.state.downloadErrorDetail.value).toBeNull();
    await settle();
  });
});

describe('two calls on the same on-device model at once, through the real SDK', () => {
  // The SDK keeps one Chrome session per model and destroys the one before when it makes a new one;
  // the fake's destroy() stops a prompt still running, as MDN and the explainer say Chrome's does (a
  // web search's summary). What these assert holds whatever Chrome does: no session of Lantern's is
  // destroyed between its prompt and its answer.
  const slowFirst = (lm: ReturnType<typeof installFakeLanguageModel>, first: () => Promise<void>, rest?: () => Promise<void>) => {
    let n = 0;
    lm.hold = () => (n++ === 0 ? first() : rest?.());
  };
  const runTriage = (engine: FirebaseEngine, note: string, over: Partial<RouteContext> = {}) =>
    runTask(engine, {
      spec: TRIAGE,
      meta: { kind: 'triage', photos: 1 },
      ctx: ctx(over),
      cloudModel: 'gemini-3.5-flash-lite',
      build: () => ({ text: triageText(note, 'Elm St', 1), images: [{ mimeType: 'image/png' as const, base64: PNG }] }),
    });
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  it('a new Assess while a saved report is assessed on the device: the first answers, then the second runs', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    const cloud = interceptCloud(realFetch, () => ({ text: 'unused' }));
    globalThis.fetch = cloud.fetch;
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    slowFirst(lm, () => gate);
    const engine = new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite');

    const background = runTriage(engine, 'saved earlier');
    await vi.waitFor(() => expect(lm.log).toEqual(['prompt s1']));
    const assess = runTriage(engine, 'a new report');
    await sleep(20);
    expect(lm.log).toEqual(['prompt s1']); // the new one waits; the first is left alone
    open();
    const [a, b] = await Promise.all([background, assess]);
    expect([a.status, a.source, b.status, b.source]).toEqual(['done', 'on_device', 'done', 'on_device']);
    expect(lm.log).toEqual(['prompt s1', 'answer s1', 'destroy s1', 'prompt s2', 'answer s2']);
    expect(cloud.calls).toHaveLength(0);
  });

  it("a run that never answers doesn't hold up the next: once the watchdog gives up on it, the next one runs", async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    globalThis.fetch = interceptCloud(realFetch, () => ({ text: 'unused' })).fetch;
    slowFirst(lm, () => new Promise<void>(() => {})); // a stuck GPU
    const engine = new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite');
    const quick = { policy: { ...DEFAULT_POLICY, deviceTimeoutS: 1 } };

    const stuck = runTriage(engine, 'saved earlier', quick);
    await vi.waitFor(() => expect(lm.log).toEqual(['prompt s1']));
    const next = runTriage(engine, 'a new report', quick);
    const [a, b] = await Promise.all([stuck, next]);
    expect(a.cause).toBe('device_timeout');
    expect([b.status, b.source]).toEqual(['done', 'on_device']);
  });

  it('a call stopped while it waits leaves without reaching the model, and the next one still runs', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    globalThis.fetch = interceptCloud(realFetch, () => ({ text: 'unused' })).fetch;
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    slowFirst(lm, () => gate);
    const engine = new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite');

    const first = engine.generate(triageReq('only_on_device'));
    await vi.waitFor(() => expect(lm.log).toEqual(['prompt s1']));
    const stop = new AbortController();
    const waiting = engine.generate({ ...triageReq('only_on_device'), signal: stop.signal });
    stop.abort(new DOMException('Stopped.', 'AbortError'));
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    open();
    expect((await first).source).toBe('on_device');
    expect(lm.createCalls).toHaveLength(1);
    expect((await engine.generate(triageReq('only_on_device'))).source).toBe('on_device');
    expect(lm.log).toEqual(['prompt s1', 'answer s1', 'destroy s1', 'prompt s2', 'answer s2']);
  });

  it('a first run that fails on the device frees the model: the one waiting behind it runs', async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    globalThis.fetch = interceptCloud(realFetch, () => ({ text: 'unused' })).fetch;
    let fail!: (e: unknown) => void;
    const gate = new Promise<void>((_, reject) => (fail = reject));
    slowFirst(lm, () => gate);
    const engine = new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite');

    const first = engine.generate(triageReq('only_on_device'));
    await vi.waitFor(() => expect(lm.log).toEqual(['prompt s1']));
    const second = engine.generate(triageReq('only_on_device'));
    await sleep(20);
    expect(lm.log).toEqual(['prompt s1']); // waiting its turn
    fail(new DOMException('The device ran out of memory.', 'UnknownError'));
    await expect(first).rejects.toBeTruthy();
    expect((await second).source).toBe('on_device');
    expect(lm.log.slice(-2)).toEqual(['prompt s2', 'answer s2']);
  });

  it("the device watchdog counts from when a call starts, not while it waits behind a slow first run", async () => {
    const lm = installFakeLanguageModel(win, () => TRIAGE_JSON);
    globalThis.fetch = interceptCloud(realFetch, () => ({ text: 'unused' })).fetch;
    slowFirst(lm, () => sleep(1500), () => sleep(1000));
    const engine = new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite');
    const watchdog2s = { policy: { ...DEFAULT_POLICY, deviceTimeoutS: 2 } };

    const background = runTriage(engine, 'saved earlier', watchdog2s);
    await vi.waitFor(() => expect(lm.log).toEqual(['prompt s1']));
    const assess = runTriage(engine, 'a new report', watchdog2s); // starts at 1.5 s, answers at 2.5 s
    const [a, b] = await Promise.all([background, assess]);
    expect([a.status, b.status, b.source]).toEqual(['done', 'done', 'on_device']);
  });
});

describe('what the receipt counts as sent is the body the real SDK sends', () => {
  const bytes = (s: string) => new TextEncoder().encode(s).length;
  // A photo the size Lantern sends (about 64 KB of base64), a note with quotes, newlines and accents.
  const photo = { mimeType: 'image/jpeg' as const, base64: 'Qk0'.repeat(21_800) };
  const note = 'Water about 2 ft in the living room. "Rosa" (81) says the stairs are out.\nSe ve daño en el techo; niños en casa.';
  const sitrep = (count: number): EngineRequest => ({
    task: 'sitrep',
    mode: 'only_in_cloud',
    system: SITREP.system,
    text: sitrepText(buildSitrepPayload('Riverside flood — Nov 18', seedSnapshot(0).reports.slice(0, count), 50, 0).text),
    images: [],
    cloudModel: 'gemini-3.5-flash',
  });
  const assess = (task: 'triage' | 'secondOpinion' | 'extract', images: (typeof photo)[]): EngineRequest => {
    const spec = task === 'triage' ? TRIAGE : task === 'secondOpinion' ? SECOND_OPINION : EXTRACT;
    return { task, mode: 'only_in_cloud', system: spec.system, schema: spec.schema, text: triageText(note, 'Elm St', images.length), images, cloudModel: 'gemini-3.5-flash-lite' };
  };
  const cases: [string, EngineRequest, boolean?][] = [
    ['a SITREP on 3 reports', sitrep(3)],
    ['a SITREP on 9 reports, streamed', sitrep(9), true],
    ['an assessment of the note only (photos held back)', assess('triage', [])],
    ['an assessment with two photos', assess('triage', [photo, photo])],
    ['a second opinion on the note only', assess('secondOpinion', [])],
    ['the note read into fields', assess('extract', [])],
  ];

  it.each(cases)('%s', async (_, req, streamed) => {
    const cloud = interceptCloud(realFetch, () => ({ text: req.schema ? TRIAGE_JSON : '## Situation\nOk.' }));
    globalThis.fetch = cloud.fetch;
    const res = await new FirebaseEngine(ai, () => 'x').generate(streamed ? { ...req, onText: () => {} } : req);
    expect(res.source).toBe('in_cloud');
    expect(cloud.calls).toHaveLength(1);
    expect(cloud.calls[0].url).toContain(streamed ? ':streamGenerateContent' : ':generateContent');
    if (!streamed) expect(cloud.calls[0].url).not.toContain(':streamGenerateContent');
    // To the byte (estimateCloudBytes' comment): an SDK update that changes the body fails here.
    expect(res.cloudBytes).toBe(estimateCloudBytes(req));
    expect(res.cloudBytes).toBe(bytes(cloud.calls[0].raw));
  });
});
