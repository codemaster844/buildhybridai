import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAI, GoogleAIBackend, type AI } from 'firebase/ai';
import { FirebaseEngine } from '../../src/ai/firebaseEngine';
import { probeDevice } from '../../src/ai/device';
import { EXTRACT, SITREP, TRIAGE, triageText } from '../../src/ai/tasks';
import { fakeRespond, installFakePromptApi, NOTES } from '../../e2e/fakeModel';
import { uninstallFakeLanguageModel } from './fakeChrome';

/**
 * The Playwright harness injects `installFakePromptApi` into the page as a serialized string. Run
 * the same serialized form here against the real Firebase AI Logic SDK, so the e2e suite's
 * simulated Gemini Nano is known to work with the SDK before anyone runs it in Chromium.
 */
const win = globalThis as unknown as Record<string, unknown>;
const realFetch = globalThis.fetch;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
let app: FirebaseApp;
let ai: AI;
let n = 0;

function inject(device: string) {
  // Exactly what Playwright's addInitScript(fn, arg) does: stringify the function and call it.
  const src = `(${installFakePromptApi.toString()})(${JSON.stringify({ device, latency: 0, respondSrc: fakeRespond.toString() })})`;
  new Function(src)();
  // jsdom: the SDK reads window.LanguageModel; mirror onto globalThis as in fakeChrome.ts.
  if (window !== (globalThis as unknown)) win.LanguageModel = (window as unknown as Record<string, unknown>).LanguageModel;
}

beforeAll(() => {
  win.createImageBitmap = async (blob: Blob) => ({ __bitmap: true, size: blob.size });
});
beforeEach(() => {
  app = initializeApp({ apiKey: 'k', projectId: 'demo-lantern', appId: '1:1:web:1' }, `harness-${n++}`);
  ai = getAI(app, { backend: new GoogleAIBackend() });
  globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
    if (String(u).startsWith('data:')) return realFetch(u, init); // the SDK decodes inline images this way
    throw new TypeError(`no network in this test: ${String(u)}`);
  }) as typeof fetch;
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  uninstallFakeLanguageModel(win);
  delete (window as unknown as Record<string, unknown>).__lanternE2E;
  await deleteApp(app);
});

describe('e2e simulated Gemini Nano works with the real SDK', () => {
  it('serves JSON triage and streamed SITREPs on-device', async () => {
    inject('available');
    const engine = new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite');
    expect(await probeDevice()).toBe('available');

    const tri = await engine.generate({
      task: 'triage',
      mode: 'only_on_device',
      system: TRIAGE.system,
      schema: TRIAGE.schema,
      text: triageText(NOTES.flood, 'Elm Street', 1),
      images: [{ mimeType: 'image/png', base64: PNG }],
      cloudModel: 'gemini-3.5-flash-lite',
    });
    expect(tri.source).toBe('on_device');
    expect(TRIAGE.parse(tri.text)).toMatchObject({ damageLevel: 'major', personalNames: ['Maria'] });

    const ex = await engine.generate({ task: 'extract', mode: 'only_on_device', system: EXTRACT.system, schema: EXTRACT.schema, text: NOTES.tree, images: [], cloudModel: 'x' });
    expect(EXTRACT.parse(ex.text).occupants).toBe(3);

    const seen: string[] = [];
    const sit = await engine.generate({
      task: 'sitrep',
      mode: 'only_on_device',
      system: SITREP.system,
      text: 'Incident: Riverside\nAssessed structures: 1 (awaiting AI: 0)\nBy damage level: Major: 1\n\nR01 | major | single_family | area: Elm Street | "x"',
      images: [],
      cloudModel: 'x',
      onText: (t) => seen.push(t),
    });
    expect(sit.source).toBe('on_device');
    expect(seen.length).toBeGreaterThan(3);
    expect(sit.text).toContain('## Priority actions (next 12 hours)');
  });

  it('downloads with progress after initializeDeviceModel', async () => {
    inject('downloadable');
    const engine = new FirebaseEngine(ai, () => 'gemini-3.5-flash-lite');
    expect(await probeDevice()).toBe('downloadable');
    const progress: number[] = [];
    await engine.initializeDevice((p) => progress.push(p));
    expect(progress.at(-1)).toBe(1);
    expect(await probeDevice()).toBe('available');
  });

  it('"unsupported" leaves no Prompt API at all', async () => {
    inject('unsupported');
    expect(await probeDevice()).toBe('unsupported');
  });
});
