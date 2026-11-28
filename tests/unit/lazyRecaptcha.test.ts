import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FirebaseApp } from 'firebase/app';
import { LazyReCaptchaEnterpriseProvider, TOKEN_TIMEOUT_MS, type LazyRecaptchaDeps, type ProviderInternal } from '../../src/firebase/lazyRecaptcha';

const APP = { name: '[DEFAULT]' } as FirebaseApp;
const TOKEN = { token: 't', expireTimeMillis: 1 };

/** A page whose signal the test switches, with the SDK's providers it started. */
function page(online: boolean, answer: () => Promise<typeof TOKEN> = async () => TOKEN) {
  const started: ProviderInternal[] = [];
  const reconnect: (() => void)[] = [];
  const cleared: string[] = [];
  const net = { online };
  const deps: LazyRecaptchaDeps = {
    online: () => net.online,
    onReconnect: (start) => void reconnect.push(start),
    make: () => {
      const p: ProviderInternal = { initialize: vi.fn(), getToken: vi.fn(answer) };
      started.push(p);
      return p;
    },
    clear: (app) => void cleared.push(app.name),
  };
  const provider = new LazyReCaptchaEnterpriseProvider('site-key', deps);
  const back = () => {
    net.online = true;
    reconnect.forEach((f) => f());
  };
  return { provider, started, cleared, net, back };
}

afterEach(() => vi.useRealTimers());

describe('LazyReCaptchaEnterpriseProvider: reCAPTCHA only with a signal', () => {
  it('opened online: reCAPTCHA starts at once, as the SDK provider did', async () => {
    const { provider, started } = page(true);
    provider.initialize(APP);
    expect(started).toHaveLength(1);
    expect(started[0].initialize).toHaveBeenCalledWith(APP);
    await expect(provider.getToken(true)).resolves.toEqual(TOKEN);
    expect(started[0].getToken).toHaveBeenCalledWith(true);
    expect(started).toHaveLength(1);
  });

  it('opened offline: nothing loads, tokens fail fast, and reCAPTCHA starts when the signal returns', async () => {
    const { provider, started, back } = page(false);
    provider.initialize(APP);
    expect(started).toHaveLength(0);
    await expect(provider.getToken(true)).rejects.toThrow(/no signal/);
    expect(started).toHaveLength(0);
    back();
    expect(started).toHaveLength(1);
    await expect(provider.getToken(true)).resolves.toEqual(TOKEN);
    expect(started).toHaveLength(1);
  });

  it('a reCAPTCHA that failed (signal there but not working) is started again on the next token, with its widget cleared', async () => {
    let fail = true;
    const { provider, started, cleared } = page(true, async () => {
      if (fail) throw Object.assign(new Error('ReCAPTCHA error.'), { code: 'appCheck/recaptcha-error' });
      return TOKEN;
    });
    provider.initialize(APP);
    await expect(provider.getToken(true)).rejects.toThrow(/ReCAPTCHA/);
    fail = false;
    await expect(provider.getToken(true)).resolves.toEqual(TOKEN);
    expect(started).toHaveLength(2);
    expect(cleared).toEqual(['[DEFAULT]']);
  });

  it('a reCAPTCHA that never answers times out, and the next token starts a fresh one', async () => {
    vi.useFakeTimers();
    let hang = true;
    const { provider, started } = page(true, () => (hang ? new Promise(() => {}) : Promise.resolve(TOKEN)));
    provider.initialize(APP);
    const first = expect(provider.getToken(false)).rejects.toThrow(/no answer/);
    await vi.advanceTimersByTimeAsync(TOKEN_TIMEOUT_MS);
    await first;
    hang = false;
    await expect(provider.getToken(false)).resolves.toEqual(TOKEN);
    expect(started).toHaveLength(2);
  });

  it("errors from the token exchange keep the SDK's own backoff: no restart", async () => {
    let n = 0;
    const { provider, started } = page(true, async () => {
      if (n++ === 0) throw Object.assign(new Error('throttled'), { code: 'appCheck/initial-throttle' });
      return TOKEN;
    });
    provider.initialize(APP);
    await expect(provider.getToken(true)).rejects.toThrow(/throttled/);
    await expect(provider.getToken(true)).resolves.toEqual(TOKEN);
    expect(started).toHaveLength(1);
  });

  it('a broken reCAPTCHA with no signal waits for the signal rather than restarting', async () => {
    let fail = true;
    const { provider, started, net, back } = page(true, async () => {
      if (fail) throw Object.assign(new Error('ReCAPTCHA error.'), { code: 'appCheck/recaptcha-error' });
      return TOKEN;
    });
    provider.initialize(APP);
    await expect(provider.getToken(true)).rejects.toThrow(/ReCAPTCHA/);
    net.online = false;
    await expect(provider.getToken(true)).rejects.toThrow(/no signal/);
    expect(started).toHaveLength(1);
    fail = false;
    back();
    expect(started).toHaveLength(2);
    await expect(provider.getToken(true)).resolves.toEqual(TOKEN);
  });

  it('is equal to another for the same site key only', () => {
    expect(page(true).provider.isEqual(page(false).provider)).toBe(true);
    expect(page(true).provider.isEqual(new LazyReCaptchaEnterpriseProvider('other'))).toBe(false);
    expect(page(true).provider.isEqual({})).toBe(false);
  });
});
