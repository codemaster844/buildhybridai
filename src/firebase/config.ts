/**
 * Firebase web config loading.
 *
 * 1. Build-time env vars (VITE_FIREBASE_*) from .env.local — for local dev and any host.
 * 2. Otherwise Firebase Hosting's reserved `/__/firebase/init.json`, which Hosting serves
 *    automatically for the project's web app. A copy is kept in this browser for boots with no
 *    signal: the service worker caches the file only once it serves the page, which on a first
 *    visit is after the page has fetched it.
 *
 * The web config is a public client identifier, not a secret; security comes from App Check,
 * Firestore rules and Auth.
 */

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain?: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId: string;
  measurementId?: string;
}

export type ConfigSource = 'env' | 'hosting';

export function isValidConfig(c: unknown): c is FirebaseWebConfig {
  if (!c || typeof c !== 'object') return false;
  const o = c as Record<string, unknown>;
  return [o.apiKey, o.projectId, o.appId].every((v) => typeof v === 'string' && v.trim().length > 0);
}

export function configFromEnv(env: Record<string, string | boolean | undefined>): FirebaseWebConfig | null {
  const pick = (k: string) => {
    const v = env[k];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const c = {
    apiKey: pick('VITE_FIREBASE_API_KEY') ?? '',
    authDomain: pick('VITE_FIREBASE_AUTH_DOMAIN'),
    projectId: pick('VITE_FIREBASE_PROJECT_ID') ?? '',
    storageBucket: pick('VITE_FIREBASE_STORAGE_BUCKET'),
    messagingSenderId: pick('VITE_FIREBASE_MESSAGING_SENDER_ID'),
    appId: pick('VITE_FIREBASE_APP_ID') ?? '',
  };
  return isValidConfig(c) ? c : null;
}

/** Where the last config Hosting gave is kept (a public client identifier, like the file itself). */
export const HOSTING_CONFIG_KEY = 'lantern.hostingConfig.v1';

type ConfigStorage = Pick<Storage, 'getItem' | 'setItem'>;

function localStore(): ConfigStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

export async function loadFirebaseConfig(
  env: Record<string, string | boolean | undefined>,
  fetchFn: typeof fetch = fetch,
  storage: ConfigStorage | undefined = localStore(),
): Promise<{ config: FirebaseWebConfig; source: ConfigSource } | null> {
  const fromEnv = configFromEnv(env);
  if (fromEnv) return { config: fromEnv, source: 'env' };
  const kept = (): { config: FirebaseWebConfig; source: ConfigSource } | null => {
    try {
      const c = JSON.parse(storage?.getItem(HOSTING_CONFIG_KEY) ?? 'null') as unknown;
      return isValidConfig(c) ? { config: c, source: 'hosting' } : null;
    } catch {
      return null;
    }
  };
  try {
    const res = await fetchFn('/__/firebase/init.json', { headers: { accept: 'application/json' } });
    if (!res.ok) return kept();
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('json')) return kept(); // dev servers may answer with index.html
    const json = (await res.json()) as unknown;
    if (!isValidConfig(json)) return kept();
    try {
      storage?.setItem(HOSTING_CONFIG_KEY, JSON.stringify(json));
    } catch {
      /* storage full or refused: this boot still has the config */
    }
    return { config: json, source: 'hosting' };
  } catch {
    // No signal (or a captive portal): the copy from the last boot that had one.
    return kept();
  }
}

export type AppCheckMode = { kind: 'recaptcha'; siteKey: string } | { kind: 'debug'; token: string | true } | { kind: 'none' };

/** Decide how App Check is configured from env (required by Firebase AI Logic). */
export function appCheckModeFromEnv(env: Record<string, string | boolean | undefined>, isLocalhost: boolean): AppCheckMode {
  const debug = typeof env.VITE_APPCHECK_DEBUG === 'string' ? env.VITE_APPCHECK_DEBUG.trim() : '';
  const siteKey = typeof env.VITE_RECAPTCHA_SITE_KEY === 'string' ? env.VITE_RECAPTCHA_SITE_KEY.trim() : '';
  // Debug tokens are for local development only; ignore them on real hosts.
  if (debug && debug !== 'false' && isLocalhost) return { kind: 'debug', token: debug === 'true' ? true : debug };
  if (siteKey) return { kind: 'recaptcha', siteKey };
  return { kind: 'none' };
}
