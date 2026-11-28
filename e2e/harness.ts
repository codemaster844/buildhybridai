import type { Page, Route } from '@playwright/test';
import { fakeRespond, installFakePromptApi } from './fakeModel';

export { NOTES } from './fakeModel';

/**
 * E2E harness: runs the REAL production build of Lantern in Chromium, with the two AI edges
 * simulated — Chrome's built-in model (window.LanguageModel) and the Gemini endpoint behind
 * Firebase AI Logic — plus fake Google auth/config endpoints. No test code ships in the app.
 *
 * Model output here is scripted from keywords in the note, so screenshots are deterministic.
 * Real Gemini Nano / Gemini output will differ.
 */

/** `downloading`: Chrome was already downloading Gemini Nano when the page loaded (e.g. a reload). */
export type DeviceMode = 'available' | 'downloadable' | 'downloading' | 'unsupported';

export interface HarnessOptions {
  device: DeviceMode;
  /** `busy-once`: the first Gemini request gets a 429 RESOURCE_EXHAUSTED with RetryInfo, later ones work. */
  cloud?: 'ok' | 'down' | 'busy-once';
  /** Simulated on-device latency (ms). */
  deviceLatency?: number;
  cloudLatency?: number;
  /** The first LanguageModel.create() rejects at once with this message (a NotAllowedError), even before the page has loaded. */
  refuseFirstCreate?: string;
  /**
   * Remote Config values the app activates through the real SDK (merged over the entries below). Without
   * this option the fetch answers with no readable ETag, so the SDK never activates it and the app runs
   * on its built-in defaults (the same values as these entries).
   */
  remoteConfig?: Record<string, string>;
  /**
   * A template published while the page is open (needs `remoteConfig`), through the SDK's real-time
   * channel: the first stream request is held until this resolves, then says template 13 exists (and
   * asks the SDK to wait an hour before it reconnects), and the fetch that follows serves these values.
   */
  remoteConfigUpdate?: Promise<Record<string, string>>;
}

function b64url(o: unknown): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}

function fakeIdToken(project: string): string {
  const now = Math.floor(Date.now() / 1000);
  return [
    b64url({ alg: 'none', typ: 'JWT' }),
    b64url({
      iss: `https://securetoken.google.com/${project}`,
      aud: project,
      auth_time: now,
      user_id: 'e2e-volunteer',
      sub: 'e2e-volunteer',
      iat: now,
      exp: now + 3600,
      provider_id: 'anonymous',
      firebase: { sign_in_provider: 'anonymous', identities: {} },
    }),
    'sig',
  ].join('.');
}

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function installHarness(page: Page, opts: HarnessOptions): Promise<void> {
  const project = 'demo-lantern';
  // A race check: E2E_SLOW_VIEW=1 holds Hybrid AI's view chunk for 2 s.
  if (process.env.E2E_SLOW_VIEW) await page.route(/\/assets\/HybridView-[^/]*\.js$/, async (r) => (await new Promise((t) => setTimeout(t, 2000)), r.continue()));

  // 1) Simulated Chrome Prompt API (Gemini Nano), installed before any app code runs.
  await page.addInitScript(installFakePromptApi, { device: opts.device, latency: opts.deviceLatency ?? 700, respondSrc: fakeRespond.toString(), refuseFirstCreate: opts.refuseFirstCreate });

  // 2) Google endpoints.
  await page.route(/content-firebaseappcheck\.googleapis\.com/, (r) => json(r, { token: 'e2e-app-check-token', ttl: '3600s' }));
  await page.route(/identitytoolkit\.googleapis\.com\/v1\/accounts:signUp/, (r) =>
    json(r, { kind: 'identitytoolkit#SignupNewUserResponse', idToken: fakeIdToken(project), refreshToken: 'e2e-refresh', expiresIn: '3600', localId: 'e2e-volunteer' }),
  );
  await page.route(/identitytoolkit\.googleapis\.com\/v1\/accounts:lookup/, (r) =>
    json(r, {
      kind: 'identitytoolkit#GetAccountInfoResponse',
      users: [{ localId: 'e2e-volunteer', lastLoginAt: String(Date.now()), createdAt: String(Date.now()), lastRefreshAt: new Date().toISOString() }],
    }),
  );
  await page.route(/securetoken\.googleapis\.com/, (r) =>
    json(r, { access_token: fakeIdToken(project), expires_in: '3600', token_type: 'Bearer', refresh_token: 'e2e-refresh', id_token: fakeIdToken(project), user_id: 'e2e-volunteer', project_id: project }),
  );
  await page.route(/firebaseinstallations\.googleapis\.com/, (r) =>
    json(r, { name: `projects/${project}/installations/fid-e2e`, fid: 'fid-e2e', refreshToken: 'r', authToken: { token: 'installations-token', expiresIn: '604800s' } }),
  );
  const template = {
    version: 12,
    entries: { triage_mode: 'prefer_on_device', sitrep_mode: 'prefer_in_cloud', cloud_photo_policy: 'ask', second_opinion_at: 'low', ...opts.remoteConfig } as Record<string, string>,
  };
  await page.route(/firebaseremoteconfig\.googleapis\.com/, (r) => {
    const body = { entries: template.entries, state: 'UPDATE', templateVersion: String(template.version) };
    if (!opts.remoteConfig) return json(r, body);
    // The SDK activates a fetch only when it can read its ETag, a header a cross-origin page sees only when exposed.
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { ETag: `e2e-template-${template.version}`, 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag' },
      body: JSON.stringify(body),
    });
  });
  const update = opts.remoteConfigUpdate;
  if (update) {
    let streams = 0;
    await page.route(/firebaseremoteconfigrealtime\.googleapis\.com/, async (r) => {
      // Later connections only ask to wait: one update is all this stand-in has.
      const message: Record<string, string> = { retryIntervalSeconds: '3600' };
      if (streams++ === 0) {
        const entries = await update;
        template.version = 13;
        template.entries = { ...template.entries, ...entries };
        message.latestTemplateVersionNumber = '13';
      }
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(message) });
    });
  } else await page.route(/firebaseremoteconfigrealtime\.googleapis\.com/, (r) => r.abort());
  // Firestore: no backend in e2e -> the SDK runs from its offline cache (writes stay "waiting to sync").
  await page.route(/firestore\.googleapis\.com/, (r) => r.abort());
  // The street map's tiles: no third-party server in a test. The maps draw their pins on a plain background.
  await page.route(/tiles\.openfreemap\.org/, (r) => r.abort());
  await page.route(/www\.google\.com\/recaptcha|www\.gstatic\.com\/recaptcha/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));

  // 3) Gemini behind Firebase AI Logic.
  let cloudRequests = 0;
  await page.route(/firebasevertexai\.googleapis\.com/, async (route) => {
    if (opts.cloud === 'down') return route.abort('internetdisconnected');
    if (opts.cloud === 'busy-once' && cloudRequests++ === 0)
      return json(
        route,
        {
          error: {
            code: 429,
            message: 'Resource has been exhausted (e.g. check quota).',
            status: 'RESOURCE_EXHAUSTED',
            details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '20s' }],
          },
        },
        429,
      );
    const body = JSON.parse(route.request().postData() ?? '{}');
    const system = (body.systemInstruction?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('\n');
    const user = (body.contents ?? []).flatMap((c: { parts: { text?: string }[] }) => c.parts.map((p) => p.text ?? '')).join('\n');
    const text = fakeRespond(system, user);
    await sleep(opts.cloudLatency ?? 1200);
    if (route.request().url().includes(':streamGenerateContent')) {
      const pieces = text.match(/[\s\S]{1,40}/g) ?? [''];
      const sse = pieces.map((p) => `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: p }] }, index: 0 }] })}\r\n\r\n`).join('');
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
    }
    return json(route, { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP', index: 0 }] });
  });
}

/**
 * Console errors the harness causes on purpose: requests it aborts (Firestore has no backend here,
 * the Remote Config realtime channel is closed, "airplane mode" tests cut the network) and the
 * Firebase SDKs' own logs about those failures. Everything else counts as a real error.
 */
export function isHarnessNoise(text: string, url = ''): boolean {
  if (/googleapis\.com/.test(url) && /^Failed to load resource: net::/.test(text)) return true;
  if (/tiles\.openfreemap\.org/.test(url) && /^Failed to load resource: net::/.test(text)) return true;
  // The `busy-once` cloud answers its first request with a 429 on purpose.
  if (/firebasevertexai\.googleapis\.com/.test(url) && /status of 429/.test(text)) return true;
  // The screenshots' local Firestore emulator while a test has cut the network (setOffline).
  if (/^http:\/\/127\.0\.0\.1:8080\/google\.firestore\.v1\.Firestore\//.test(url) && /^Failed to load resource: net::/.test(text)) return true;
  // Firestore's WebChannel probes connectivity with this image after its (aborted) backend fails.
  if (/^https:\/\/www\.google\.com\/images\/cleardot\.gif/.test(url) && /^Failed to load resource: net::/.test(text)) return true;
  if (/@firebase\/(firestore|remote-config|app-check|installations|auth)/.test(text) && /network|offline|unavailable|reach|fetch|transport|connection/i.test(text)) return true;
  // Remote Config's fetch/realtime stream was in flight when the test cut the network; the SDK logs
  // the Installations failure itself (the app catches it and logs at info level).
  if (/^FirebaseError: Installations: .*\(installations\/app-offline\)/.test(text)) return true;
  return false;
}
