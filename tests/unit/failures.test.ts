import { describe, expect, it } from 'vitest';
import { ALL_CAUSES, backoffMs, cleanDetail, diagnose, failureFix, failureText, isTransient, retryAfterFrom } from '../../src/ai/failures';

/** Errors shaped exactly like the ones real hardware and the real SDK produce. */
function aiError(code: string, message: string, data?: { status?: number; errorDetails?: unknown[] }) {
  const e = new Error(`AI: ${message} (AI/${code})`) as Error & { code: string; customErrorData?: unknown };
  e.name = 'FirebaseError';
  e.code = code;
  if (data) e.customErrorData = data;
  return e;
}
function dom(name: string, message: string) {
  const e = new Error(message);
  e.name = name;
  return e;
}
const URL = 'https://firebasevertexai.googleapis.com/v1beta/projects/lantern-hybrid/models/gemini-3.5-flash-lite:generateContent';

describe('diagnose: cloud failures from Firebase AI Logic', () => {
  it('429 with RetryInfo → busy, temporary, wait what the server asked', () => {
    const d = diagnose(
      aiError('fetch-error', `Error fetching from ${URL}: [429 Too Many Requests] Resource has been exhausted (e.g. check quota).`, {
        status: 429,
        errorDetails: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '17s' }],
      }),
      'only_in_cloud',
    );
    expect(d).toMatchObject({ kind: 'cloud', cause: 'cloud_rate_limit', status: 429, retryAfterMs: 17_000 });
    expect(isTransient(d.cause)).toBe(true);
    // The URL (with the project id) is gone; the useful part is kept.
    expect(d.detail).toBe('[429 Too Many Requests] Resource has been exhausted (e.g. check quota).');
  });

  it('App Check rejections → owner action, not temporary', () => {
    const d = diagnose(aiError('fetch-error', `Error fetching from ${URL}: [401 ] Firebase App Check token is invalid.`, { status: 401 }), 'only_in_cloud');
    expect(d.cause).toBe('cloud_app_check');
    expect(isTransient(d.cause)).toBe(false);
    expect(failureFix(d.cause)).toMatch(/debug token/);
    expect(diagnose(aiError('fetch-error', `Error fetching from ${URL}: [403 Forbidden] App attestation failed.`, { status: 403 }), 'only_in_cloud').cause).toBe('cloud_app_check');
  });

  it('AI Logic not enabled, bad config, missing model, region, server errors', () => {
    expect(diagnose(aiError('api-not-enabled', "The Firebase AI SDK requires the Firebase AI API ('firebasevertexai.googleapis.com') to be enabled"), 'only_in_cloud').cause).toBe('cloud_not_enabled');
    expect(diagnose(aiError('fetch-error', `Error fetching from ${URL}: [400 Bad Request] API key not valid. Please pass a valid API key.`, { status: 400 }), 'only_in_cloud').cause).toBe('cloud_config');
    expect(diagnose(aiError('fetch-error', `Error fetching from ${URL}: [404 Not Found] models/gemini-9 is not found for API version v1beta`, { status: 404 }), 'only_in_cloud').cause).toBe('cloud_model');
    expect(diagnose(aiError('fetch-error', `Error fetching from ${URL}: [400 Bad Request] User location is not supported for the API use.`, { status: 400 }), 'only_in_cloud').cause).toBe('cloud_region');
    const busy = diagnose(aiError('fetch-error', `Error fetching from ${URL}: [503 Service Unavailable] The model is overloaded. Please try again later.`, { status: 503 }), 'only_in_cloud');
    expect(busy).toMatchObject({ kind: 'cloud', cause: 'cloud_server' });
    expect(isTransient(busy.cause)).toBe(true);
  });

  it('the status is read from the message when customErrorData is missing', () => {
    expect(diagnose(aiError('fetch-error', `Error fetching from ${URL}: [429 Too Many Requests] quota`), 'only_in_cloud')).toMatchObject({ status: 429, cause: 'cloud_rate_limit' });
  });

  it("the SDK's fetch timeout is a slow cloud, not the volunteer pressing stop", () => {
    expect(diagnose(dom('AbortError', 'Timeout has expired.'), 'only_in_cloud')).toMatchObject({ kind: 'network', cause: 'cloud_timeout' });
    expect(diagnose(dom('AbortError', 'Stopped by the user.'), 'only_in_cloud')).toMatchObject({ kind: 'abort', cause: 'cancelled' });
  });

  it('blocked answers and broken connections', () => {
    expect(diagnose(aiError('response-error', 'Text not available. Response was blocked due to SAFETY'), 'only_in_cloud')).toMatchObject({ kind: 'cloud', cause: 'cloud_blocked' });
    expect(diagnose(aiError('response-error', 'Text not available. Candidate was blocked due to IMAGE_SAFETY'), 'only_in_cloud').cause).toBe('cloud_blocked');
    expect(diagnose(aiError('error', `Error fetching from ${URL}: Failed to fetch`), 'only_in_cloud')).toMatchObject({ kind: 'network', cause: 'offline' });
    expect(diagnose(new TypeError('Failed to fetch'), 'prefer_in_cloud')).toMatchObject({ kind: 'network', cause: 'offline' });
    expect(diagnose(new Error('???'), 'prefer_in_cloud', false)).toMatchObject({ kind: 'network', cause: 'offline' });
  });
});

describe('diagnose: on-device failures (Chrome Prompt API messages, Chromium exception_helpers.cc)', () => {
  it('download needs a click', () => {
    const d = diagnose(dom('NotAllowedError', 'Requires a user gesture when availability is "downloading" or "downloadable".'), 'only_on_device');
    expect(d).toMatchObject({ kind: 'device', cause: 'device_gesture' });
    expect(failureText(d.cause)).toMatch(/click/);
  });
  it('built-in AI switched off, or this device cannot run it', () => {
    expect(diagnose(dom('NotAllowedError', 'A user permission error occurred, such as not signed-in or not allowed to execute model.'), 'only_on_device').cause).toBe('device_blocked');
    expect(diagnose(dom('NotAllowedError', 'Access denied because the Permission Policy is not enabled.'), 'only_on_device').cause).toBe('device_blocked');
    expect(diagnose(dom('InvalidStateError', 'The device is unable to create a session to run the model. Please check the result of availability() first.'), 'only_on_device').cause).toBe('device_unavailable');
    expect(diagnose(dom('NotSupportedError', 'The specified languages are not supported.'), 'only_on_device').cause).toBe('device_unavailable');
    expect(diagnose(aiError('api-not-enabled', 'Local LanguageModel API not available in this environment.'), 'only_on_device').cause).toBe('device_unavailable');
    expect(diagnose(aiError('unsupported', 'Inference mode is ONLY_ON_DEVICE, but an on-device model is not available.'), 'only_on_device').cause).toBe('device_unavailable');
  });
  it("Nano's own filters", () => {
    expect(diagnose(dom('NotReadableError', 'The execution yielded an unsafe response.'), 'only_on_device').cause).toBe('device_filtered');
    expect(diagnose(dom('NotSupportedError', 'The model attempted to output text in an untested language, and was prevented from doing so.'), 'only_on_device').cause).toBe('device_filtered');
    expect(diagnose(dom('AbortError', 'The response was disabled.'), 'only_on_device').cause).toBe('device_filtered');
  });
  it('too much input, and temporary errors worth retrying', () => {
    expect(diagnose(dom('QuotaExceededError', 'The input is too large.'), 'only_on_device')).toMatchObject({ kind: 'quota', cause: 'device_too_large' });
    for (const [name, msg] of [
      ['UnknownError', 'Other generic failures occurred.'],
      ['InvalidStateError', 'The model execution session has been destroyed.'],
      ['OperationError', 'x'],
    ]) {
      const d = diagnose(dom(name, msg), 'only_on_device');
      expect(d).toMatchObject({ kind: 'device', cause: 'device_busy' });
      expect(isTransient(d.cause)).toBe(true);
    }
  });
});

describe('texts, details and backoff', () => {
  it('every cause has an English and a Spanish sentence, and they differ', () => {
    for (const c of ALL_CAUSES) {
      expect(failureText(c, 'en')).toMatch(/\.$/);
      expect(failureText(c, 'es')).toMatch(/\.$/);
      expect(failureText(c, 'es')).not.toBe(failureText(c, 'en'));
      const fix = failureFix(c, 'es');
      if (fix) expect(fix).not.toBe(failureFix(c, 'en'));
    }
  });
  it('cleanDetail drops SDK prefixes and URLs, keeps DOM error names, stays short', () => {
    expect(cleanDetail(aiError('fetch-error', `Error fetching from ${URL}: [500 Internal] oops`))).toBe('[500 Internal] oops');
    expect(cleanDetail(dom('NotReadableError', 'The execution yielded an unsafe response.'))).toBe('NotReadableError: The execution yielded an unsafe response.');
    expect(cleanDetail(new Error(`see ${URL} for more`))).toBe('see https://firebasevertexai.googleapis.com/… for more');
    expect(cleanDetail(new Error('x'.repeat(500))).length).toBeLessThanOrEqual(220);
    // The SDK appends error details as JSON; they don't belong in what people read.
    expect(
      cleanDetail(aiError('fetch-error', `Error fetching from ${URL}: [429 Too Many Requests] Exhausted. [{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"20s"}]`)),
    ).toBe('[429 Too Many Requests] Exhausted.');
  });
  it('retryAfterFrom reads google.rpc.RetryInfo', () => {
    expect(retryAfterFrom([{ retryDelay: '1.5s' }])).toBe(1500);
    expect(retryAfterFrom([{ foo: 1 }, { retryDelay: '30s' }])).toBe(30_000);
    expect(retryAfterFrom(undefined)).toBeUndefined();
    expect(retryAfterFrom([{ retryDelay: 'soon' }])).toBeUndefined();
  });
  it('backoff doubles from 30 s to a 5 min cap and honours a longer server hint (up to 10 min)', () => {
    expect([0, 1, 2, 3, 4, 5].map((n) => backoffMs(n))).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
    expect(backoffMs(0, 90_000)).toBe(90_000);
    expect(backoffMs(0, 5_000)).toBe(30_000);
    expect(backoffMs(0, 3_600_000)).toBe(600_000);
  });
});
