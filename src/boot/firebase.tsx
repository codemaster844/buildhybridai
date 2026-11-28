/**
 * Production bootstrap: Firebase AI Logic (hybrid), App Check, anonymous Auth, Firestore offline
 * cache and Remote Config. Loaded by main.tsx unless this is the static demo build.
 */
import { render } from 'preact';
import { registerSW } from 'virtual:pwa-register';
import { disableNetwork, enableNetwork } from 'firebase/firestore';
import { createController, type Controller } from '../app/controller';
import { FirebaseEngine } from '../ai/firebaseEngine';
import { loadFirebaseConfig } from '../firebase/config';
import { initFirebase, reportDeviceSignal, startRemoteConfig, watchAuth, type FirebaseServices } from '../firebase/services';
import { FirestoreRepo } from '../data/repo';
import { IdbEvidenceStore } from '../data/photos';
import { outboxAll, outboxDelete, outboxPut } from '../data/outbox';
import { idbJournal } from '../data/journal';
import { IdbHandoffStore } from '../data/handoff';
import type { Incident } from '../data/model';
import { App, SetupScreen } from '../ui/App';
import { ControllerContext } from '../ui/context';
import { L } from '../i18n';

const root = document.getElementById('app')!;
const INCIDENT_KEY = 'lantern.incident.v1';

function safeStorage(): Storage | undefined {
  try {
    const s = window.localStorage;
    s.getItem('x');
    return s;
  } catch {
    return undefined;
  }
}

function newIncidentId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(bytes, (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
}

function appCheckLabel(s: FirebaseServices): string {
  switch (s.appCheckMode.kind) {
    case 'recaptcha':
      return 'Fraud Defense (reCAPTCHA Enterprise)';
    case 'debug':
      return 'Debug token (local)';
    default:
      return 'Not configured — AI calls will be rejected';
  }
}

/**
 * Losing the network while Remote Config's first fetch is in flight makes Firebase Installations
 * create an `installations/app-offline` rejection that nothing inside the SDK awaits. It is
 * harmless (Remote Config keeps the cached or default policy and retries later), so handle that
 * one code quietly instead of surfacing an uncaught error. Everything else stays visible.
 */
export function handleOfflineSdkRejection(e: PromiseRejectionEvent): void {
  if ((e.reason as { code?: unknown } | null)?.code === 'installations/app-offline') {
    e.preventDefault();
    console.info('[lantern] Firebase Installations offline; Remote Config will retry when back online');
  }
}

async function main() {
  window.addEventListener('unhandledrejection', handleOfflineSdkRejection);
  const env = import.meta.env as unknown as Record<string, string | boolean | undefined>;
  const loaded = await loadFirebaseConfig(env);
  if (!loaded) {
    render(<SetupScreen />, root);
    return;
  }

  const services = initFirebase(loaded.config, loaded.source);
  const storage = safeStorage();
  const repo = new FirestoreRepo(services.db);
  let controller!: Controller;
  const engine = new FirebaseEngine(services.ai, () => controller.state.policy.value.policy.cloudModel);
  controller = createController({
    engine,
    repo,
    evidence: new IdbEvidenceStore(),
    storage,
    outbox: { put: outboxPut, all: outboxAll, remove: outboxDelete },
    network: { disable: () => disableNetwork(services.db), enable: () => enableNetwork(services.db) },
    journal: idbJournal(),
    handoff: new IdbHandoffStore(),
  });
  const { state, actions } = controller;

  // Connectivity
  window.addEventListener('online', () => actions.setOnline(true));
  window.addEventListener('offline', () => actions.setOnline(false));

  // On-device model status (poll fast while downloading, slowly otherwise).
  let lastDevice = '';
  const pollDevice = async () => {
    const d = await actions.refreshDevice();
    if (d !== lastDevice) {
      lastDevice = d;
      reportDeviceSignal(services, d);
    }
    setTimeout(pollDevice, d === 'downloading' ? 3000 : 20000);
  };
  void pollDevice();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void actions.refreshDevice());

  // Remote Config routing policy (live).
  void startRemoteConfig(services, (p) => actions.setPolicy(p)).then(() => reportDeviceSignal(services, state.device.value));

  // Incident: from a shared link, else the last one used, else a new one.
  const params = new URLSearchParams(location.search);
  const stored = (() => {
    try {
      return JSON.parse(storage?.getItem(INCIDENT_KEY) ?? 'null') as (Incident & { needsCreate?: boolean }) | null;
    } catch {
      return null;
    }
  })();
  let incident: Incident & { needsCreate?: boolean };
  const linked = params.get('incident')?.replace(/[^a-z0-9]/gi, '');
  if (linked && linked.length >= 8) incident = stored?.id === linked ? stored : { id: linked, name: 'Shared incident', createdAt: Date.now(), createdBy: '' };
  else if (stored) incident = stored;
  else incident = { id: newIncidentId(), name: `Incident ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`, createdAt: Date.now(), createdBy: 'pending', needsCreate: true };

  const saveIncident = () => storage?.setItem(INCIDENT_KEY, JSON.stringify(incident));
  const shareUrl = () => `${location.origin}${location.pathname}?incident=${incident.id}`;

  let unsubs: (() => void)[] = [];
  const subscribe = () => {
    unsubs.forEach((u) => u());
    unsubs = [];
    if (!state.uid.value) return; // rules require auth; subscribe once signed in
    // Once Firestore's cache has answered both lists (the incident's latest and this user's own,
    // older ones too): bring back assessments a closed tab never finished.
    let lists = 2;
    const firstAnswer = () => {
      let done = false;
      return () => {
        if (done) return;
        done = true;
        if (--lists === 0) void actions.recoverInterrupted();
      };
    };
    const windowAnswered = firstAnswer();
    const ownAnswered = firstAnswer();
    unsubs.push(
      repo.watchReports(incident.id, (r, full) => {
        actions.setReports(r, full);
        windowAnswered();
      }),
      repo.watchOwnReports(incident.id, state.uid.value, (r) => {
        actions.setOwnReports(r);
        ownAnswered();
      }),
    );
    unsubs.push(repo.watchSitreps(incident.id, (s) => actions.setSitreps(s)));
  };

  // Serialize activations (auth + initial load can race and double-create the incident).
  let chain: Promise<void> = Promise.resolve();
  const activate = (inc: Incident & { needsCreate?: boolean }) => (chain = chain.then(() => doActivate(inc)).catch(() => {}));
  const doActivate = async (requested: Incident & { needsCreate?: boolean }) => {
    // Re-activating the current incident keeps its latest local state (e.g. needsCreate already cleared).
    const inc = requested.id === incident.id ? incident : requested;
    incident = inc;
    saveIncident();
    actions.setIncident(inc);
    actions.setReports([]);
    actions.setOwnReports([]);
    actions.setSitreps([]);
    history.replaceState(null, '', `${location.pathname}?incident=${inc.id}${location.hash}`);
    if (state.uid.value) {
      if (inc.needsCreate) {
        await repo.createIncident({ id: inc.id, name: inc.name, createdAt: inc.createdAt, createdBy: state.uid.value });
        incident = { ...inc, createdBy: state.uid.value, needsCreate: false };
        saveIncident();
      } else if (inc.name === 'Shared incident') {
        const remote = await repo.getIncident(inc.id);
        if (remote) {
          incident = { ...remote };
          saveIncident();
          actions.setIncident(incident);
        }
      }
    }
    subscribe();
  };

  watchAuth(services.auth, (u) => {
    actions.setUser(u?.uid ?? null);
    if (u) void activate(incident);
  });
  void activate(incident);
  // Reports saved before a sign-in that never finished; then, if sign-in still hasn't happened
  // (first launch with no signal), recover cut-off assessments into the outbox.
  void actions.restoreOutbox().then(() => setTimeout(() => !state.uid.value && void actions.recoverInterrupted(), 3000));

  const renderApp = () =>
    render(
      <ControllerContext.Provider value={controller}>
        <App
          appCheck={appCheckLabel(services)}
          recaptcha={services.appCheckMode.kind === 'recaptcha'}
          projectId={services.projectId}
          shareUrl={shareUrl()}
          onNewIncident={(name) => void activate({ id: newIncidentId(), name, createdAt: Date.now(), createdBy: 'pending', needsCreate: true })}
          onJoinIncident={(id, name) => void activate({ id, name: name || 'Shared incident', createdAt: Date.now(), createdBy: '' })}
        />
      </ControllerContext.Provider>,
      root,
    );
  // Re-render on incident change so the share link stays current; signals handle the rest.
  state.incident.subscribe(renderApp);

  // Said once, on the first install: a page a worker already serves is past it, and a new version waits
  // (vite.config.ts). workbox-window also calls this for a version another tab fetched. A phone with no
  // built-in AI is told nothing else about working offline: the controller's ready toast is Gemini Nano's.
  let tellSaved = !navigator.serviceWorker?.controller;
  registerSW({
    immediate: true,
    onOfflineReady: () => {
      if (!tellSaved) return;
      tellSaved = false;
      actions.toast('success', L('Lantern is saved on this device. It now opens and saves reports with no signal.', 'Lantern quedó guardado en este dispositivo. Ya se abre y guarda informes sin conexión.'), 6000);
    },
  });
  if (services.appCheckMode.kind === 'none') console.warn('[lantern] App Check is not configured. Firebase AI Logic requires App Check; see README.');
}

void main();
