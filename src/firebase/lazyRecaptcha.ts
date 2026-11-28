import { ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import type { FirebaseApp } from 'firebase/app';

/** The provider methods App Check calls (marked internal in the SDK's types). */
export interface ProviderInternal {
  initialize(app: FirebaseApp): void;
  getToken(isLimitedUse?: boolean): Promise<{ token: string; expireTimeMillis: number; issuedAtTimeMillis?: number }>;
}

export interface LazyRecaptchaDeps {
  online(): boolean;
  /** Calls `start` each time the signal comes back. */
  onReconnect(start: () => void): void;
  make(siteKey: string): ProviderInternal;
  /** Removes the widget container a failed start left in the page, so a fresh widget can render. */
  clear(app: FirebaseApp): void;
}

const browserDeps: LazyRecaptchaDeps = {
  online: () => navigator.onLine,
  onReconnect: (start) => window.addEventListener('online', start),
  make: (siteKey) => new ReCaptchaEnterpriseProvider(siteKey) as unknown as ProviderInternal,
  clear: (app) => document.querySelectorAll(`[id="fire_app_check_${app.name}"]`).forEach((el) => el.remove()),
};

/** reCAPTCHA answers in about a second; one that never loaded never answers. */
export const TOKEN_TIMEOUT_MS = 15_000;

/**
 * The SDK's ReCaptchaEnterpriseProvider, started only with a signal, and started again if it broke.
 *
 * The SDK's provider loads reCAPTCHA the moment App Check starts, once. On a page opened with no
 * signal (Lantern's door-to-door case) that load fails, and nothing retries it: with the signal back,
 * every cloud call failed App Check (appCheck/recaptcha-error) or waited forever, until a reload
 * (found Nov 28, Chrome 158). This one starts reCAPTCHA at once if the page opens online, as before;
 * else when the signal returns. If reCAPTCHA fails anyway (a signal that is there but not working),
 * the next token asked for with a signal starts a fresh one. Errors from the token exchange keep the
 * SDK's own backoff.
 */
export class LazyReCaptchaEnterpriseProvider {
  private inner: ProviderInternal | null = null;
  private broken = false;
  private app: FirebaseApp | null = null;

  constructor(
    private readonly siteKey: string,
    private readonly deps: LazyRecaptchaDeps = browserDeps,
  ) {}

  private start(): ProviderInternal {
    if (!this.app) throw new Error('App Check provider used before App Check started');
    if (!this.inner || this.broken) {
      if (this.inner) this.deps.clear(this.app);
      this.inner = this.deps.make(this.siteKey);
      this.broken = false;
      this.inner.initialize(this.app);
    }
    return this.inner;
  }

  /** Called by initializeAppCheck. */
  initialize(app: FirebaseApp): void {
    this.app = app;
    this.deps.onReconnect(() => {
      if (!this.inner || this.broken) this.start();
    });
    if (this.deps.online()) this.start();
  }

  /** Called by App Check for each token (limited-use ones for Firebase AI Logic). */
  async getToken(isLimitedUse = false) {
    if ((!this.inner || this.broken) && !this.deps.online()) throw new Error('App Check: no signal; reCAPTCHA starts when it returns');
    const inner = this.start();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`App Check: reCAPTCHA gave no answer in ${TOKEN_TIMEOUT_MS / 1000} s`)), TOKEN_TIMEOUT_MS);
    });
    try {
      return await Promise.race([inner.getToken(isLimitedUse), timeout]);
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if ((!code || code === 'appCheck/recaptcha-error') && inner === this.inner) this.broken = true;
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  isEqual(other: unknown): boolean {
    return other instanceof LazyReCaptchaEnterpriseProvider && other.siteKey === this.siteKey;
  }
}
