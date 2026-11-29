import { useEffect, useRef, useState } from 'preact/hooks';
import { formatBytes, formatMs } from '../ai/ledger';
import type { Controller } from '../app/controller';
import type { ReportView } from '../data/repoCore';
import type { Handheld } from '../demo/handheld';
import { byUrgency, isRanked, rankedTriage, urgencyScore, urgencyTier, type UrgencyTier } from '../data/stats';
import { count, L, label, setUiLang, uiLang } from '../i18n';
import { BadNight, BeforeAfter, BeforeAfterLine } from './beforeAfter';
import { useController } from './context';
import { requestPayloadPreview } from './CommandView';
import { requestExample } from './FieldView';
import type { Tab } from './frame';
import { Icon } from './icons';
import { lastFocusedElement, useKeepFocus } from './keepFocus';
import { downloadNote, onDeviceWords, whereRan } from './parts';
import { photoClause } from './photoRule';
import { ownPhotos } from './ownPhotos';
import { loadHybridView } from './hybridLoad';
import { scrollToSettled, spotlight, stickyHeaderBottom } from './spotlight';
import {
  currentStep,
  doneCount,
  stepNumber,
  offlinePhase,
  onAssessed,
  onConnectivity,
  onSitrepDone,
  onView,
  restartTour,
  setTourView,
  stepDone,
  tour,
  TOUR_STEPS,
  updateFacts,
  type TourStep,
} from './tourState';

/** Sample drawings the tour uses: step 1 the flooded home, step 2 the tree on the roof. */
const FLOOD = 0;
const TREE = 1;

/**
 * The queue's top report in the tour's lead (run 46): what Lantern is for, shown with this incident's own
 * data before any step. Its tier chip and street as Command's priority queue shows them (never a name or
 * house number: the street is the report's area), *someone trapped* when that is in its needs, and
 * *Sample* for a practice report. Words only: the queue itself is step 3.
 */
function QueueTop({ report, why = false, sampleSaid = false }: { report: ReportView; why?: boolean; sampleSaid?: boolean }) {
  const tier = urgencyTier(urgencyScore(report));
  const trapped = why && !!rankedTriage(report)?.needs.includes('trapped');
  return (
    <>
      <span class={`tier tier--${tier}`}>{tierWord(tier)}</span>{' '}
      <span class="tour__first-area">{report.area || L('Unspecified area', 'Zona sin indicar')}</span>
      {trapped && L(' · someone trapped', ' · persona atrapada')}
      {report.sample && !sampleSaid && L(' · Sample', ' · Muestra')}
    </>
  );
}

const tierWord = (t: UrgencyTier) => L(t, { critical: 'crítico', high: 'alto', medium: 'medio', low: 'bajo' }[t]);

function stepTitle(s: TourStep): string {
  return {
    assess: L('Assess a home', 'Evalúe una casa'),
    offline: L('Lose the signal', 'Quédese sin señal'),
    command: L('See the big picture', 'Vea el panorama'),
    inspect: L('Check the receipts', 'Revise los recibos'),
  }[s];
}

/**
 * Quick tour (see tour.ts). Always mounted, so it keeps checking steps off even while minimized;
 * it renders nothing once hidden.
 */
/** inHand: the demo opened on a phone or tablet, where it starts with no built-in AI (run 59). */
export function Tour({ tab, go, demo, inHand = null }: { tab: Tab; go: (t: Tab) => void; demo: boolean; inHand?: Handheld | null }) {
  useTourFacts(tab);
  const t = tour.value;
  const facts = t.facts;
  const step = currentStep(facts);
  const done = doneCount(facts);
  const { state, derived, actions } = useController();
  // Run 46: the outcome on the first look, live: the report the team's queue (Command) ranks first.
  const first = done === 0 ? byUrgency(state.incidentReports.value.filter(isRanked))[0] : undefined;
  // Run 47: a first visit to the hosted app is a new, empty incident, so there is no queue to name.
  // Offer what Command offers there (gated the same way): the sample teams' practice reports, marked
  // Sample, kept in this browser. One tap, and the line above names the queue's top report.
  const offer = done === 0 && !first && !!state.incident.value && state.practiceCount.value === 0 && derived.teamReports.value === 0 && !ownPhotos.value;
  const tryPractice = () => {
    actions.addPracticeReports();
    // The button goes; the line that replaces it takes focus, so a screen reader reads who is first.
    requestAnimationFrame(() => sectionRef.current?.querySelector<HTMLElement>('.tour__top')?.focus({ preventScroll: true }));
  };
  // Reading these here re-renders the tour when they change.
  void uiLang.value;
  const sectionRef = useRef<HTMLElement>(null);
  // Step 2 has a stop halfway: assessed with no signal, the next move is bringing the signal back.
  // The pill counts it as a milestone too, so a phone user under the result isn't left to find it.
  const midway = step === 'offline' && !!facts.offlineAssessed;
  // Finishing counts too: step 4 lands on the request log, far below the finished card.
  const nudge = useNextNudge(done * 2 + (midway ? 1 : 0), t.view === 'open', sectionRef, step ? 900 : FINISH_CHECK_MS);
  useFocusNextAfterAction(sectionRef);

  if (t.view === 'hidden') return null;

  const progressText = step ? L(`Step ${stepNumber(step)} of 4`, `Paso ${stepNumber(step)} de 4`) : L('All 4 done', 'Los 4 listos');

  if (t.view === 'min') {
    return (
      <section class="tour tour--min" aria-label={L('Quick tour', 'Recorrido rápido')}>
        <button type="button" class="tour__expand" aria-expanded="false" onClick={() => setTourView('open')}>
          <Ring done={done} />
          <span class="tour__min-text">
            <strong>{L('Quick tour', 'Recorrido rápido')}</strong>
            <span>
              {progressText}
              {step ? `: ${stepTitle(step)}` : ''}
            </span>
          </span>
          <Icon name="chevronDown" size={18} />
        </button>
        <CloseButton />
      </section>
    );
  }

  return (
    <>
    {/* A new element when the tour completes: Chromium could leave the old background painted
        behind the header after the class change (seen on desktop in both themes). */}
    <section key={step ? 'tour' : 'tour-done'} ref={sectionRef} class={`tour ${step ? '' : 'is-complete'}`} aria-labelledby="tour-title">
      <header class="tour__head">
        <div class="tour__heading">
          <h2 id="tour-title">{L('Quick tour', 'Recorrido rápido')}</h2>
          <span class="tour__count">
            {progressText}
            {/* Phones only (CSS): their stepper has no labels, so the step's name joins the count
                instead of taking a line of its own. The h3 below still names it for screen readers. */}
            {step && <span class="tour__count-step" aria-hidden="true">: {stepTitle(step)}</span>}
          </span>
        </div>
        {/* Run 106: the demo's bad night, once the first card is in (BadNight). Production's branch is the line as it was. */}
        {import.meta.env.VITE_DEMO === 'true' ? (
          <>
            {facts.assessed && step ? <BadNight /> : null}
            <DeviceChip demo={demo} />
          </>
        ) : (
          <DeviceChip demo={demo} />
        )}
        <div class="tour__tools">
          <button type="button" class="icon-btn" aria-label={L('Minimize the tour', 'Minimizar el recorrido')} title={L('Minimize', 'Minimizar')} onClick={() => setTourView('min')}>
            <span class="icon-btn__bar" aria-hidden="true" />
          </button>
          <CloseButton />
        </div>
      </header>

      {/* Before anything is done: what Lantern is for (run 45: the outcome, who the team reaches first, not
          "a photo and a note into a report", which is the contest brief's own example), answered with the report this
          incident's queue ranks first when it has one (run 46: QueueTop), then the hybrid split itself, the first thing a
          judge reads (on a phone the page's own pitch sits below the form). One lane says what stays on
          the device (0 B sent), the other what the cloud gets and why; they wear the route badges'
          colors and icons, so the On-device and Cloud badges met later read as the same story. It
          describes the design, not this browser: the device chip and the setup line say what this one
          can do. "(in desktop Chrome)" is where Gemini Nano runs at all, true in every state: a phone
          visitor learns it here. The cloud lane says what the glance card says crosses (de-identified
          lines; a photo only with a yes), and why: the coordinator's big picture needs every team's
          reports, which no single device has. The Field view's pitch card leaves out its own two halves while
          this shows. On a phone each lane is one short sentence and the length ("About two minutes")
          is left out, so Assess an example and the photo box stay above the tab bar at 360×640. */}
      {done === 0 && step && (
        <div class="tour__lead">
          {/* Run 115: on a phone in hand, the demo's before and after is the first screen's one focal point (CSS). */}
          {import.meta.env.VITE_DEMO === 'true' ? <BeforeAfterLine /> : null}
          <div class="tour__top" tabIndex={-1}>
            <p class="tour__what">
              <span class="tour__wide">
                {import.meta.env.VITE_DEMO === 'true'
                  ? <BeforeAfter />
                  : L(
                      // Run 48 (Impact): what changes for the person being helped; "who to reach first" is the offer's line.
                      // RICK'S DEFAULT: true because someone trapped is always Critical (stats.ts); a veto rewrites it.
                      'With Lantern, someone trapped where there’s no signal is Critical on the team’s list the moment the signal returns.',
                      'Con Lantern, alguien atrapado donde no hay señal queda como Crítico en la lista del equipo en cuanto vuelve la señal.',
                    )}
                <span class="tour__time">{L(' About two minutes.', ' Unos dos minutos.')}</span>
              </span>
              {first ? (
                <span class="tour__narrow tour__first-line">
                  {/* A practice report on top says so in the label (run 47): *· Sample* after the street cut it to *O.* in Spanish. */}
                  {first.sample ? L('First (sample): ', 'Primero (muestra): ') : L('Who to reach first: ', 'A quién atender primero: ')}
                  <QueueTop report={first} sampleSaid={first.sample} />
                </span>
              ) : offer ? (
                <span class="tour__narrow tour__first-line">
                  {L('Who to reach first: ', 'A quién atender primero: ')}
                  <button type="button" class="link-btn tour__try" onClick={tryPractice}>
                    {L('see a sample queue', 'ver una cola de muestra')}
                  </button>
                </span>
              ) : (
                <span class="tour__narrow">{L('Who to reach first, after a disaster.', 'A quién atender primero tras un desastre.')}</span>
              )}
            </p>
            {first ? (
              <p class="tour__first tour__wide">
                {L('First in the queue now: ', 'Primero en la cola ahora: ')}
                <QueueTop report={first} why />
              </p>
            ) : (
              offer && (
                <p class="tour__first tour__wide">
                  <button type="button" class="link-btn tour__try" onClick={tryPractice}>
                    <Icon name="users" size={15} />
                    {L('See who to reach first, with sample reports', 'Vea a quién atender primero, con informes de muestra')}
                  </button>
                </p>
              )
            )}
          </div>
          <ul class="tour__split" aria-label={L('What stays on the device, and what goes to the cloud', 'Qué se queda en el dispositivo y qué va a la nube')}>
            <li class="is-device">
              <Icon name="chip" size={15} />
              <span>
                <strong class="tour__where is-device">{L('On the device · 0 B sent', 'En el dispositivo · 0 B enviados')}</strong>
                <span class="tour__wide">
                  {' '}
                  {L(
                    'Gemini Nano (in desktop Chrome) reads the photo and the note, even with no signal.',
                    'Gemini Nano (en Chrome de escritorio) lee la foto y la nota, incluso sin señal.',
                  )}
                </span>
                <span class="tour__narrow">{L(': Gemini Nano (in desktop Chrome), even with no signal.', ': Gemini Nano (Chrome de escritorio), aun sin señal.')}</span>
              </span>
            </li>
            <li class="is-cloud">
              <Icon name="cloud" size={15} />
              <span>
                <strong class="tour__where is-cloud">{L('To the cloud · de-identified lines', 'A la nube · sin datos personales')}</strong>
                <span class="tour__wide">
                  {' '}
                  {L(
                    "Gemini in the cloud reads every team's lines and writes the coordinator's big picture, which no single device has. Photos go only with a yes.",
                    'Gemini en la nube lee las líneas de todos los equipos y redacta el panorama del coordinador, que ningún dispositivo ve por sí solo. Las fotos, solo con un sí.',
                  )}
                </span>
                <span class="tour__narrow">{L(": the coordinator's big picture; photos need a yes.", ': el panorama del coordinador; fotos, con un sí.')}</span>
              </span>
            </li>
          </ul>
        </div>
      )}

      <ol class="tour__steps" aria-label={L('Tour steps', 'Pasos del recorrido')}>
        {TOUR_STEPS.map((s, i) => {
          const ok = stepDone(s, facts);
          const now = s === step;
          return (
            <li key={s} class={`${ok ? 'is-done' : ''} ${now ? 'is-now' : ''}`} aria-current={now ? 'step' : undefined}>
              <span class="tour__dot" aria-hidden="true">
                {ok ? <Icon name="check" size={13} /> : i + 1}
              </span>
              <span class="tour__label">
                {stepTitle(s)}
                {ok && <span class="sr-only">{L(' (done)', ' (listo)')}</span>}
              </span>
            </li>
          );
        })}
      </ol>

      {step && <DeviceSetup demo={demo} brief={facts.assessed} inHand={inHand} />}

      {step ? <StepBody step={step} tab={tab} go={go} laptop={!!inHand} /> : <Finish laptop={!!inHand} />}
    </section>
    {nudge.show && (
      <button type="button" class="tour-nudge" onClick={nudge.go}>
        <Icon name="checkCircle" size={16} />
        {step ? (
          <span>
            {midway ? L('Saved with no signal', 'Guardado sin señal') : L(`Step ${done} done`, `Paso ${done} listo`)} ·{' '}
            <strong>{L('Next:', 'Siguiente:')}</strong> {midway ? L('back online', 'volver a conectarse') : stepTitle(step)}
          </span>
        ) : (
          <span>
            {L('All 4 done', 'Los 4 listos')} · <strong>{L('See the summary', 'Ver el resumen')}</strong>
          </span>
        )}
        <Icon name="arrowUp" size={16} />
      </button>
    )}
    </>
  );
}

/**
 * When a step (or step 2's halfway stop) checks itself off while the tour card is scrolled out of
 * view (on a phone the result appears far below it), a pill at the top of the screen says so and
 * brings the next step back. Finishing the tour from step 4's button lands on the request log, so
 * there the pill brings back the finished card's summary. It goes away as soon as the card (the finished
 * card's summary, below the sticky header) is on screen again.
 * `progress` only ever grows within a run of the tour.
 */
function useNextNudge(progress: number, active: boolean, ref: { current: HTMLElement | null }, delay: number) {
  const [show, setShow] = useState(false);
  const last = useRef(progress);
  useEffect(() => {
    const grew = progress > last.current;
    last.current = progress;
    if (!active) return setShow(false);
    if (!grew) return;
    // Wait for the scroll that follows an assessment (the result is brought into view) to settle.
    const timer = setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const summary = el.querySelector('.tour__finish .tour__now');
      // The finished card can show only its buttons below the sticky header, with its summary behind it.
      const summaryHidden = !!summary && summary.getBoundingClientRect().bottom <= stickyHeaderBottom();
      if (r.bottom < 40 || r.top > window.innerHeight - 40 || summaryHidden) setShow(true);
    }, delay);
    return () => clearTimeout(timer);
  }, [progress, active]);
  useEffect(() => {
    const el = ref.current;
    if (!show || !el || typeof IntersectionObserver === 'undefined') return;
    const summary = el.querySelector('.tour__finish .tour__now');
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting && e.intersectionRatio > 0.3)) setShow(false);
    }, { threshold: [0, 0.3, 0.6], rootMargin: summary ? `-${Math.round(stickyHeaderBottom())}px 0px 0px 0px` : '0px' });
    io.observe(summary ?? el);
    return () => io.disconnect();
  }, [show]);
  const go = () => {
    setShow(false);
    const el = ref.current;
    if (!el) return;
    scrollToSettled(el, stickyHeaderBottom() + 12);
    // Hand keyboard and screen-reader users straight to the next step's button (a finished tour: its Close).
    (el.querySelector<HTMLElement>('.tour__go') ?? el.querySelector<HTMLElement>('.tour__finish .btn--primary'))?.focus({ preventScroll: true });
  };
  return { show, go };
}

/** The finished tour's pill waits for step 4's scroll to the receipts (scrollToSettled's last look is at 2.2 s). */
const FINISH_CHECK_MS = 2400;
/** Where the request log's (or the ledger's) top lands below the sticky header: room for the pill above it. */
const LOG_LANDING_GAP_PX = 64;

/**
 * Step 4 is *Check the receipts*, but the request log is the Hybrid AI view's sixth card: the first
 * receipt was 2,000 to 4,100 px down the page at every size measured, desktop included. So the
 * step's button lands on the log, with the newest receipt open (its *Why* shows only when open) and
 * focus on its toggle. The view mounts on the next render, so this looks for the log for a few frames.
 *
 * Receipts last only until the page is reloaded or closed; the privacy ledger is saved. After a
 * reload between steps 3 and 4 the log was empty and this scrolled 3,600 px down to it, so with no
 * receipt it lands on the ledger instead (the step's other half), focus on its title.
 */
function showReceipts() {
  let frames = 0;
  const look = () => {
    const log = document.getElementById('log');
    if (!log) {
      if (++frames < 30) requestAnimationFrame(look);
      return;
    }
    const toggle = log.querySelector<HTMLButtonElement>('.receipt__toggle');
    if (!toggle) {
      const ledger = document.getElementById('ledger');
      if (!ledger) return;
      scrollToSettled(ledger, stickyHeaderBottom() + LOG_LANDING_GAP_PX);
      document.getElementById('ledger-title')?.focus({ preventScroll: true });
      return;
    }
    scrollToSettled(log, stickyHeaderBottom() + LOG_LANDING_GAP_PX);
    if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
    toggle.focus({ preventScroll: true });
  };
  requestAnimationFrame(look);
}

/** When the visitor last pressed a step's own button. */
let lastActionAt = 0;

/**
 * *Back online* removes its own button, so focus falls to the page. For a few seconds after a step's
 * button runs, hand focus to the next step's button once it shows (keyboard and screen-reader users
 * keep their place). Only when focus fell from a step's button: when the step's action moved focus
 * on (an example fills the form and focuses Assess), whatever happens next is that control's business.
 * preventScroll: the page stays where the visitor is.
 */
function useFocusNextAfterAction(ref: { current: HTMLElement | null }) {
  useEffect(() => {
    if (Date.now() - lastActionAt > 6000) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      if (!lastFocusedElement()?.classList.contains('tour__go')) return;
      ref.current?.querySelector<HTMLElement>('.tour__go')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  });
}

function CloseButton() {
  return (
    <button
      type="button"
      class="icon-btn"
      aria-label={L('Hide the tour', 'Ocultar el recorrido')}
      title={L('Hide (Quick tour in the footer brings it back)', 'Ocultar (Recorrido rápido, al pie de la página, lo vuelve a mostrar)')}
      onClick={() => setTourView('hidden')}
    >
      <Icon name="x" size={16} />
    </button>
  );
}

/** A small progress ring: 4 segments. */
function Ring({ done }: { done: number }) {
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    // The arc alone: a count inside it ("1/4", steps done) read against "Step 2 of 4" beside it.
    <svg class="tour__ring" width="36" height="36" viewBox="0 0 36 36" aria-hidden="true" data-done={done}>
      <circle cx="18" cy="18" r={r} class="tour__ring-bg" />
      <circle cx="18" cy="18" r={r} class="tour__ring-fg" stroke-dasharray={`${(c * done) / 4} ${c}`} transform="rotate(-90 18 18)" />
    </svg>
  );
}

function DeviceChip({ demo }: { demo: boolean }) {
  const { state } = useController();
  if (state.device.value !== 'available') return null;
  return (
    <span class="tour__chip">
      <Icon name="chip" size={14} /> {demo ? L('Gemini Nano on (simulated)', 'Gemini Nano activo (simulado)') : L('Gemini Nano on this device', 'Gemini Nano en este dispositivo')}
    </span>
  );
}

/** Shown while the on-device model isn't ready: what that means for the tour, and the fix. */
/** brief: after the first assessment, a browser that can't run the model only needs a one-line reminder. */
function DeviceSetup({ demo, brief, inHand }: { demo: boolean; brief: boolean; inHand: Handheld | null }) {
  const { state, actions } = useController();
  const d = state.device.value;
  const progress = state.downloadProgress.value;
  const rule = photoClause(state.policy.value.policy.cloudPhotoPolicy, state.sessionConsent.value, state.override.value);
  // Hybrid AI's On-device override: no cloud path at all until Gemini Nano is ready here.
  const kept = state.override.value === 'device';
  const line = useRef<HTMLDivElement>(null);
  // Download and Show progress go once the download shows its progress, and the whole line goes once
  // Gemini Nano is ready: focus moves to the line (its button, if it came back after a refusal), then
  // to the next step's button.
  useKeepFocus('tour-device', () => [
    line.current?.querySelector<HTMLElement>('.btn'),
    line.current,
    document.querySelector<HTMLElement>('.tour .tour__go'),
  ]);
  if (d === 'available') return null;
  const sim = demo ? L(' (simulated)', ' (simulado)') : '';

  if (progress !== null || d === 'downloading') {
    const pct = progress === null ? null : Math.round(progress * 100);
    const note = downloadNote(progress, state.downloadStalled.value);
    return (
      <div class="tour__device" ref={line} tabIndex={-1} data-focus-group="tour-device">
        <Icon name="download" size={16} />
        <div>
          <p>
            <strong>
              {note?.kind === 'finishing' ? L('Setting up Gemini Nano', 'Preparando Gemini Nano') : L('Downloading Gemini Nano', 'Descargando Gemini Nano')}
              {sim}
              {pct !== null && note?.kind !== 'finishing' ? ` · ${pct}%.` : '…'}
            </strong>{' '}
            {note
              ? note.text
              : L(
                  'Keep going: anything saved meanwhile is assessed on this device once it is ready.',
                  'Siga adelante: lo que guarde mientras tanto se evaluará en este dispositivo cuando esté listo.',
                )}
          </p>
          {pct !== null && (
            <div class="progress progress--thin" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={L('Model download', 'Descarga del modelo')}>
              <span style={{ width: `${Math.max(3, pct)}%` }} />
            </div>
          )}
          {/* Chrome is downloading but didn't let Lantern follow without a click (after a reload, or
              from another tab): one click follows it with progress, as Hybrid AI's Continue setup does. */}
          {pct === null && (
            <button type="button" class="btn btn--sm" data-focus-group="tour-device" onClick={() => void actions.enableOnDevice()}>
              <Icon name="download" size={15} /> {L('Show progress', 'Ver el progreso')}
            </button>
          )}
          {pct === null && state.downloadError.value && (
            <p class="error" role="alert">
              {state.downloadError.value}
            </p>
          )}
        </div>
      </div>
    );
  }

  if (d === 'downloadable') {
    return (
      <div class="tour__device" ref={line} tabIndex={-1} data-focus-group="tour-device">
        <Icon name="chip" size={16} />
        <div>
          <p>
            <strong>
              {L('Gemini Nano is built into this Chrome but not downloaded yet', 'Gemini Nano viene en este Chrome, pero aún no está descargado')}
              {sim}.
            </strong>{' '}
            {L(
              `It is a one-time download of a few GB. You can start now: until it is ready, ${rule?.en ?? 'Lantern asks before a photo goes to the cloud'}.`,
              `Se descarga una sola vez (unos GB). Puede empezar ya: mientras tanto, ${rule?.es ?? 'Lantern pregunta antes de enviar una foto a la nube'}.`,
            )}
          </p>
          <button type="button" class="btn btn--sm btn--good" data-focus-group="tour-device" onClick={() => void actions.enableOnDevice()}>
            <Icon name="download" size={15} /> {L('Download Gemini Nano', 'Descargar Gemini Nano')}
          </button>
          {state.downloadError.value && (
            <p class="error" role="alert">
              {state.downloadError.value}
            </p>
          )}
        </div>
      </div>
    );
  }

  const short = kept
    ? L('On-device only (route override): reports are saved for later.', 'Solo en el dispositivo (Forzar ruta): los informes se guardan para después.')
    : rule
      ? L(`Cloud path; ${rule.en}.`, `Ruta por la nube; ${rule.es}.`)
      : L('Cloud path, photos with your OK.', 'Ruta por la nube; fotos solo con su permiso.');
  const path = kept
    ? L(
        'The route override keeps AI on this device, so reports are saved until Gemini Nano or a team laptop can assess them.',
        'Forzar ruta mantiene la IA en este dispositivo, así que los informes se guardan hasta que Gemini Nano o una laptop del equipo pueda evaluarlos.',
      )
    : null;
  const detail = brief
    ? short
    : d === 'unavailable'
      ? L(
          `Chrome needs about 20 GB of free disk, and a GPU with more than 4 GB of memory or 16 GB of RAM (chrome://on-device-internals says why). ${path ?? `You will see the cloud path, and ${rule?.en ?? 'Lantern asks before any photo leaves'}.`}`,
          `Chrome necesita unos 20 GB libres en disco y una GPU con más de 4 GB de memoria o 16 GB de RAM (chrome://on-device-internals indica el motivo). ${path ?? `Verá la ruta por la nube, y ${rule?.es ?? 'Lantern pregunta antes de que salga una foto'}.`}`,
        )
      : L(
          `Open Lantern in Chrome 148 or later on a desktop to run Gemini Nano on-device. ${path ?? `Here you will see the cloud path, and ${rule?.en ?? 'Lantern asks before any photo leaves'}.`}`,
          `Abra Lantern en Chrome 148 o posterior en una computadora para usar Gemini Nano en el dispositivo. ${path ?? `Aquí verá la ruta por la nube, y ${rule?.es ?? 'Lantern pregunta antes de que salga una foto'}.`}`,
        );
  // Run 59: the demo on a phone or tablet starts as that device. Its line names the device and says what a
  // phone does at the door with no signal (Impact): the volunteer's own call (Set the level yourself on
  // the saved report's card) with Person trapped ranks it
  // Critical once it syncs, no AI needed (stats.ts; run 39). The switch to a laptop sits under the header.
  if (demo && inHand && d === 'unsupported') {
    return (
      <div class="tour__device is-cloud">
        <Icon name="cloud" size={16} />
        <p>
          <strong>
            {inHand === 'phone' ? L('No built-in AI on this phone', 'Sin IA integrada en este teléfono') : L('No built-in AI on this tablet', 'Sin IA integrada en esta tableta')}
            {sim}.
          </strong>{' '}
          {/* The cloud lane above already says photos need a yes; at 360 × 640 this keeps Assess an example above the tab bar. */}
          {/* Run 104: in the demo, on a phone up to 800 px tall, step 1's before and after takes this sentence's place (CSS, .tour__hint). */}
          {brief || kept
            ? short
            : import.meta.env.VITE_DEMO === 'true'
              ? <span class="tour__hint">{L('No signal? Set the level yourself, with Person trapped: Critical once it syncs.', '¿Sin señal? Indique usted el nivel, con Persona atrapada: Crítico al sincronizar.')}</span>
              : L('No signal? Set the level yourself, with Person trapped: Critical once it syncs.', '¿Sin señal? Indique usted el nivel, con Persona atrapada: Crítico al sincronizar.')}
        </p>
      </div>
    );
  }
  return (
    <div class="tour__device is-cloud">
      <Icon name="cloud" size={16} />
      <p>
        <strong>
          {d === 'unavailable' ? (
            L("This computer can't run Gemini Nano", 'Esta computadora no puede ejecutar Gemini Nano')
          ) : (
            <>
              <span class="tour__detail-long">{L('No built-in AI in this browser', 'Este navegador no tiene IA integrada')}</span>
              <span class="tour__detail-short">{L('No built-in AI here', 'Sin IA integrada aquí')}</span>
            </>
          )}
          {sim}.
        </strong>{' '}
        {brief || d === 'unavailable' ? (
          detail
        ) : (
          // A phone gets this state (Chrome on Android has no Prompt API). There the tour's lead has
          // just said Gemini Nano runs in desktop Chrome, so the panel keeps to the short line (CSS).
          <>
            <span class="tour__detail-long">{detail}</span>
            <span class="tour__detail-short">{short}</span>
          </>
        )}
      </p>
    </div>
  );
}

/** laptop: the demo on a phone or tablet, whose on-device reads ran on its simulated laptop (run 89). */
function StepBody({ step, tab, go, laptop }: { step: TourStep; tab: Tab; go: (t: Tab) => void; laptop: boolean }) {
  const c = useController();
  const { state, actions } = c;
  const facts = tour.value.facts;
  const online = state.online.value;
  const deviceReady = state.device.value === 'available';
  const rule = photoClause(state.policy.value.policy.cloudPhotoPolicy, state.sessionConsent.value, state.override.value);
  // Where the next request would run now (the router on the live state), for the lines that say so.
  const runs = (p: ReturnType<typeof c.plan>, where: 'on_device' | 'in_cloud') => p.decision === 'run' && p.expected === where;
  const sitrep = (at: { online?: boolean } = {}) => c.plan({ kind: 'sitrep', photos: 0, items: state.incidentReports.value.filter(isRanked).length }, at);
  const i = TOUR_STEPS.indexOf(step);
  // The payoff of what just happened: the offline assessment while waiting for the signal, else the last step.
  const last =
    step === 'offline' && facts.offlineAssessed ? offlineLine(c, false, laptop) : i > 0 ? resultLine(TOUR_STEPS[i - 1], c, laptop) : null;

  const example = (index: number, run?: boolean) => {
    if (tab !== 'field') go('field');
    requestExample(index, run);
  };

  let body: string;
  let action: { label: string; icon: 'image' | 'wifiOff' | 'wifi' | 'layers' | 'eye' | 'route'; run: () => void } | null = null;
  // Run 60: step 1's bare instruction, which its button says: a short phone screen leaves it out (CSS), so
  // the photo box clears the tab bar. Run 75: where the model isn't ready the lanes above say when each
  // side runs, and this says the result shows which. Run 83: the button presses Assess damage too.
  const plain = L(
    'Assess an example note and photo. The result says where it ran and why it ranks.',
    'Evalúe una nota y una foto de ejemplo. El resultado dice dónde se ejecutó y por qué tiene esa prioridad.',
  );

  switch (step) {
    case 'assess':
      // Short: the lead above says where Gemini Nano runs, and the setup panel (when the model isn't
      // ready) says Lantern asks before a photo goes to the cloud. Only the download's panel doesn't.
      // "Look for On this device" (the card's words since run 89; on a phone's simulated laptop, "On the laptop")
      // only while the plan runs it there (not under the Cloud override, say).
      body = deviceReady
        ? runs(c.plan({ kind: 'triage', photos: 1 }), 'on_device')
          ? laptop
            ? L(
                'Assess an example note and photo. Look for On the laptop, 0 B sent and why it ranks. Step 3: the team’s queue.',
                'Evalúe una nota y una foto de ejemplo. Busque En la laptop, 0 B enviados y su prioridad. Paso 3: la cola del equipo.',
              )
            : L(
                'Assess an example note and photo. Look for On this device, 0 B sent and why it ranks. Step 3: the team’s queue.',
                'Evalúe una nota y una foto de ejemplo. Busque En este dispositivo, 0 B enviados y su prioridad. Paso 3: la cola del equipo.',
              )
          : plain
        : state.device.value === 'downloading' || state.downloadProgress.value !== null
          ? L(
              `Assess an example note and photo. Until Gemini Nano is ready, ${rule?.en ?? 'Lantern asks before a photo goes to the cloud'}.`,
              `Evalúe una nota y una foto de ejemplo. Hasta que Gemini Nano esté listo, ${rule?.es ?? 'Lantern pregunta antes de enviar una foto a la nube'}.`,
            )
          : plain;
      action = { label: L('Assess an example', 'Evaluar un ejemplo'), icon: 'image', run: () => example(FLOOD, true) };
      break;
    case 'offline': {
      const phase = offlinePhase(facts, online);
      if (phase === 'go') {
        body = L(
          'Disasters take the network down just when a team must know who to reach first. Go offline (or turn off Wi-Fi), then assess another home.',
          'Los desastres tumban la red justo cuando el equipo debe saber a quién atender primero. Desconéctese (o apague el Wi-Fi) y evalúe otra casa.',
        );
        action = { label: L('Go offline', 'Desconectarse'), icon: 'wifiOff', run: () => void actions.setSimulatedOffline(true) };
      } else if (phase === 'assess') {
        // "It still runs" only while the offline plan runs it here (not under the Cloud override, say).
        body = runs(c.plan({ kind: 'triage', photos: 1 }), 'on_device')
          ? L('No signal now. Use another example and assess it: it still runs, on this device.', 'Ahora no hay señal. Use otro ejemplo y evalúelo: sigue funcionando, en este dispositivo.')
          : L(
              'No signal now. Use another example and assess it: Lantern saves it on this device and assesses it when it can.',
              'Ahora no hay señal. Use otro ejemplo y evalúelo: Lantern lo guarda en este dispositivo y lo evalúa cuando pueda.',
            );
        action = { label: L('Use another example', 'Usar otro ejemplo'), icon: 'image', run: () => example(TREE) };
      } else {
        // No AI could run it here (no built-in model, say): the volunteer's own call is the next move (run 39).
        const saved = state.reports.value.find((r) => r.id === facts.offlineReportId);
        const waits = !!saved && !saved.triage && !saved.call && saved.ai.status !== 'done';
        body = waits
          ? L(
              "Saved on this device; no AI could assess it here. Meanwhile, press Set the level yourself on the card: the team ranks your call as soon as it syncs. Then bring the signal back.",
              'Guardado en este dispositivo; aquí ninguna IA pudo evaluarlo. Mientras tanto, pulse Indique usted el nivel en la tarjeta: el equipo ordena su evaluación en cuanto se sincroniza. Luego recupere la señal.',
            )
          : L(
              'Saved on this device and waiting to sync. Bring the signal back and watch it sync on its own.',
              'Guardado en este dispositivo, esperando para sincronizar. Recupere la señal y vea cómo se sincroniza solo.',
            );
        action = state.simulatedOffline.value
          ? { label: L('Back online', 'Volver a conectarse'), icon: 'wifi', run: () => void actions.setSimulatedOffline(false) }
          : null;
        if (!action && !online) body += L(' Turn Wi-Fi back on.', ' Vuelva a encender el Wi-Fi.');
      }
      break;
    }
    case 'command': {
      // A new incident used by one person has no team yet: Command offers practice reports.
      const alone = c.derived.teamReports.value === 0 && state.practiceCount.value === 0 && !ownPhotos.value;
      if (tab !== 'command') {
        // Who writes it, from its plan once online: the cloud by default; Gemini Nano under the On-device override.
        const s = sitrep({ online: true });
        // Run 91: in the demo the writer is scripted, so the step says where it is written, not by which model.
        body = runs(s, 'in_cloud')
          ? import.meta.env.VITE_DEMO === 'true'
            ? L(
                "Your reports join the team's in one priority queue. The situation report is written in the cloud from de-identified lines only (scripted AI here, in place of Gemini).",
                'Sus informes se suman a los del equipo en una cola de prioridad. El informe de situación se redacta en la nube solo con datos sin identificar (aquí con IA guionizada, en lugar de Gemini).',
              )
            : L(
                "Your reports join the team's in one priority queue. Gemini in the cloud writes the situation report from de-identified lines only.",
                'Sus informes se suman a los del equipo en una cola de prioridad. Gemini en la nube redacta el informe de situación solo con datos sin identificar.',
              )
          : runs(s, 'on_device')
            ? import.meta.env.VITE_DEMO === 'true'
              ? L(
                  `Your reports join the team's in one priority queue. The situation report is written ${onDeviceWords(laptop)} from de-identified lines only (scripted AI here, in place of Gemini Nano).`,
                  `Sus informes se suman a los del equipo en una cola de prioridad. El informe de situación se redacta ${onDeviceWords(laptop)} solo con datos sin identificar (aquí con IA guionizada, en lugar de Gemini Nano).`,
                )
              : L(
                  "Your reports join the team's in one priority queue. Gemini Nano writes the situation report on this device, from de-identified lines only.",
                  'Sus informes se suman a los del equipo en una cola de prioridad. Gemini Nano redacta el informe de situación en este dispositivo, solo con datos sin identificar.',
                )
            : L(
                "Your reports join the team's in one priority queue, for a situation report from de-identified lines only.",
                'Sus informes se suman a los del equipo en una cola de prioridad, para un informe de situación solo con datos sin identificar.',
              );
        if (alone)
          body += L(
            ' No other team here yet? Command can add practice reports from two fictional teams.',
            ' ¿Aún no hay otros equipos? Coordinación puede agregar informes de práctica de dos equipos ficticios.',
          );
        action = { label: L('Open Command', 'Abrir Coordinación'), icon: 'layers', run: () => go('command') };
      } else {
        // Online, Show me opens the payload first: the visitor's own lines are highlighted in it (run 28),
        // so the proof is their own home, read before anything leaves.
        const preview = actions.sitrepPreview();
        const mineIds = new Set(c.derived.myReports.value.map((r) => r.id));
        const own = preview ? preview.payload.ids.filter((id) => mineIds.has(id)).length : 0;
        const read =
          own === 0
            ? L('read exactly what the model receives: no photos, no names', 'lea exactamente lo que recibe el modelo: sin fotos, sin nombres')
            : own === 1
              ? L('read exactly what the model receives: your report is highlighted, with no photos and no names', 'lea exactamente lo que recibe el modelo: su informe está resaltado, sin fotos y sin nombres')
              : L('read exactly what the model receives: your reports are highlighted, with no photos and no names', 'lea exactamente lo que recibe el modelo: sus informes están resaltados, sin fotos y sin nombres');
        body = online
          ? L(`First, ${read}. Then press Generate.`, `Primero, ${read}. Luego pulse Generar.`)
          : import.meta.env.VITE_DEMO === 'true'
            ? L(
                `Press Generate. You are offline, so it is written ${onDeviceWords(laptop)} instead, by scripted AI in place of Gemini Nano.`,
                `Pulse Generar. No hay conexión, así que se redacta ${onDeviceWords(laptop)}, con IA guionizada en lugar de Gemini Nano.`,
              )
            : L(
                'Press Generate. You are offline, so Gemini Nano writes it on this device instead.',
                'Pulse Generar. No hay conexión, así que Gemini Nano lo redacta en este dispositivo.',
              );
        if (alone && online)
          body = L(
            `For a fuller picture first, Add practice reports (optional). Then ${read}, and press Generate.`,
            `Para un panorama más completo, primero Agregar informes de práctica (opcional). Luego ${read}, y pulse Generar.`,
          );
        // Offline with no Gemini Nano here, or a route override that closes its way: say so, not "press Generate".
        const runsNow = sitrep().decision === 'run';
        if (!runsNow)
          body = L("The situation report can't be written right now: its card says why.", 'El informe de situación no se puede redactar ahora: su tarjeta explica por qué.');
        const open = online && runsNow && !!preview;
        action = {
          label: L('Show me', 'Muéstreme'),
          icon: 'eye',
          run: () => {
            if (!open) return void spotlight('#sitrep-generate', { focus: true });
            requestPayloadPreview();
            // Once the box is drawn: the card's top under the header, so Generate and the highlighted
            // line show together; the ring and focus on Generate.
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const card = document.getElementById('sitrep');
                spotlight('#sitrep-generate', { focus: true, scroll: !card });
                if (card) scrollToSettled(card, stickyHeaderBottom() + 12);
              }),
            );
          },
        };
      }
      break;
    }
    case 'inspect':
      body = L(
        'Every request has a receipt: where it ran, why, and how many bytes left the device. The privacy ledger adds them up.',
        'Cada solicitud tiene un recibo: dónde corrió, por qué y cuántos bytes salieron del dispositivo. El registro de privacidad los suma.',
      );
      action = {
        label: L('Open Hybrid AI', 'Abrir IA híbrida'),
        icon: 'route',
        run: () => {
          go('hybrid');
          // Its 30-frame look starts once the view's code is here, not at the press.
          loadHybridView().then(showReceipts, () => {});
        },
      };
      break;
  }

  return (
    <div class="tour__body">
      {last && (
        <p class="tour__result" role="status">
          <Icon name="checkCircle" size={15} /> {last}
        </p>
      )}
      <div class="tour__now" aria-live="polite">
        <h3>{stepTitle(step)}</h3>
        <p class={body === plain ? 'tour__plain' : undefined}>{body}</p>
      </div>
      {action && (
        <button
          type="button"
          class="btn btn--primary btn--sm tour__go"
          onClick={() => {
            lastActionAt = Date.now();
            action.run();
          }}
        >
          <Icon name={action.icon} size={15} /> {action.label}
        </button>
      )}
    </div>
  );
}

/** "Major · on this device · 1.1 s · 0 B sent" for an assessed report, else null. */
function reportSummary(id: string | undefined, { state }: Controller, laptop = false): string | null {
  const r = state.reports.value.find((x) => x.id === id);
  if (!r || r.ai.status !== 'done' || !r.triage) return null;
  const receipt = state.reportReceipts.value[r.id];
  const sent = receipt ? receipt.attempts.reduce((a, b) => a + b.cloudBytes, 0) : 0;
  const photosOut = receipt ? receipt.attempts.reduce((a, b) => a + b.photosSentToCloud, 0) : 0;
  // The card's band says the same (run 89); a team policy of 'allow' (Remote Config) sends photos without asking.
  const where = whereRan(r.ai.source, r.ai.via, photosOut, state.policy.value.policy.cloudPhotoPolicy, laptop);
  // Non-breaking spaces keep "1.1 s" and "0 B sent" on one line on a phone.
  const nb = (t: string) => t.replace(/ /g, '\u00a0');
  return `${label(r.triage.damageLevel)} · ${where} · ${nb(formatMs(r.ai.ms))} · ${nb(`${formatBytes(sent)} ${L('sent', 'enviados')}`)}`;
}

/**
 * Step 2's payoff. The step completes when the signal comes back; the report itself syncs when the
 * database acknowledges it, which can be later (or never, if the rules reject it). Say only what
 * has happened: "synced" once it has, else that it is still waiting. The line follows the report.
 */
function offlineLine(c: Controller, back: boolean, laptop = false, recap = false): string {
  const id = tour.value.facts.offlineReportId;
  const s = reportSummary(id, c, laptop);
  if (!back)
    return s ? L(`No signal, still assessed: ${s}`, `Sin señal y evaluada igual: ${s}`) : L('No signal: saved on this device.', 'Sin señal: guardada en este dispositivo.');
  const r = c.state.reports.value.find((x) => x.id === id);
  const sync = r?.sync;
  if (sync === 'synced')
    return s
      ? // Run 96: a read in the cloud came after the signal (a phone's Try now), not with no signal.
        (r!.ai.status === 'done' && r!.ai.source === 'in_cloud'
          ? L(`Saved with no signal, assessed once it came back (${s}).`, `Guardada sin señal, evaluada al volver la señal (${s}).`)
          : L(`Assessed with no signal (${s}), synced when it came back.`, `Evaluada sin señal (${s}), sincronizada al volver la señal.`)) + cloudLater(c, r!, recap)
      : L('Saved with no signal, synced when it came back.', 'Guardada sin señal, sincronizada al volver la señal.') + called(c, r);
  if (sync === 'error')
    return s
      ? L(`Assessed with no signal (${s}). Back online, but the sync was rejected.`, `Evaluada sin señal (${s}). Volvió la señal, pero se rechazó la sincronización.`)
      : L('Saved with no signal. Back online, but the sync was rejected.', 'Guardada sin señal. Volvió la señal, pero se rechazó la sincronización.');
  return s
    ? L(`Assessed with no signal (${s}). Back online, waiting to sync.`, `Evaluada sin señal (${s}). Volvió la señal, por sincronizar.`) + cloudLater(c, r!, recap)
    : L('Saved with no signal. Back online, waiting to sync.', 'Guardada sin señal. Volvió la señal, por sincronizar.');
}

/** Run 96: a phone's own call at the door, synced: where the team's list has it now (Command's R-number and tier);
 *  with no call and no AI read yet, that the list doesn't have it. */
function called({ state }: Controller, r?: ReportView): string {
  if (r && !r.call) return L(' Not ranked yet: it needs AI or your call.', ' Aún sin clasificar: necesita la IA o su evaluación.');
  const i = r ? byUrgency(state.incidentReports.value.filter(isRanked)).findIndex((x) => x.id === r.id) + 1 : 0;
  if (!i) return '';
  const at = `R${String(i).padStart(2, '0')}, ${tierWord(urgencyTier(urgencyScore(r!)))}`;
  return L(` On the team's list: ${at}, by your call.`, ` En la lista del equipo: ${at}, por su evaluación.`);
}

/** Run 92: the hybrid beat's second half, after an on-device read: the cloud's read, only with a yes. Run 95: step 1's payoff too, naming the card's button; the recap keeps only a read that landed. */
function cloudLater({ state }: Controller, r: ReportView, recap = false): string {
  const so = r.secondOpinion;
  if (!so) {
    return !recap && r.ai.status === 'done' && r.ai.source === 'on_device' && !r.ai.via && state.online.value
      ? L(' Then try Get a cloud second opinion on its card, only with your OK.', ' Luego, en la tarjeta, pruebe Pedir una segunda opinión en la nube, solo con su permiso.')
      : '';
  }
  const receipt = state.secondOpinionReceipts.value[r.id];
  const where = whereRan('in_cloud', undefined, receipt ? receipt.attempts.reduce((a, b) => a + b.photosSentToCloud, 0) : 0, state.policy.value.policy.cloudPhotoPolicy);
  const sent = receipt ? ` · ${formatBytes(receipt.attempts.reduce((a, b) => a + b.cloudBytes, 0))} ${L('sent', 'enviados')}` : '';
  return L(
    ` Second opinion ${where}: ${label(so.triage.damageLevel)}, ${so.agrees ? 'agrees' : 'differs'} · ${formatMs(so.ms)}${sent}.`,
    ` Segunda opinión ${where}: ${label(so.triage.damageLevel)}, ${so.agrees ? 'coincide' : 'no coincide'} · ${formatMs(so.ms)}${sent}.`,
  );
}

/** What a finished step produced, as one line (its payoff). */
export function resultLine(step: TourStep, c: Controller, laptop = false, recap = false): string {
  const { state } = c;
  switch (step) {
    case 'assess': {
      const id = tour.value.facts.reportId;
      const s = reportSummary(id, c, laptop);
      const r = state.reports.value.find((x) => x.id === id);
      // Only after a read on a device: the hybrid beat, not a cloud read's second cloud read.
      const more = r?.ai.status === 'done' && r.ai.source === 'on_device' ? cloudLater(c, r, recap) : '';
      return s
        ? L(`Assessed as ${s}`, `Evaluada como ${s}`) + (more && '.' + more)
        : // No promise of "on its own": with no built-in model and a no (or a one-time yes), nothing assesses it
          // without a press. Its card says what does.
          L('Saved on this device, not assessed yet.', 'Guardada en este dispositivo, aún sin evaluar.');
    }
    case 'offline':
      return offlineLine(c, true, laptop, recap);
    case 'command': {
      const d = state.sitrep.value;
      // A reload forgets the draft (the tour's facts keep only that it finished): then say no place, not a guess.
      if (!d?.source) return L('Situation report written.', 'Informe de situación redactado.');
      const n = d.payload?.included;
      const where = d.source === 'on_device' ? L('on this device', 'en este dispositivo') : L('in the cloud', 'en la nube');
      const reports = (k: number) => count(k, ['de-identified report', 'de-identified reports'], ['informe sin identificar', 'informes sin identificar']);
      return n !== undefined
        ? L(`Situation report written ${where} from ${reports(n)}. No photos, no names.`, `Informe de situación redactado ${where} con ${reports(n)}. Sin fotos, sin nombres.`)
        : L(`Situation report written ${where}.`, `Informe de situación redactado ${where}.`);
    }
    case 'inspect': {
      const l = state.ledger.value;
      const where =
        l.photosOnDevice + l.photosToCloud > 0
          ? `${count(l.photosOnDevice, ['photo analyzed on this device', 'photos analyzed on this device'], ['foto analizada en este dispositivo', 'fotos analizadas en este dispositivo'])} · ${count(
              l.photosToCloud,
              ['sent to the cloud', 'sent to the cloud'],
              ['enviada a la nube', 'enviadas a la nube'],
            )}`
          : `${count(l.onDeviceRuns, ['AI request on this device', 'AI requests on this device'], ['solicitud de IA en este dispositivo', 'solicitudes de IA en este dispositivo'])} · ${count(
              l.cloudRuns,
              ['in the cloud', 'in the cloud'],
              ['en la nube', 'en la nube'],
            )}`;
      return `${where} · ${formatBytes(l.bytesToCloud)} ${L('left the device in all', 'salieron del dispositivo en total')}`;
    }
  }
}

function Finish({ laptop }: { laptop: boolean }) {
  const c = useController();
  const lines = TOUR_STEPS.map((s) => resultLine(s, c, laptop, true));
  const es = uiLang.value === 'es';
  return (
    <div class="tour__body tour__finish">
      <div class="tour__now">
        <h3>{L("That's the whole loop.", 'Ese es el ciclo completo.')}</h3>
        <p>
          {L(
            'On-device where it protects people, the cloud where it helps them, and a receipt for every request.',
            'En el dispositivo donde protege a las personas, en la nube donde las ayuda, y un recibo por cada solicitud.',
          )}
        </p>
      </div>
      <ul class="tour__recap">
        {lines.map((t, i) => (
          <li key={i}>
            <Icon name="checkCircle" size={15} /> {t}
          </li>
        ))}
      </ul>
      <div class="btn-row">
        {!es && (
          <button type="button" class="btn btn--sm" lang="es" onClick={() => setUiLang('es')}>
            <Icon name="globe" size={15} /> Ver en español
          </button>
        )}
        <button type="button" class="btn btn--sm btn--primary" onClick={() => setTourView('hidden')}>
          {L('Close the tour', 'Cerrar el recorrido')}
        </button>
        <button type="button" class="link-btn" onClick={restartTour}>
          {L('Start over', 'Empezar de nuevo')}
        </button>
      </div>
    </div>
  );
}

/** Turns what happens in the app into tour facts. */
function useTourFacts(tab: Tab) {
  const { state } = useController();
  const seen = useRef(state.assessments.value.length);
  const assessments = state.assessments.value;
  const online = state.online.value;
  const sitrep = state.sitrep.value;

  useEffect(() => {
    const fresh = assessments.slice(seen.current);
    seen.current = assessments.length;
    if (fresh.length) updateFacts((f) => fresh.reduce((acc, a) => onAssessed(acc, a.id, a.online), f));
  }, [assessments]);

  useEffect(() => updateFacts((f) => onConnectivity(f, online)), [online]);

  useEffect(() => {
    if (sitrep && !sitrep.running && sitrep.text && !sitrep.error) updateFacts(onSitrepDone);
  }, [sitrep]);

  const step = currentStep(tour.value.facts);
  useEffect(() => updateFacts((f) => onView(f, tab)), [tab, step]);
}
