/**
 * Demo bootstrap (static build, no keys, no backend). Same controller, router, runner, redaction,
 * ledger and UI as production; only the two edges are swapped:
 *  - InferenceEngine -> DemoEngine (scripted Gemini Nano + Gemini, real routing semantics)
 *  - Repo            -> DemoRepo (local storage with simulated Firestore sync)
 *
 * The demo also runs as an embedded preview page (sandboxed frame, unknown sub-path, maybe an
 * opaque origin), so it uses only relative URLs and `#view` hashes, falls back to memory when
 * storage is blocked, and registers its service worker only when no other page frames it.
 */
import { effect, signal } from '@preact/signals';
import { render } from 'preact';
import { L } from '../i18n';
import { createController, type Controller } from '../app/controller';
import type { DeviceAvailability } from '../ai/types';
import type { Incident } from '../data/model';
import { IdbEvidenceStore, MemoryEvidenceStore, type EvidenceStore, type LocalEvidence } from '../data/photos';
import { safeJournal } from '../data/journal';
import { IdbHandoffStore } from '../data/handoff';
import { App, type DemoControls } from '../ui/App';
import { ControllerContext } from '../ui/context';
import { AboutDemo, Arrival, arrived, DemoBanner, HandheldSwitch, Scripted, SCRIPTED_READ, SimulatedDevicePicker } from '../ui/Demo';
import { DemoEngine } from './demoEngine';
import { restartTour } from '../ui/tourState';
import { DemoRepo, type DemoSnapshot } from './demoRepo';
import { handheld, type NavLike } from './handheld';
import { DEMO_UID, seedSnapshot, teammateReport } from './seed';

const root = document.getElementById('app')!;
const SNAPSHOT_KEY = 'lantern.demo.v1';
// v2 since run 59: before it, Reset demo and the picker stored *available* on any screen, so a phone that
// had opened the demo would come back as a laptop; the old key is read no more and removed.
const DEVICE_KEY = 'lantern.demo.device.v2';
const OLD_DEVICE_KEY = 'lantern.demo.device';
/** A stored walkthrough older than this starts fresh, so seeded times stay believable. */
const STALE_MS = 12 * 3600_000;
const TEAMMATE_DELAY_MS = 25_000;
/** Run 113: or this long after the visitor's first card, if that comes first: a reading pause, then the next beat. */
const AFTER_CARD_MS = 5_000;

function safeStorage(): Storage | undefined {
  try {
    const s = window.localStorage;
    s.getItem('x');
    return s;
  } catch {
    return undefined;
  }
}

function loadSnapshot(storage: Storage | undefined): DemoSnapshot {
  try {
    const s = JSON.parse(storage?.getItem(SNAPSHOT_KEY) ?? 'null') as DemoSnapshot | null;
    if (s && s.v === 1 && Array.isArray(s.reports) && s.incident && Date.now() - s.seededAt < STALE_MS) return s;
  } catch {
    /* fall through to a fresh seed */
  }
  return seedSnapshot();
}

/** IndexedDB when the browser allows it (private modes may not), else memory. */
class SafeEvidenceStore implements EvidenceStore {
  private idb = new IdbEvidenceStore();
  private mem = new MemoryEvidenceStore();
  private useMem = typeof indexedDB === 'undefined';
  private async run<T>(f: (s: EvidenceStore) => Promise<T>): Promise<T> {
    if (!this.useMem) {
      try {
        return await f(this.idb);
      } catch {
        this.useMem = true;
      }
    }
    return f(this.mem);
  }
  save(id: string, e: LocalEvidence) {
    return this.run((s) => s.save(id, e));
  }
  load(id: string) {
    return this.run((s) => s.load(id));
  }
  remove(id: string) {
    return this.run((s) => s.remove(id));
  }
}

const VALID_DEVICES: DeviceAvailability[] = ['available', 'downloadable', 'unsupported'];

function start() {
  const storage = safeStorage();
  const save = (s: DemoSnapshot) => {
    try {
      storage?.setItem(SNAPSHOT_KEY, JSON.stringify(s));
    } catch {
      /* storage full or blocked: the demo still works for this visit */
    }
  };
  const storedDevice = (() => {
    try {
      storage?.removeItem(OLD_DEVICE_KEY);
      return storage?.getItem(DEVICE_KEY) as DeviceAvailability | null;
    } catch {
      return null;
    }
  })();

  // Run 59 (Rick): on a phone or tablet the demo starts as that device, with no built-in AI, as it is
  // today; one switch shows a laptop with Gemini Nano. A desktop keeps the simulated Gemini Nano.
  const inHand = handheld(navigator as unknown as NavLike);
  const startDevice: DeviceAvailability = inHand ? 'unsupported' : 'available';

  let controller!: Controller;
  const isOnline = () => controller.state.online.value;
  const engine = new DemoEngine({ isOnline, device: storedDevice && VALID_DEVICES.includes(storedDevice) ? storedDevice : startDevice });
  const repo = new DemoRepo(loadSnapshot(storage), { isOnline, save });
  const evidence = new SafeEvidenceStore();

  controller = createController({
    engine,
    repo,
    evidence,
    storage,
    network: { disable: async () => {}, enable: async () => repo.kick() },
    journal: safeJournal(),
    handoff: new IdbHandoffStore(),
    // A teammate's laptop with Gemini Nano (simulated), offline: it never reaches the cloud.
    teamLaptopEngine: () => new DemoEngine({ isOnline: () => false, device: 'available' }),
  });
  const { state, actions } = controller;

  window.addEventListener('online', () => {
    actions.setOnline(true);
    repo.kick();
  });
  window.addEventListener('offline', () => actions.setOnline(false));

  let unsubs: (() => void)[] = [];
  const activate = (inc: Incident) => {
    unsubs.forEach((u) => u());
    actions.setIncident(inc);
    unsubs = [
      repo.watchReports(inc.id, (r, full) => actions.setReports(r, full)),
      repo.watchOwnReports(inc.id, DEMO_UID, (r) => actions.setOwnReports(r)),
      repo.watchSitreps(inc.id, (s) => actions.setSitreps(s)),
    ];
  };

  actions.setUser(DEMO_UID);
  activate(repo.incident);
  void actions.refreshDevice();
  void actions.recoverInterrupted(); // an assessment a closed tab never finished
  repo.kick(400); // anything left "waiting to sync" from a previous visit

  // A teammate's report arrives through the (simulated) realtime listener once, a little after opening. Run 113: a
  // reading pause after the visitor's first card, if that comes first; its notice stays until opened, closed or left (Arrival).
  let teammateTimer: ReturnType<typeof setTimeout> | undefined;
  let teammateDue = 0;
  // Before the visitor's first card a phone's notice would cover what they are about to press (Assess an example,
  // the note, Hybrid AI's buttons), so it waits for that card; the report itself still lands in the queue on time.
  let held: string | null = null;
  let raiseTimer: ReturnType<typeof setTimeout> | undefined;
  const hasCard = () => state.reports.value.some((r) => r.authorUid === DEMO_UID && r.ai.status === 'done');
  // Run 115: one floating message at a time. The notice waits while a request runs or a toast is up: at 1440 the second
  // opinion's toast and the notice sat side by side over the card.
  const due = signal<string | null>(null);
  effect(() => {
    if (due.value && !state.busy.value.size && !state.toasts.value.length) [arrived.value, due.value] = [due.value, null];
  });
  const raise = (id: string, ms: number) => {
    held = null;
    clearTimeout(raiseTimer);
    raiseTimer = setTimeout(() => (due.value = id), ms);
  };
  const scheduleTeammate = (ms: number) => {
    clearTimeout(teammateTimer);
    teammateDue = Date.now() + ms;
    teammateTimer = setTimeout(() => {
      if (repo.teammateArrived) return;
      if (!state.online.value) return scheduleTeammate(5000);
      const r = teammateReport(repo.incident.id, Date.now());
      repo.receive(r);
      if (hasCard()) due.value = r.id;
      else held = r.id;
    }, ms);
  };
  if (!repo.teammateArrived) scheduleTeammate(TEAMMATE_DELAY_MS);
  effect(() => {
    const card = hasCard();
    if (card && !repo.teammateArrived && teammateDue - Date.now() > AFTER_CARD_MS) scheduleTeammate(AFTER_CARD_MS);
    if (held && card) raise(held, AFTER_CARD_MS);
  });

  const demo: DemoControls = {
    ui: { Banner: DemoBanner, About: AboutDemo, DevicePicker: SimulatedDevicePicker, Switch: HandheldSwitch, Scripted, Arrival, read: SCRIPTED_READ },
    handheld: inHand,
    stage(t) {
      engine.stage(t);
      actions.toast(
        'info',
        t === 'busy-cloud'
          ? L('Staged: the next cloud request gets "429 Too Many Requests".', 'Preparado: la próxima solicitud a la nube recibe «429 Too Many Requests».')
          : L('Staged: the next on-device assessment takes 20 s, like a first run after Chrome starts.', 'Preparado: la próxima evaluación en el dispositivo tarda 20 s, como la primera tras abrir Chrome.'),
        6000,
      );
    },
    setDevice(d) {
      engine.setDevice(d);
      try {
        storage?.setItem(DEVICE_KEY, d);
      } catch {
        /* ignore */
      }
      void actions.refreshDevice();
    },
    async reset() {
      const mine = state.reports.value.filter((r) => r.authorUid === DEMO_UID);
      await Promise.all(mine.map((r) => evidence.remove(r.id).catch(() => {})));
      repo.replace(seedSnapshot());
      activate(repo.incident);
      actions.resetLedger();
      actions.setOverride('auto');
      actions.setSessionConsent('unknown');
      if (state.simulatedOffline.value) await actions.setSimulatedOffline(false);
      state.lastAssessedId.value = null;
      actions.clearExtraction();
      state.sitrep.value = null;
      restartTour();
      demo.setDevice(startDevice);
      held = null;
      clearTimeout(raiseTimer);
      arrived.value = null;
      scheduleTeammate(TEAMMATE_DELAY_MS);
      actions.toast(
        'success',
        inHand === 'phone'
          ? L('Demo reset: fresh incident, empty ledger, this phone with no built-in AI (simulated).', 'Demo reiniciada: incidente nuevo, registro vacío, este teléfono sin IA integrada (simulado).')
          : inHand === 'tablet'
            ? L('Demo reset: fresh incident, empty ledger, this tablet with no built-in AI (simulated).', 'Demo reiniciada: incidente nuevo, registro vacío, esta tableta sin IA integrada (simulado).')
            : L('Demo reset: fresh incident, empty ledger, Gemini Nano (simulated) ready.', 'Demo reiniciada: incidente nuevo, registro vacío, Gemini Nano (simulado) listo.'),
      );
    },
  };

  const renderApp = () =>
    render(
      <ControllerContext.Provider value={controller}>
        <App
          appCheck="Simulated (demo mode)"
          projectId="none (demo, no backend)"
          shareUrl=""
          demo={demo}
          onNewIncident={(name) => {
            const inc: Incident = { id: `demo${Date.now().toString(36)}`, name, createdAt: Date.now(), createdBy: DEMO_UID };
            void repo.createIncident(inc).then(() => activate(inc));
          }}
          onJoinIncident={() =>
            actions.toast(
              'info',
              L(
                'Joining a teammate’s incident needs the full Firebase version. This demo has one shared incident.',
                'Para unirse al incidente de otra persona hace falta la versión completa con Firebase. Esta demo tiene un solo incidente compartido.',
              ),
            )
          }
        />
      </ControllerContext.Provider>,
      root,
    );
  state.incident.subscribe(renderApp);
  keepForOffline();
}

/**
 * Opened on its own (a static host, `npm run preview:demo`), the demo keeps its files for a reload with no signal,
 * as production does. In another page's frame (the preview page) a worker would outlive its republishes.
 */
function keepForOffline() {
  try {
    if (window.self !== window.top || !('serviceWorker' in navigator)) return;
    addEventListener('load', () => void navigator.serviceWorker.register('./sw.js').catch(() => {}), { once: true });
  } catch {
    /* an opaque origin can refuse the check itself */
  }
}

start();
