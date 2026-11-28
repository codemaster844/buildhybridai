import { initializeApp, type FirebaseApp } from 'firebase/app';
import { CustomProvider, initializeAppCheck, ReCaptchaEnterpriseProvider, type AppCheck } from 'firebase/app-check';
import { getAI, GoogleAIBackend, type AI } from 'firebase/ai';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  signInAnonymously,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  connectFirestoreEmulator,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import {
  activate,
  fetchAndActivate,
  getAll,
  getRemoteConfig,
  isSupported as remoteConfigSupported,
  onConfigUpdate,
  setCustomSignals,
  type RemoteConfig,
} from 'firebase/remote-config';
import { parsePolicy, policyDefaultsForRemoteConfig, type ParsedPolicy } from '../ai/policy';
import type { DeviceAvailability } from '../ai/types';
import { appCheckModeFromEnv, type AppCheckMode, type ConfigSource, type FirebaseWebConfig } from './config';
import { LazyReCaptchaEnterpriseProvider } from './lazyRecaptcha';

export interface FirebaseServices {
  app: FirebaseApp;
  ai: AI;
  db: Firestore;
  auth: Auth;
  remoteConfig?: RemoteConfig;
  appCheck?: AppCheck;
  appCheckMode: AppCheckMode;
  configSource: ConfigSource;
  projectId: string;
  emulators: boolean;
}

const env = import.meta.env as unknown as Record<string, string | boolean | undefined>;

export function initFirebase(config: FirebaseWebConfig, configSource: ConfigSource): FirebaseServices {
  const app = initializeApp(config);
  const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

  // App Check first: Firebase AI Logic requires it, and it must exist before other services request tokens.
  const appCheckMode = appCheckModeFromEnv(env, isLocalhost);
  let appCheck: AppCheck | undefined;
  if (appCheckMode.kind !== 'none') {
    if (appCheckMode.kind === 'debug') {
      (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = appCheckMode.token;
    }
    // In debug mode the SDK exchanges the registered debug token and never asks the provider, so we
    // use an inert CustomProvider rather than loading reCAPTCHA with no real site key. reCAPTCHA starts
    // only with a signal: a page opened offline would otherwise keep a widget that never loaded.
    const provider =
      appCheckMode.kind === 'recaptcha'
        ? (new LazyReCaptchaEnterpriseProvider(appCheckMode.siteKey) as unknown as ReCaptchaEnterpriseProvider)
        : new CustomProvider({ getToken: () => Promise.reject(new Error('App Check debug mode: attestation provider unused')) });
    appCheck = initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
  }

  // App Check enforces Firebase AI Logic with replay protection, which accepts only limited-use
  // tokens: each cloud request fetches a fresh one, so a captured token can't be replayed.
  const ai = getAI(app, { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: true });

  // Offline-first: writes land in IndexedDB immediately and sync when the network returns.
  const db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    ignoreUndefinedProperties: true,
  });
  // Anonymous sign-in only: no popup/redirect resolver (getAuth() bundles one for Google sign-in
  // pages Lantern never opens). The session persists in IndexedDB, so it works offline later.
  const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });

  const emulators = env.VITE_USE_EMULATORS === 'true';
  if (emulators) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }

  return { app, ai, db, auth, appCheck, appCheckMode, configSource, projectId: config.projectId, emulators };
}

/** Anonymous sign-in. Works offline after the first sign-in (Auth persists in IndexedDB). */
export function watchAuth(auth: Auth, onUser: (u: User | null) => void): () => void {
  let attempted = false;
  const tryAnon = () => {
    if (auth.currentUser || attempted || !navigator.onLine) return;
    attempted = true;
    signInAnonymously(auth).catch((e) => {
      attempted = false;
      console.warn('[lantern] anonymous sign-in failed', e?.code ?? e);
    });
  };
  const unsub = onAuthStateChanged(auth, (u) => {
    onUser(u);
    if (!u) tryAnon();
  });
  window.addEventListener('online', tryAnon);
  return () => {
    unsub();
    window.removeEventListener('online', tryAnon);
  };
}

/**
 * Remote Config drives the routing policy. Values update live (real-time listener), and the
 * device's on-device AI capability is sent as a custom signal so policy can target device classes.
 */
export async function startRemoteConfig(
  services: FirebaseServices,
  onPolicy: (p: ParsedPolicy) => void,
): Promise<() => void> {
  if (!(await remoteConfigSupported().catch(() => false))) {
    onPolicy(parsePolicy({}));
    return () => {};
  }
  const rc = getRemoteConfig(services.app);
  services.remoteConfig = rc;
  rc.settings.minimumFetchIntervalMillis = import.meta.env.DEV ? 30_000 : 10 * 60_000;
  rc.settings.fetchTimeoutMillis = 8_000;
  rc.defaultConfig = policyDefaultsForRemoteConfig();
  const publish = () => onPolicy(parsePolicy(getAll(rc)));
  publish();
  if (navigator.onLine) await fetchAndActivate(rc).catch((e) => console.info('[lantern] Remote Config fetch skipped', e?.code ?? e));
  publish();
  let unsub = () => {};
  try {
    unsub = onConfigUpdate(rc, {
      next: () => {
        activate(rc)
          .then(publish)
          .catch(() => {});
      },
      error: (e) => console.info('[lantern] Remote Config realtime unavailable', e?.code ?? e),
      complete: () => {},
    });
  } catch {
    /* realtime not available in this environment */
  }
  return unsub;
}

export function reportDeviceSignal(services: FirebaseServices, device: DeviceAvailability): void {
  const rc = services.remoteConfig;
  if (!rc) return;
  setCustomSignals(rc, { device_ai: device, app_version: __APP_VERSION__ }).catch(() => {});
}
