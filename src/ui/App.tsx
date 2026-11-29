import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ConsentAnswer } from '../app/controller';
import { useController } from './context';
import { CommandView } from './CommandView';
import { FieldView } from './FieldView';
import type { DemoControls } from './Demo';
import { hybridViewLoaded, loadHybridView } from './hybridLoad';
import { loadExportFiles } from './exportLoad';
import { loadHandoff } from './handoffLoad';
import { loadReportDetail } from './reportDetailLoad';
import { isGone, UpdatedLine } from './notLoaded';
import { Tour } from './Tour';
import { currentStep, leaveTourLanding, restartTour, setTourView, tour } from './tourState';
import { setHash, tabFromHash, type Tab } from './frame';
import { Icon } from './icons';
import { L, setUiLang, uiLang } from '../i18n';
import { formatBytes } from '../ai/ledger';
import { isDefined, loadUiSdk } from './sdk/load';
import { loadFonts } from './fonts';

export type { DemoControls } from './Demo';
export type { Tab } from './frame';

export interface AppProps {
  appCheck: string;
  /** App Check runs on reCAPTCHA (Fraud Defense): Google's badge is hidden, so the footer carries its notice. */
  recaptcha?: boolean;
  projectId: string;
  onNewIncident: (name: string) => void;
  /** `name`: known from a hand-off file (otherwise Lantern fetches it). */
  onJoinIncident: (id: string, name?: string) => void;
  shareUrl: string;
  /** Present only in the static demo build. */
  demo?: DemoControls;
}

export function App(props: AppProps) {
  const [tab, setTab] = useState<Tab>(() => tabFromHash() ?? 'field');
  useEffect(() => {
    // Only a view name switches views; other fragments (e.g. #main) leave the view alone.
    const onHash = () => {
      const t = tabFromHash();
      if (t) setTab(t);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const go = (t: Tab) => {
    setHash(t);
    setTab(t);
    window.scrollTo({ top: 0 });
  };
  // Run 59 (Rick): the tour's card shows where a first-time visitor lands, once. Another view picked from
  // the tab bar opens on its own content, the tour folded to its one-line row; the tour's own buttons
  // (Open Command, step 4's receipts) keep it open, as the visitor is following it there.
  const pick = (t: Tab) => {
    if (t !== tab) leaveTourLanding();
    go(t);
  };
  const [about, setAbout] = useState(false);
  useEffect(() => {
    void loadUiSdk();
    loadFonts();
    // Hybrid AI's view, Command's Hand off card and the county's files, fetched now so they are here before anyone opens them (offline too).
    loadHybridView().catch(() => {});
    loadHandoff().catch(() => {});
    loadExportFiles().catch(() => {});
    loadReportDetail().catch(() => {});
  }, []);

  return (
    <div class={`app ${props.demo ? 'is-demo' : ''}`}>
      <a
        class="skip"
        href="#main"
        onClick={(e) => {
          e.preventDefault(); // keep the #view hash; just move focus
          document.getElementById('main')?.focus();
        }}
      >
        {L('Skip to content', 'Ir al contenido')}
      </a>
      {props.demo && <props.demo.ui.Banner onAbout={() => setAbout(true)} />}
      <Header {...props} />
      {props.demo?.handheld && <props.demo.ui.Switch demo={props.demo} />}
      <nav class="tabs" aria-label={L('Views', 'Vistas')}>
        <TabButton tab="field" current={tab} go={pick} icon="camera" label={L('Field', 'Campo')} />
        <TabButton tab="command" current={tab} go={pick} icon="layers" label={L('Command', 'Coordinación')} />
        <TabButton tab="hybrid" current={tab} go={pick} icon="route" label={L('Hybrid AI', 'IA híbrida')} />
      </nav>
      <main id="main" class="main" tabIndex={-1}>
        <Tour tab={tab} go={go} demo={!!props.demo} inHand={props.demo?.handheld ?? null} />
        {tab === 'field' && <FieldView demo={props.demo} />}
        {tab === 'command' && <CommandView demo={!!props.demo} laptop={!!props.demo?.handheld} onOpenIncident={props.demo ? undefined : (id, name) => props.onJoinIncident(id, name)} />}
        {tab === 'hybrid' && <LazyHybrid appCheck={props.appCheck} projectId={props.projectId} demo={props.demo} />}
      </main>
      <footer class="footer muted">
        {tour.value.view === 'hidden' && (
          <p class="footer__tour">
            <button
              type="button"
              class="link-btn"
              onClick={() => {
                // A finished tour starts over; an unfinished one picks up where it was left.
                if (currentStep(tour.value.facts)) setTourView('open');
                else restartTour();
                window.scrollTo({ top: 0 });
              }}
            >
              <Icon name="route" size={14} /> {L('Quick tour', 'Recorrido rápido')}
            </button>
          </p>
        )}
        {L(
          'Lantern · hybrid AI with Firebase AI Logic: Gemini Nano on-device, Gemini in the cloud. AI suggestions support — never replace — trained assessors and official FEMA/local procedures.',
          'Lantern · IA híbrida con Firebase AI Logic: Gemini Nano en el dispositivo, Gemini en la nube. Las sugerencias de la IA apoyan, nunca reemplazan, a evaluadores capacitados y los procedimientos oficiales de FEMA y locales.',
        )}
        {props.recaptcha && (
          <p class="footer__recaptcha">
            {L('This site is protected by reCAPTCHA and the Google ', 'Este sitio está protegido por reCAPTCHA y se aplican la ')}
            <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">
              {L('Privacy Policy', 'Política de privacidad')}
            </a>
            {L(' and ', ' y las ')}
            <a href="https://policies.google.com/terms" target="_blank" rel="noopener noreferrer">
              {L('Terms of Service', 'Condiciones del servicio')}
            </a>
            {L(' apply.', ' de Google.')}
          </p>
        )}
      </footer>
      <ConsentDialog demo={props.demo} />
      {props.demo && about && (
        <props.demo.ui.About
          demo={props.demo}
          close={() => setAbout(false)}
          startTour={() => {
            restartTour();
            go('field');
          }}
        />
      )}
      {props.demo && <props.demo.ui.Arrival go={pick} view={tab} />}
      <Toasts />
    </div>
  );
}

function TabButton({ tab, current, go, icon, label }: { tab: Tab; current: Tab; go: (t: Tab) => void; icon: 'camera' | 'layers' | 'route'; label: string }) {
  const c = useController();
  const badge = tab === 'field' ? c.derived.awaitingAi.value : tab === 'command' ? 0 : 0;
  // "Field view", not "Field": an AI agent finds controls by the words of their names, and "Field"
  // would also name the field note. The badge stays out of the name and describes the button instead.
  return (
    <ui-button>
      <button
        type="button"
        class={`tab ${current === tab ? 'is-on' : ''}`}
        aria-label={L(`${label} view`, `Vista ${label}`)}
        aria-describedby={badge > 0 ? `tab-${tab}-badge` : undefined}
        aria-current={current === tab ? 'page' : undefined}
        onClick={() => go(tab)}
      >
        <Icon name={icon} size={17} />
        <span>{label}</span>
        {badge > 0 && (
          <span class="tab__badge" id={`tab-${tab}-badge`} aria-label={L(`${badge} awaiting AI`, `${badge} esperando IA`)}>
            {badge}
          </span>
        )}
      </button>
    </ui-button>
  );
}

/**
 * On a phone the header scrolls away with the page, and its status row takes two lines while offline
 * or waiting to sync. When the row changes height out of sight above the screen (back online, all
 * synced), everything below it jumped by that much: 38 px at 390 px, enough to slide the quick tour's
 * header off the top. Chromium's scroll anchoring didn't make up for it here, and Safari has none, so
 * scroll by the same amount, unless the browser already has. Desktop keeps the header on screen.
 */
function useSteadyBelow(ref: { current: HTMLElement | null }) {
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let height = el.offsetHeight;
    let lastY = window.scrollY;
    const onScroll = () => {
      lastY = window.scrollY;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(() => {
      const next = el.offsetHeight;
      const delta = next - height;
      height = next;
      if (delta && Math.abs(window.scrollY - lastY) < 1 && el.getBoundingClientRect().bottom <= 0) window.scrollTo(0, window.scrollY + delta);
      lastY = window.scrollY;
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', onScroll);
    };
  }, []);
}

function Header(props: AppProps) {
  const { state, derived } = useController();
  const online = state.online.value;
  const d = state.device.value;
  const pending = derived.pendingSync.value;
  const progress = state.downloadProgress.value;
  const [menu, setMenu] = useState(false);
  const pillsRef = useRef<HTMLDivElement>(null);
  useSteadyBelow(pillsRef);

  const aiText =
    d === 'available'
      ? L('On-device AI ready', 'IA en el dispositivo lista')
      : progress !== null || d === 'downloading'
          ? L('Downloading AI', 'Descargando IA')
          : d === 'downloadable'
            ? L('On-device AI: not set up', 'IA en el dispositivo: sin instalar')
            : L('Cloud AI only', 'Solo IA en la nube');

  return (
    <header class="topbar">
      <div class="brand">
        <span class="brand__mark" aria-hidden="true">
          <Icon name="lantern" size={22} />
        </span>
        <div class="brand__text">
          {/* The page's one h1 (screen-reader users jump to it); styled as before. */}
          <h1 class="brand__name">Lantern</h1>
          <ui-popover open={menu} onopenchange={(e) => setMenu(e.detail.value)}>
            <ui-popover-trigger>
              <button type="button" class="brand__incident" onClick={() => !isDefined('ui-popover') && setMenu(!menu)}>
                {state.incident.value?.name ?? L('No incident', 'Sin incidente')} <Icon name="chevronDown" size={14} />
              </button>
            </ui-popover-trigger>
            <IncidentMenu {...props} open={menu} close={() => setMenu(false)} />
          </ui-popover>
        </div>
        <LangSwitch />
      </div>
      <div class="pills" role="status" aria-live="polite" ref={pillsRef}>
        {/* Phones (CSS): online is the icon alone (its word stays for screen readers), so the three
            pills keep to one row at 360 px in Spanish; offline always shows its word. */}
        <span class={`pill pill--net ${online ? 'is-ok' : 'is-off'}`}>
          <Icon name={online ? 'wifi' : 'wifiOff'} size={15} />
          <span class="pill__text">{online ? L('Online', 'En línea') : state.simulatedOffline.value ? L('Offline (simulated)', 'Sin conexión (simulado)') : L('Offline', 'Sin conexión')}</span>
        </span>
        <a class={`pill ${d === 'available' ? 'is-device' : 'is-muted'}`} href="#hybrid">
          <Icon name={d === 'available' || d === 'downloadable' ? 'chip' : progress !== null || d === 'downloading' ? 'download' : 'cloud'} size={15} />
          <span>
            {d === 'available' ? (
              // Phones (CSS) drop "ready": the green chip already says it.
              <>
                <span class="pill__long">{aiText}</span>
                <span class="pill__short">{L('On-device AI', 'IA en el dispositivo')}</span>
              </>
            ) : (
              aiText
            )}
            {/* The percentage is visual only: this row is a live region, and a screen reader
                shouldn't read out every step of a download (the tour's progress bar has the value). */}
            {d !== 'available' && progress !== null && <span aria-hidden="true"> {Math.round(progress * 100)}%</span>}
          </span>
        </a>
        <span class={`pill ${pending ? 'is-pending' : 'is-ok'}`}>
          <Icon name={pending ? 'sync' : 'checkCircle'} size={15} />
          <span>{pending ? L(`${pending} waiting to sync`, `${pending} por sincronizar`) : L('All synced', 'Sincronizado')}</span>
        </span>
      </div>
    </header>
  );
}

/** On ui-sdk's Popover: placed under its trigger, Escape or a press outside closes it, and focus returns. */
function IncidentMenu({ onNewIncident, onJoinIncident, shareUrl, open, close }: AppProps & { open: boolean; close: () => void }) {
  const { state, actions } = useController();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  return (
    <ui-popover-content
      class={`popover ${open ? 'is-open' : ''}`}
      side="bottom"
      align="start"
      side-offset={8}
      collision-padding={12}
      onKeyDown={(e) => !isDefined('ui-popover') && e.key === 'Escape' && close()}
    >
      <ui-popover-title class="sr-only">{L('Incident', 'Incidente')}</ui-popover-title>
      {/* The header cuts a long name to one line (always on a narrow phone); here it is whole. */}
      {open && <p class="popover__name">{state.incident.value?.name ?? L('No incident', 'Sin incidente')}</p>}
      <div class="popover__section">
        <span class="field__label">{L('Share this incident with your team', 'Comparta este incidente con su equipo')}</span>
        {shareUrl ? (
          <div class="copy">
            <input readOnly value={shareUrl} aria-label={L('Share link', 'Enlace para compartir')} onFocus={(e) => (e.target as HTMLInputElement).select()} />
            <button
              type="button"
              class="btn btn--sm"
              onClick={() => {
                const blocked = () => actions.toast('info', L('Copying is blocked here. Select the link and copy it.', 'Aquí no se puede copiar. Seleccione el enlace y cópielo.'));
                try {
                  if (!navigator.clipboard) return blocked();
                  navigator.clipboard.writeText(shareUrl).then(() => actions.toast('success', L('Link copied.', 'Enlace copiado.')), blocked);
                } catch {
                  blocked();
                }
              }}
            >
              <Icon name="link" size={14} /> {L('Copy', 'Copiar')}
            </button>
          </div>
        ) : (
          <p class="muted popover__note">
            {L(
              'In the Firebase version each incident has a share link that teammates open to join. This demo has one shared incident.',
              'En la versión con Firebase, cada incidente tiene un enlace que el equipo abre para unirse. Esta demo tiene un solo incidente compartido.',
            )}
          </p>
        )}
      </div>
      <form
        class="popover__section"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) {
            onNewIncident(name.trim().slice(0, 80));
            close();
          }
        }}
      >
        <label class="field">
          <span class="field__label">{L('Start a new incident', 'Iniciar un incidente nuevo')}</span>
          <input value={name} placeholder={L('e.g. Passaic River flood — Nov 14', 'p. ej. Inundación del río Passaic — 14 nov')} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </label>
        <button type="submit" class="btn btn--sm btn--primary" disabled={!name.trim()}>
          {L('Create', 'Crear')}
        </button>
      </form>
      <form
        class="popover__section"
        onSubmit={(e) => {
          e.preventDefault();
          const id = code.trim().split(/[?&]incident=/).pop()?.replace(/[^a-z0-9]/gi, '');
          if (id && id.length >= 8) {
            onJoinIncident(id);
            close();
          }
        }}
      >
        <label class="field">
          <span class="field__label">{L('Join with a link or code', 'Unirse con un enlace o código')}</span>
          <input value={code} placeholder={L('Paste a Lantern link', 'Pegue un enlace de Lantern')} onInput={(e) => setCode((e.target as HTMLInputElement).value)} />
        </label>
        <button type="submit" class="btn btn--sm" disabled={code.trim().length < 8}>
          {L('Join', 'Unirse')}
        </button>
      </form>
      <ui-popover-close>
        <button type="button" class="popover__close" aria-label={L('Close', 'Cerrar')} onClick={() => !isDefined('ui-popover') && close()}>
          <Icon name="x" size={16} />
        </button>
      </ui-popover-close>
    </ui-popover-content>
  );
}

/** Interface language: shows the language you can switch to, in that language. */
function LangSwitch() {
  const { actions } = useController();
  const es = uiLang.value === 'es';
  const next = es ? 'en' : 'es';
  return (
    <button
      type="button"
      class="lang-switch"
      lang={es ? 'en' : 'es'}
      aria-label={es ? 'Switch the interface to English' : 'Cambiar la interfaz a español'}
      title={es ? 'Switch the interface to English' : 'Cambiar la interfaz a español'}
      onClick={() => {
        setUiLang(next);
        // Someone who switches to Spanish most likely writes notes in Spanish too (the note picker stays independent).
        void actions.setNoteLanguage(next);
      }}
    >
      <Icon name="globe" size={15} />
      <span>{es ? 'English' : 'Español'}</span>
    </button>
  );
}

/** Hybrid AI's view: at once when its code is here, else a line until it is (or a way to try again). */
function LazyHybrid(props: { appCheck: string; projectId: string; demo?: DemoControls }) {
  const [mod, setMod] = useState(hybridViewLoaded);
  const [failed, setFailed] = useState<false | 'offline' | 'gone'>(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (mod || failed === 'gone') return;
    let live = true;
    const load = () => {
      setFailed(false);
      loadHybridView().then(
        (m) => live && setMod(m),
        (e: unknown) => live && setFailed(isGone(e) ? 'gone' : 'offline'),
      );
    };
    load();
    window.addEventListener('online', load);
    return () => {
      live = false;
      window.removeEventListener('online', load);
    };
    // Gone (Lantern was published again): no retry can help, so it stops listening for the signal.
  }, [mod, tries, failed === 'gone']);
  if (mod) return <mod.HybridView {...props} />;
  return (
    <div class="hybrid-grid">
      {failed === 'gone' ? (
        <UpdatedLine />
      ) : failed ? (
        <p role="alert">
          {L("Hybrid AI couldn't load (no connection?). ", 'IA híbrida no se pudo cargar (¿sin conexión?). ')}
          <button type="button" class="link-btn" onClick={() => setTries((n) => n + 1)}>
            {L('Try again', 'Reintentar')}
          </button>
        </p>
      ) : (
        <p class="muted" role="status">
          {L('Opening Hybrid AI…', 'Abriendo IA híbrida…')}
        </p>
      )}
    </div>
  );
}

/**
 * Photos leave the device only after a yes, asked on ui-sdk's Alert Dialog: modal, focus starts on
 * "Keep on device", and a press outside never answers. Escape answers "keep on device".
 * An agent driving the page (WebMCP) may not say yes on its own: the yes buttons need a person.
 */
function ConsentDialog({ demo }: { demo?: DemoControls }) {
  const { state, actions } = useController();
  const req = state.consentRequest.value;
  // Where focus was when the question opened (Try now, Second opinion, Assess), read before the dialog
  // mounts and takes it. A question the team's policy closes gets no press inside it, so nothing
  // hands focus back: do that here, unless something on the page already has it.
  const opener = useRef<HTMLElement | null>(null);
  if (req && !opener.current) opener.current = document.activeElement as HTMLElement | null;
  useLayoutEffect(() => {
    if (req) return;
    const back = opener.current;
    opener.current = null;
    if (!back || back === document.body) return;
    // Lost: on the page itself, or still in the closing dialog (ui-sdk portals it, so it may go a frame later).
    const restore = () => {
      const a = document.activeElement;
      if (back.isConnected && (!a || a === document.body || !a.isConnected || !!a.closest('.modal'))) back.focus({ preventScroll: true });
    };
    restore();
    requestAnimationFrame(restore);
  }, [req]);
  if (!req) return null;
  const n = req.photos;
  const answer = (a: ConsentAnswer) => () => !isDefined('ui-alert-dialog') && actions.answerConsent(a);
  const sends = L(`Sends ${n === 1 ? 'a photo' : `${n} photos`} of a damaged home to Gemini in the cloud`, `Envía ${n === 1 ? 'una foto' : `${n} fotos`} de una casa dañada a Gemini en la nube`);
  return (
    <ui-alert-dialog
      open
      onopenchange={(e) => {
        if (e.detail.value) return;
        const v = e.detail.returnValue;
        actions.answerConsent(v === 'once' || v === 'session' ? v : 'deny');
      }}
    >
      <ui-alert-dialog-content class="modal" onKeyDown={(e) => !isDefined('ui-alert-dialog') && e.key === 'Escape' && actions.answerConsent('deny')}>
        <div class="modal__panel">
          <span class="modal__icon">
            <Icon name="lock" size={22} />
          </span>
          <ui-alert-dialog-title class="modal__title">
            {L(`Send ${n === 1 ? 'this photo' : `these ${n} photos`} to the cloud?`, `¿Enviar ${n === 1 ? 'esta foto' : `estas ${n} fotos`} a la nube?`)}
          </ui-alert-dialog-title>
          <ui-alert-dialog-description class="modal__body">
            {/* Run 55: the cost of a yes, as a figure, before it is given; the no's beside it. */}
            {req.bytes !== undefined && (
              <span class="modal__size">
                <Icon name="cloud" size={15} />
                {L(
                  `A yes sends ${formatBytes(req.bytes)}: ${n === 1 ? 'the photo' : `the ${n} photos`} and the redacted note. A no: 0 B.`,
                  `Un sí envía ${formatBytes(req.bytes)}: ${n === 1 ? 'la foto' : `las ${n} fotos`} y la nota sin datos personales. Un no: 0 B.`,
                )}
              </span>
            )}
            {req.task === 'secondOpinion'
              ? L('A second opinion uses a larger Gemini model in the cloud. ', 'Una segunda opinión usa un modelo Gemini más grande en la nube. ')
              : `${req.plan.lead ?? req.plan.reason}. `}
            {L(
              "Photos would be sent to Google's Gemini API through Firebase AI Logic for this analysis only. They are not stored by Lantern. The note is redacted first (names Lantern detects, phone numbers, emails, house numbers).",
              'Las fotos se enviarían a la API de Gemini de Google mediante Firebase AI Logic solo para este análisis. Lantern no las guarda. Antes se ocultan datos de la nota (nombres que Lantern detecta, teléfonos, correos y números de casa).',
            )}
          </ui-alert-dialog-description>
          {demo && <demo.ui.Scripted ask />}
          <div class="modal__actions">
            <ui-alert-dialog-close value="deny">
              <button type="button" class="btn" onClick={answer('deny')}>
                {L('Keep on device', 'Mantener en el dispositivo')}
                {req.task === 'triage' ? L(' (assess later)', ' (evaluar después)') : ''}
              </button>
            </ui-alert-dialog-close>
            <ui-alert-dialog-close value="once" data-agent-confirm={sends}>
              <button type="button" class="btn btn--primary" onClick={answer('once')}>
                {L(`Send ${n === 1 ? 'photo' : 'photos'} once`, `Enviar ${n === 1 ? 'la foto' : 'las fotos'} una vez`)}
              </button>
            </ui-alert-dialog-close>
            <ui-alert-dialog-close value="session" data-agent-confirm={L('Lets photos go to Gemini in the cloud without asking, for the rest of this session', 'Permite enviar fotos a Gemini en la nube sin preguntar durante el resto de esta sesión')}>
              <button type="button" class="link-btn" onClick={answer('session')}>
                {L('Allow for this session', 'Permitir en esta sesión')}
              </button>
            </ui-alert-dialog-close>
          </div>
        </div>
      </ui-alert-dialog-content>
    </ui-alert-dialog>
  );
}

function Toasts() {
  const { state } = useController();
  return (
    <div class="toasts" role="status" aria-live="polite">
      {state.toasts.value.map((t) => (
        <div key={t.id} class={`toast toast--${t.kind}`}>
          <Icon name={t.kind === 'success' ? 'checkCircle' : t.kind === 'error' || t.kind === 'warn' ? 'alert' : 'sparkle'} size={16} />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

export function SetupScreen() {
  return (
    <div class="setup">
      <div class="setup__card">
        <span class="brand__mark brand__mark--lg" aria-hidden="true">
          <Icon name="lantern" size={30} />
        </span>
        <h1>Lantern needs a Firebase project</h1>
        <p>
          Lantern runs AI through <strong>Firebase AI Logic</strong> (Gemini Nano on-device, Gemini in the cloud). Connect it to your project to start:
        </p>
        <ol>
          <li>
            Copy <code>.env.example</code> to <code>.env.local</code> and paste your web app config from Firebase console → Project settings.
          </li>
          <li>
            For local testing set <code>VITE_APPCHECK_DEBUG=true</code>, open the browser console, and register the printed debug token in Firebase console → App
            Check.
          </li>
          <li>
            Restart <code>npm run dev</code>. On Firebase Hosting, the config is detected automatically.
          </li>
        </ol>
        <p class="muted">Full steps are in the README.</p>
      </div>
    </div>
  );
}
