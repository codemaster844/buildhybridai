import type { ComponentChildren } from 'preact';
import { signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { planRoute } from '../ai/router';
import type { NoteLanguage, Receipt } from '../ai/types';
import { DAMAGE_LEVELS, NEEDS, type DamageLevel, type Hazard, type Need, type Triage } from '../data/model';
import { confidenceLabel, count, L, label, nth, uiLang } from '../i18n';
import { loadPhotosFor } from './photoCache';
import { preparePhotos, type StoredPhoto } from '../data/photos';
import { redact, totalRedactions } from '../data/redact';
import { queueAt, rankedTriage, urgencyFactors, urgencyScore, urgencyTier } from '../data/stats';
import type { ReportView } from '../data/repoCore';
import { BeforeAfter, NightStrip } from './beforeAfter';
import { useController } from './context';
import type { ActiveRun } from '../app/controller';
import type { DemoControls } from './Demo';
import { notLoaded } from './notLoaded';
import { loadTeamLaptop } from './teamLoad';
import { isDefined } from './sdk/load';
import { useKeepFocus } from './keepFocus';
import { photoRule } from './photoRule';
import { Icon } from './icons';
import { GEMINI_READ, NoteMarks } from './NoteMarks';
import { Card, Empty, HAZARD_ICON, inTime, NEED_ICON, onDeviceWords, PlanHint, ReceiptView, RouteBadge, RouteNotTakenLine, Segmented, SeverityChip, Spinner, TagList, TierChip, timeAgo, useNow, whereRan } from './parts';
import { revealBand, revealResult, spotlight } from './spotlight';
import { tourLeadShowing } from './tourState';
import { kitChunk, mapChunk, streetChunk, useChunk } from './mapLoad';
import { autoGps, setAutoGps } from './autoGps';
import { appendSpoken } from './voice';
import { SpeakButton, useVoiceNote, VoiceLine } from './VoiceNote';
import { OpenReport } from './reportDetailLoad';
import { markOwnPhotos, ownPhotos } from './ownPhotos';

const MAX_PHOTOS = 3;

/**
 * Assess brings its result into view once the result card shows that report. On the hosted build
 * the card renders a frame or more after Assess resolves (Firestore's listener delivers the
 * report); in the demo it has already rendered. Either order works. A reveal still waiting after
 * 3 s, or when the Field view closes, is dropped, so a late render never moves the page.
 */
let shownReportId: string | null = null;
let pendingReveal: { id: string; at: number } | null = null;
const REVEAL_WAIT_MS = 3000;
/** Run 88: a result rises into place once, and only one that arrived while this page was open (a report made
 *  since then, or one seen waiting); one from before a reload just shows. */
const OPENED_AT = Date.now();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const landed = new Set<string>();
const waited = new Set<string>();

function revealResultCard(): void {
  requestAnimationFrame(() => {
    const el = document.getElementById('result');
    if (!el) return;
    revealResult(el);
    // Assess is disabled once the form clears, so focus has fallen to the page: take it to the
    // result (keyboard and screen-reader users land on what they asked for). Not if it went elsewhere.
    const active = document.activeElement;
    if (!active || active === document.body || active.id === 'assess-submit') document.getElementById('result-title')?.focus({ preventScroll: true });
  });
}

function revealWhenShown(id: string): void {
  if (shownReportId === id) {
    pendingReveal = null;
    revealResultCard();
  } else pendingReveal = { id, at: Date.now() };
}

/** public/samples/manifest.json entry. */
interface Sample {
  file: string;
  label: string;
  /** The button label in Spanish. */
  label_es?: string;
  /** What the drawing shows (lets the scripted demo model "see" it). */
  hint?: string;
  /** A matching field note, filled in when the note box is empty. */
  note?: string;
  /** The same note in Spanish (used when the note language is Spanish). */
  note_es?: string;
  /** A street with a house number, filled in like the note: the number is cut before anything is stored. */
  area?: string;
}

const PLACEHOLDER: Record<NoteLanguage, string> = {
  en: 'e.g. Water about 2 ft in the living room. Maria (78) uses an oxygen concentrator and the power is out. Smell of gas by the meter.',
  es: 'p. ej. Agua de unos 2 pies en la sala. Doña Rosa (78) usa un concentrador de oxígeno y no hay luz. Olor a gas junto al medidor.',
};

const sampleNote = (s: Sample, lang: NoteLanguage) => (lang === 'es' ? s.note_es ?? s.note : s.note);

/**
 * The quick tour asks for an example (sample photo + its note) from outside this view. The form
 * picks the request up once its samples are loaded, replaces its content, and points at Assess.
 */
const exampleRequest = signal<{ index: number; seq: number; run?: boolean } | null>(null);
let exampleSeq = 0;
export function requestExample(index: number, run?: boolean) {
  exampleRequest.value = { index, seq: ++exampleSeq, run };
}

/**
 * Loaded once per session, and the three drawings (about 150 KB in all) are fetched up front, so the
 * samples keep working after the network drops, with or without a service worker (the demo has none).
 */
let samplesOnce: Promise<Sample[]> | null = null;
const sampleBlobs = new Map<string, Promise<Blob>>();
function sampleBlob(file: string): Promise<Blob> {
  let p = sampleBlobs.get(file);
  if (!p) {
    p = fetch(`samples/${file}`).then((r) => {
      if (!r.ok) throw new Error(String(r.status));
      return r.blob();
    });
    p.catch(() => sampleBlobs.delete(file)); // retry on the next tap
    sampleBlobs.set(file, p);
  }
  return p;
}
function loadSamples(): Promise<Sample[]> {
  samplesOnce ??= fetch('samples/manifest.json')
    .then((r) => (r.ok ? r.json() : { samples: [] }))
    .then((m: { samples?: Sample[] }) => {
      const list = m.samples ?? [];
      list.forEach((s) => void sampleBlob(s.file).catch(() => {}));
      return list;
    })
    .catch(() => {
      samplesOnce = null; // try again next time (e.g. after reconnecting)
      return [];
    });
  return samplesOnce;
}

export function FieldView({ demo }: { demo?: DemoControls } = {}) {
  const c = useController();
  const { state } = c;
  const last = state.reports.value.find((r) => r.id === state.lastAssessedId.value);
  const mine = c.derived.myReports.value;
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = openId ? mine.find((r) => r.id === openId) : undefined;
  useEffect(
    () => () => {
      pendingReveal = null;
    },
    [],
  );

  return (
    <div class="field-grid">
      <NewAssessment laptop={!!demo?.handheld} />
      <div class="stack">
        {last ? <ResultCard report={last} demo={demo} /> : <EmptyResult demo={!!demo} />}
        <Card title={`${L('My reports', 'Mis informes')}${mine.length ? ` (${mine.length})` : ''}`} icon="doc" id="my-reports" focusableTitle actions={<TeamBatchButton demo={!!demo} />}>
          {mine.length === 0 ? (
            <Empty icon="camera">
              {L(
                'Reports you create appear here. They are saved on this device first and sync automatically.',
                'Aquí aparecen sus informes. Se guardan primero en este dispositivo y se sincronizan solos.',
              )}
            </Empty>
          ) : (
            <ul class="report-list">
              {mine.map((r) => (
                <ReportRow
                  key={r.id}
                  report={r}
                  onOpen={() => {
                    state.lastAssessedId.value = r.id;
                    setOpenId(r.id);
                  }}
                  active={r.id === last?.id}
                />
              ))}
            </ul>
          )}
          {opened && <OpenReport report={opened} onClose={() => setOpenId(null)} />}
        </Card>
        <KitSlot />
      </div>
    </div>
  );
}

/**
 * A phone with no built-in AI: every report still waiting, in one file for a team laptop's Gemini Nano
 * (src/ui/TeamLaptop.tsx). Collect all day, assess at base, offline.
 */
function TeamBatchButton({ demo }: { demo: boolean }) {
  const { state, derived, actions } = useController();
  const n = derived.teamWaiting.value;
  const device = state.device.value;
  const [Sheet, setSheet] = useState<null | (typeof import('./TeamLaptop'))['TeamBatchRequestSheet']>(null);
  if (!Sheet && (n === 0 || (device !== 'unsupported' && device !== 'unavailable'))) return null;
  const open = async () => {
    try {
      const m = await loadTeamLaptop();
      setSheet(() => m.TeamBatchRequestSheet);
    } catch (e) {
      actions.toast('warn', notLoaded(e, L("Couldn't load the team-laptop steps. Try again once online.", 'No se pudieron cargar los pasos de la laptop del equipo. Vuelva a intentarlo con conexión.')), 8000);
    }
  };
  return (
    <>
      <button type="button" class="btn btn--sm btn--ghost" onClick={() => void open()}>
        <Icon name="laptop" size={15} />
        {L(`Team laptop (${n})`, `Laptop (${n})`)}
      </button>
      {Sheet && <Sheet demo={demo} onClose={() => setSheet(null)} />}
    </>
  );
}

/**
 * Ready for the field: its code is asked for once the first screen has rendered, as Hybrid AI's is, so it
 * has arrived before a signal that drops soon after the first visit can stop it.
 */
function KitSlot() {
  const m = useChunk(kitChunk);
  return m ? <m.FieldKit /> : null;
}

/**
 * The pitch card where the result will appear. Kept light: the form beside it already shows the steps,
 * and the header's pill says what this device can do.
 */
function EmptyResult({ demo }: { demo: boolean }) {
  const { state } = useController();
  // "Asks before a photo leaves" is the default policy's; a team's allow or never says what it does instead.
  const rule = photoRule(state.policy.value.policy.cloudPhotoPolicy);
  return (
    <Card class="hero" id="hero">
      <div class="hero__glow" aria-hidden="true" />
      {/* Run 45: what it is for, the team's order of who to reach first, before how (the split below). */}
      <h2 class="hero__title">
        {L<ComponentChildren>(
          <>
            Assess with no signal.
            <br />
            The team sees who to reach first.
          </>,
          <>
            Evalúe sin señal.
            <br />
            El equipo ve a quién atender primero.
          </>,
        )}
      </h2>
      {/* Run 102: why the headline matters, from a page the write-ups cite (docs/SOURCES.md). Run 103: under it, the
          before and after the tour's lead says on a wide screen, here when the lead isn't showing it (the tour closed, or
          a phone, whose lead is one line). Demo build only, in one block: production's JS has no room under the 260 KB budget. */}
      {import.meta.env.VITE_DEMO === 'true' && (
        <>
          <p class="hero__why">
            <Icon name="wifiOff" size={15} />
            <span>
              {L(
                'On Oct 1, 2024, after Hurricane Helene, the FCC reported 48.7% of cell sites out in the parts of North Carolina it hit.',
                'El 1 de octubre de 2024, tras el huracán Helene, la FCC informó del 48.7 % de las antenas de telefonía celular fuera de servicio en las zonas afectadas de Carolina del Norte.',
              )}
            </span>
          </p>
          <p class={`hero__why hero__ba${tourLeadShowing() ? ' is-lead' : ''}`}>
            <Icon name="layers" size={15} />
            <span>
              <BeforeAfter />
            </span>
          </p>
        </>
      )}
      {/* Both halves of the hybrid, as the tour's lead says them (in the route badges' colors), for a
          visitor who closed the tour: on desktop this card is the first thing on the right. While the
          lead is on screen beside it, it would say the same thing twice, so it waits. */}
      {!tourLeadShowing() && <HybridSplit />}
      {/* Which devices run Gemini Nano at all: one fact, true in every device state and in both builds (the photo clause follows the team's policy). */}
      <p class="hero__device">
        <Icon name="chip" size={15} />
        <span>
          {rule
            ? L(
                `Gemini Nano runs in desktop Chrome, on a laptop or a Windows tablet. On a phone, Lantern uses the cloud, and ${rule.en}.`,
                `Gemini Nano corre en Chrome de escritorio, en una laptop o una tableta Windows. En un teléfono, Lantern usa la nube, y ${rule.es}.`,
              )
            : L(
                'Gemini Nano runs in desktop Chrome, on a laptop or a Windows tablet. On a phone, Lantern uses the cloud and asks before a photo leaves.',
                'Gemini Nano corre en Chrome de escritorio, en una laptop o una tableta Windows. En un teléfono, Lantern usa la nube y pregunta antes de que salga una foto.',
              )}
          {/* Run 59: a phone's demo starts as the phone, with no built-in AI, so "simulates it" holds only while it does. */}
          {demo &&
            (state.device.value === 'unsupported' || state.device.value === 'unavailable'
              ? L(' Here the demo simulates a device without it.', ' Aquí la demo simula un dispositivo sin él.')
              : L(' This demo simulates it on any screen.', ' Esta demo lo simula en cualquier pantalla.'))}
        </span>
      </p>
    </Card>
  );
}

function HybridSplit() {
  return (
    <ul class="hero__split" aria-label={L('Where the AI runs', 'Dónde se ejecuta la IA')}>
      <li class="is-device">
        <Icon name="chip" size={15} />
        <span>
          <strong>{L('Gemini Nano on the device', 'Gemini Nano en el dispositivo')}</strong>{' '}
          {L('reads the photos and the note, even with no signal.', 'lee las fotos y la nota, incluso sin señal.')}
        </span>
      </li>
      <li class="is-cloud">
        <Icon name="cloud" size={15} />
        <span>
          <strong>{L('Gemini in the cloud', 'Gemini en la nube')}</strong>{' '}
          {L("writes the team's situation report from de-identified reports.", 'redacta el informe de situación del equipo con informes sin datos personales.')}
        </span>
      </li>
    </ul>
  );
}

function useLocation() {
  const [loc, setLoc] = useState<{ lat: number; lng: number; accuracyM?: number } | null>(null);
  const [status, setStatus] = useState<'idle' | 'locating' | 'error'>('idle');
  const locating = useRef(false);
  const locate = (auto?: boolean) => {
    if (locating.current) return;
    if (!('geolocation' in navigator)) return setStatus('error');
    locating.current = true;
    setStatus('locating');
    navigator.geolocation.getCurrentPosition(
      (p) => {
        locating.current = false;
        setLoc({ lat: +p.coords.latitude.toFixed(5), lng: +p.coords.longitude.toFixed(5), accuracyM: Math.round(p.coords.accuracy) });
        setStatus('idle');
        if (auto !== true) setAutoGps(true);
      },
      () => {
        locating.current = false;
        setStatus('error');
      },
      // maximumAge 0: door-to-door, the previous house's fix (seconds old) would mislabel this one.
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };
  /**
   * The automatic fix, when a report starts (its first photo or word, at the door, not as the last one is
   * sent): only once location is allowed, so it never asks out of the blue.
   */
  const auto = () => {
    if (!autoGps.value) return;
    const p = navigator.permissions?.query({ name: 'geolocation' });
    if (!p) return locate(true);
    p.then((s) => s.state === 'granted' && locate(true), () => {});
  };
  return { loc, setLoc, status, locate, auto };
}

/** Field's map of the fix: loads on first use; nothing (the line of text stays) without WebGL or the file. */
function HereSlot({ loc, onMove }: { loc: { lat: number; lng: number; accuracyM?: number }; onMove: (lat: number, lng: number) => void }) {
  const [failed, setFailed] = useState(false);
  const m = useChunk(mapChunk, !failed);
  return m && !failed ? <m.HereMap {...loc} onMove={onMove} onFail={() => setFailed(true)} /> : null;
}

/** laptop: the demo on a phone, whose on-device reads run on its simulated laptop (the card says so since run 89). */
function NewAssessment({ laptop }: { laptop: boolean }) {
  const c = useController();
  const { state, actions } = c;
  const [photos, setPhotos] = useState<StoredPhoto[]>([]);
  const [urls, setUrls] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [area, setArea] = useState('');
  const lang = state.noteLanguage.value;
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { loc, setLoc, status, locate, auto } = useLocation();
  const [samples, setSamples] = useState<Sample[]>([]);
  const voice = useVoiceNote(lang, (text) => setNote((n) => appendSpoken(n, text)));
  // Assess while Chrome is still listening: stop, and send once the last words are in the note.
  const [sendAfterVoice, setSendAfterVoice] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!sendAfterVoice || voice.listening) return;
    setSendAfterVoice(false);
    formRef.current?.requestSubmit();
  }, [sendAfterVoice, voice.listening]);

  useEffect(() => {
    let live = true;
    void loadSamples().then((list) => live && setSamples(list));
    return () => void (live = false);
  }, []);

  // A fix of its own for each report, taken as it starts.
  const started = photos.length > 0 || note.trim().length > 0;
  useEffect(() => {
    if (started && !loc && status === 'idle') auto();
  }, [started]);

  // The street from the map's own tiles (saved on the device, or the network), filled in only where the
  // volunteer hasn't typed one: their words always stay.
  const areaAuto = useRef('');
  useEffect(() => {
    if (!loc) return;
    let live = true;
    streetChunk
      .load()
      .then(async (m) => {
        const s = await m.streetAt(loc.lat, loc.lng);
        // No named street close to this fix: the last house's street, filled in by Lantern, goes too.
        if (live) setArea((a) => (a.trim() && a !== areaAuto.current ? a : (areaAuto.current = s ? m.streetText(s) : '')));
      })
      .catch(() => {});
    return () => void (live = false);
  }, [loc?.lat, loc?.lng]);

  useEffect(() => {
    const next = photos.map((p) => URL.createObjectURL(p.blob));
    setUrls(next);
    return () => next.forEach((u) => URL.revokeObjectURL(u));
  }, [photos]);

  // Live on-device extraction while typing (debounced; device-only by policy).
  const debounce = state.policy.value.policy.extractDebounceMs;
  useEffect(() => {
    const t = setTimeout(() => void actions.extract(note), debounce);
    return () => clearTimeout(t);
  }, [note, debounce, state.device.value]);

  const addFiles = async (files: FileList | File[] | null, hint?: string, replace = false) => {
    if (!files) return false;
    setError(null);
    // A file with no type (a HEIC dropped on some systems) may still be a photo: try to decode it.
    // A file that says it is something else (a PDF, a text file) is left out, and the words say so.
    const all = Array.from(files);
    const usable = all.filter((f) => f.type.startsWith('image/') || f.type === '');
    const skipped = all.length - usable.length;
    const { photos: prepared, unreadable } = await preparePhotos(usable, MAX_PHOTOS - (replace ? 0 : photos.length));
    const added = prepared.map((ph) => (hint ? { ...ph, hint } : ph));
    if (added.length) setPhotos((p) => (replace ? added : [...p, ...added]).slice(0, MAX_PHOTOS));
    const left = skipped + unreadable;
    if (left > 1)
      setError(
        L(
          `${left} files were left out: they aren't photos Lantern can read. Try a JPEG or PNG.`,
          `Se dejaron fuera ${left} archivos: no son fotos que Lantern pueda leer. Pruebe con JPEG o PNG.`,
        ),
      );
    else if (skipped)
      setError(L("That file isn't a photo, so it was left out. Try a JPEG or PNG.", 'Ese archivo no es una foto, así que se dejó fuera. Pruebe con JPEG o PNG.'));
    else if (unreadable)
      setError(
        added.length
          ? L("Couldn't read one image, so it was left out. Try a JPEG or PNG.", 'No se pudo leer una imagen, así que se dejó fuera. Pruebe con JPEG o PNG.')
          : L("Couldn't read that image. Try a JPEG or PNG.", 'No se pudo leer esa imagen. Pruebe con JPEG o PNG.'),
      );
    return added.length > 0;
  };

  const switchLanguage = (next: NoteLanguage) => {
    // A sample note left untouched follows the switch, so the comparison is one tap.
    const sample = samples.find((s) => note.trim() && (note === s.note || note === s.note_es));
    if (sample) setNote(sampleNote(sample, next) ?? note);
    void actions.setNoteLanguage(next);
  };

  /** replace: the tour's "Assess an example" swaps in this sample and its note, whatever the form held. */
  const addSample = async (s: Sample, replace = false) => {
    try {
      const blob = await sampleBlob(s.file);
      const ok = await addFiles([new File([blob], s.file, { type: blob.type || 'image/jpeg' })], s.hint, replace);
      // A sample comes with a matching field note, so the whole flow works with two taps.
      const text = sampleNote(s, state.noteLanguage.value);
      if (ok && text) setNote((n) => (replace || !n.trim() ? text : n));
      if (ok && s.area) setArea((a) => (replace || !a.trim() ? s.area! : a));
      return ok;
    } catch {
      setError(L("Couldn't load that sample photo.", 'No se pudo cargar esa foto de ejemplo.'));
      return false;
    }
  };

  const submitRef = useRef<HTMLButtonElement>(null);
  const example = exampleRequest.value;
  useEffect(() => {
    if (!example || !samples.length) return;
    exampleRequest.value = null;
    void addSample(samples[example.index % samples.length], true).then((ok) => {
      // Wait a frame so the photo and note are on screen, then show the visitor what to press; the tour's
      // first step presses it too (run 83), so one tap shows a whole assessment, through the same submit.
      if (ok)
        requestAnimationFrame(() => {
          spotlight(submitRef.current, { focus: true });
          if (example.run) submitRef.current?.click();
        });
    });
  }, [example, samples]);

  const plan = useMemo(
    () =>
      planRoute(
        { kind: 'triage', photos: photos.length },
        {
          online: state.online.value,
          device: state.device.value,
          policy: state.policy.value.policy,
          photoConsent: state.sessionConsent.value,
          override: state.override.value,
          cloudCallsUsed: state.cloudCallsUsed.value,
          lang: uiLang.value,
        },
      ),
    [photos.length, state.online.value, state.device.value, state.policy.value, state.sessionConsent.value, state.override.value, state.cloudCallsUsed.value, uiLang.value],
  );

  const ex = state.extraction.value;
  const names = ex.status === 'done' ? ex.value.personalNames : [];
  // The note's and the street's (its house number is cut at the save, as `redactArea` does): the count a
  // volunteer reads beside "412 Elm Street" says so.
  const redactions = (note ? totalRedactions(redact(note, names)) : 0) + (area.trim() ? totalRedactions(redact(area)) : 0);
  const canSubmit = (photos.length > 0 || note.trim().length > 0) && !working && !!state.incident.value;

  const submit = async (e: Event) => {
    e.preventDefault();
    if (voice.listening) {
      voice.stop();
      setSendAfterVoice(true);
      return;
    }
    if (!canSubmit) return;
    setWorking(true);
    setError(null);
    try {
      const id = await actions.assess({ note, area, photos, location: loc ?? undefined });
      if (id) {
        setPhotos([]);
        setNote('');
        setLoc(null);
        actions.clearExtraction();
        // On a phone the result renders below the form: bring it up once it shows (see revealResult).
        revealWhenShown(id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setWorking(false);
    }
  };

  // Run 109: once a read runs, where it runs (a phone's yes sends it to the cloud: not *Saving…* any more).
  const run = working ? state.activeRun.value : null;
  const going = run ? (run.onDevice ? 'on_device' : 'in_cloud') : plan.expected;
  const runningLabel =
    going === 'on_device'
      ? L('Assessing on-device…', 'Evaluando en el dispositivo…')
      : going === 'in_cloud'
        ? L('Assessing in the cloud…', 'Evaluando en la nube…')
        : L('Saving…', 'Guardando…');

  return (
    <Card title={L('New assessment', 'Nueva evaluación')} icon="camera" id="new-assessment" class="assess">
      <form onSubmit={submit} class="assess__form" ref={formRef}>
        <div
          class={`dropzone ${photos.length ? 'has-photos' : ''}`}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void addFiles(e.dataTransfer?.files ?? null).then((ok) => ok && markOwnPhotos());
          }}
        >
          {photos.length > 0 && (
            <ul class="thumbs" aria-label={L('Selected photos', 'Fotos elegidas')}>
              {urls.map((u, i) => (
                <li key={u} class="thumb">
                  <img src={u} alt={L(`Photo ${i + 1}`, `Foto ${i + 1}`)} />
                  <button type="button" class="thumb__remove" aria-label={L(`Remove photo ${i + 1}`, `Quitar foto ${i + 1}`)} onClick={() => setPhotos((p) => p.filter((_, j) => j !== i))}>
                    <Icon name="x" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {photos.length < MAX_PHOTOS && (
            <button type="button" class="dropzone__add" onClick={() => fileRef.current?.click()}>
              <Icon name="camera" size={22} />
              <span>{photos.length ? L('Add another photo', 'Agregar otra foto') : L('Take or choose photos', 'Tome o elija fotos')}</span>
              {/* Phones (CSS) show the one-line form, so the photo box fits a short screen under the tour. */}
              <small>
                <span class="dropzone__long">
                  {L(
                    `Up to ${MAX_PHOTOS}. Re-encoded on this device; location metadata removed.`,
                    `Hasta ${MAX_PHOTOS}. Se procesan en este dispositivo y se quitan los datos de ubicación.`,
                  )}
                </span>
                <span class="dropzone__short">
                  {L(`Up to ${MAX_PHOTOS}; location removed on this device.`, `Hasta ${MAX_PHOTOS}; sin ubicación, en este dispositivo.`)}
                </span>
              </small>
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              void addFiles((e.target as HTMLInputElement).files).then((ok) => ok && markOwnPhotos());
              (e.target as HTMLInputElement).value = '';
            }}
          />
        </div>
        {samples.length > 0 && photos.length < MAX_PHOTOS && !ownPhotos.value && (
          <div class="samples">
            <span class="muted">{L('No photos handy? Try a sample:', '¿No tiene fotos? Pruebe un ejemplo:')}</span>
            {samples.map((s) => (
              <ui-button key={s.file}>
                <button type="button" class="chip-btn" onClick={() => void addSample(s)}>
                  {L(s.label, s.label_es ?? s.label)}
                </button>
              </ui-button>
            ))}
          </div>
        )}

        <div class="field">
          <div class="field__head">
            <label class="field__label" for="field-note">
              {L('Field note', 'Nota de campo')}
            </label>
            <div class="field__tools">
              <SpeakButton voice={voice} busy={working || sendAfterVoice} />
              <Segmented<NoteLanguage>
                label={L('Note language', 'Idioma de la nota')}
                value={lang}
                onChange={switchLanguage}
                options={[
                  { value: 'en', label: 'English' },
                  { value: 'es', label: 'Español' },
                ]}
              />
            </div>
          </div>
          {/* An AI agent may write the note but never read it back: it can hold names before redaction. */}
          <ui-textarea data-agent-secret onvaluechange={(e) => setNote(e.detail.value)}>
            <textarea
              id="field-note"
              rows={4}
              value={note}
              lang={lang}
              placeholder={PLACEHOLDER[lang]}
              onInput={(e) => !isDefined('ui-textarea') && setNote((e.target as HTMLTextAreaElement).value)}
            />
          </ui-textarea>
          <VoiceLine voice={voice} />
          {lang === 'es' && (
            <p class="field__hint muted">
              <Icon name="globe" size={13} />{' '}
              {/* Run 91: "on this device" only where the read runs here (a phone reads in the cloud or waits); the demo's reader is scripted. */}
              {plan.decision !== 'run' || plan.expected !== 'on_device'
                ? L('Notes in Spanish, report in English: the assessment is written in English for the coordinator.', 'Nota en español, informe en inglés: la evaluación se escribe en inglés para la coordinación.')
                : import.meta.env.VITE_DEMO === 'true'
                  ? L(
                      `Notes in Spanish, report in English: scripted AI, in place of Gemini Nano, reads the note ${onDeviceWords(laptop)} and writes the assessment in English for the coordinator.`,
                      `Nota en español, informe en inglés: la IA guionizada, en lugar de Gemini Nano, lee la nota ${onDeviceWords(laptop)} y escribe la evaluación en inglés para la coordinación.`,
                    )
                  : L(
                      'Notes in Spanish, report in English: Gemini Nano reads the note on this device and writes the assessment in English for the coordinator.',
                      'Nota en español, informe en inglés: Gemini Nano lee la nota en este dispositivo y escribe la evaluación en inglés para la coordinación.',
                    )}
            </p>
          )}
        </div>
        <LiveExtraction redactions={redactions} laptop={laptop} />

        <div class="row-2">
          <label class="field">
            <span class="field__label">
              {L('Street or landmark', 'Calle o punto de referencia')}
              {area && area === areaAuto.current && <span class="field__from"> · {L('from the map', 'del mapa')}</span>}
            </span>
            <ui-input onvaluechange={(e) => setArea(e.detail.value)}>
              <input
                type="text"
                value={area}
                placeholder={L('Elm Street, near the school', 'Calle Elm, cerca de la escuela')}
                onInput={(e) => !isDefined('ui-input') && setArea((e.target as HTMLInputElement).value)}
              />
            </ui-input>
          </label>
          <div class="field">
            <span class="field__label">{L('Location', 'Ubicación')}</span>
            {/* Locating: aria-disabled, not disabled, which Chrome blurs (a keyboard user would land on the page). */}
            <button
              type="button"
              class="btn btn--ghost"
              onClick={() => locate()}
              aria-disabled={status === 'locating' ? 'true' : undefined}
              aria-busy={status === 'locating' ? 'true' : undefined}
            >
              <Icon name="pin" size={16} />
              {status === 'locating'
                ? L('Locating…', 'Ubicando…')
                : loc
                  ? loc.accuracyM === undefined
                    ? L('Pin set by hand', 'Marcado a mano')
                    : `±${loc.accuracyM} m`
                  : status === 'error'
                    ? L('Unavailable — retry', 'No disponible: reintentar')
                    : L('Add GPS (works offline)', 'Agregar GPS (sin conexión también)')}
            </button>
          </div>
        </div>
        {loc && <HereSlot loc={loc} onMove={(lat, lng) => setLoc({ lat, lng })} />}
        <p class="field__hint muted">
          {loc
            ? (loc.accuracyM ?? 0) > 50
              ? L(`Weak fix (±${loc.accuracyM} m): tap to try again.`, `GPS débil (±${loc.accuracyM} m): toque para reintentar.`)
              : ''
            : autoGps.value
              ? L('GPS is added on its own as each report starts.', 'El GPS se agrega solo al empezar cada informe.')
              : L('Add GPS once; Lantern then adds it to every report.', 'Agregue el GPS una vez; Lantern lo agregará a cada informe.')}
        </p>

        <div class="assess__submit">
          {working && state.activeRun.value ? <RunStatus photos={photos.length} laptop={laptop} /> : <PlanHint plan={plan} />}
          {/* Run 81: one status that is always here, so a screen reader hears where the run started: a
              status that appears with its words already in it often goes unread. */}
          <p class="sr-only" role="status">
            {working && state.activeRun.value ? runSentence(state.activeRun.value, photos.length, laptop) : ''}
          </p>
          <ui-button disabled={!canSubmit}>
            <button type="submit" id="assess-submit" ref={submitRef} class="btn btn--primary btn--lg" disabled={!canSubmit} data-run={run ? (run.onDevice ? 'device' : 'cloud') : undefined}>
              {working ? <Spinner /> : <Icon name="sparkle" />}
              {working ? runningLabel : L('Assess damage', 'Evaluar daños')}
            </button>
          </ui-button>
        </div>
        {error && (
          <p class="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Card>
  );
}

/**
 * Run 83: why the card's tier, from the score's own weights. Lantern ranks; the model only finds the
 * facts (and a volunteer may have set the level), so the line names Lantern, not the AI. One line at 1280+.
 */
function WhyTier({ t }: { t: Triage }) {
  const tier = urgencyTier(urgencyScore({ triage: t }));
  const parts = urgencyFactors(t).map((k) => (k === 'major' || k === 'minor' ? L(`${label(k)} damage`, label(k)) : label(k)));
  return parts.length ? (
    <p class="why">
      <strong>{L(`Lantern ranks it ${tier}:`, `Lantern le da prioridad ${{ critical: 'crítica', high: 'alta', medium: 'media', low: 'baja' }[tier]}:`)}</strong> {parts.join(' + ')}
    </p>
  ) : null;
}

/**
 * Run 103 (demo build only): the why line with the card's place on the team's list (Command's R-number) where the tier's
 * words were (the chip beside it says the tier), so the opening's before (*10th in line*) has its after on the card
 * without a line more. A report not on this incident's list keeps the tier's words.
 */
function DemoWhy({ t, id }: { t: Triage; id: string }) {
  const at = queueAt(useController().state.incidentReports.value, id);
  const parts = urgencyFactors(t).map((k) => (k === 'major' || k === 'minor' ? L(`${label(k)} damage`, label(k)) : label(k)));
  return at && parts.length ? (
    <p class="why">
      <strong>{L(`Lantern ranks it ${nth(at[0])} of ${at[1]}:`, `Lantern la pone ${at[0]}.ª de ${at[1]}:`)}</strong> {parts.join(' + ')}
    </p>
  ) : (
    <WhyTier t={t} />
  );
}

/** Seconds before the run panel explains a slow first run, and offers to stop. */
export const SLOW_HINT_S = 8;
export const OFFER_STOP_S = 12;

/**
 * While an assessment runs: where it is running, for how long, and a way out. Real Gemini Nano
 * loads into memory on the first request after Chrome starts, which can take a while; without this
 * a judge sees a spinner and nothing else.
 */
function runSentence(run: Pick<ActiveRun, 'onDevice' | 'attempt'>, photos: number, laptop: boolean): string {
  const what =
    photos === 0
      ? L('the note', 'la nota')
      : photos === 1
        ? L('1 photo and the note', '1 foto y la nota')
        : L(`${photos} photos and the note`, `${photos} fotos y la nota`);
  return (
    // Run 91: the demo's reader is scripted, so its line says so where the model's name was.
    (import.meta.env.VITE_DEMO === 'true'
      ? run.onDevice
        ? L(`Scripted AI is reading ${what} ${onDeviceWords(laptop)}, in place of Gemini Nano.`, `La IA guionizada está leyendo ${what} ${onDeviceWords(laptop)}, en lugar de Gemini Nano.`)
        : L(`Scripted AI is reading ${what}, in place of Gemini in the cloud.`, `La IA guionizada está leyendo ${what}, en lugar de Gemini en la nube.`)
      : run.onDevice
        ? L(`Gemini Nano is reading ${what} on this device.`, `Gemini Nano está leyendo ${what} en este dispositivo.`)
        : L(`Gemini in the cloud is reading ${what}.`, `Gemini en la nube está leyendo ${what}.`)) +
    (run.attempt > 0 ? ` ${L('(second try)', '(segundo intento)')}` : '')
  );
}

function RunStatus({ photos, laptop }: { photos: number; laptop: boolean }) {
  const { state } = useController();
  const run = state.activeRun.value;
  const now = useNow(!!run);
  if (!run) return null;
  const secs = Math.max(0, Math.floor((now - run.startedAt) / 1000));
  return (
    <div class={`run-status ${run.onDevice ? 'is-device' : 'is-cloud'}`}>
      {/* Read out by the form's own status (above); this line is what the eye sees. */}
      <p class="run-status__line">
        <Icon name={run.onDevice ? 'chip' : 'cloud'} size={15} />
        <span>{runSentence(run, photos, laptop)}</span>
        <span class="run-status__secs" aria-hidden="true">
          {`${secs}\u202fs`}
        </span>
      </p>
      {secs >= SLOW_HINT_S && (
        <p class="run-status__hint muted">
          {run.onDevice
            ? L(
                'The first request after Chrome starts loads the model into memory, which can take up to a minute on some computers. Nothing leaves this device meanwhile.',
                'La primera solicitud tras abrir Chrome carga el modelo en memoria, y en algunas computadoras puede tardar hasta un minuto. Mientras tanto no sale nada de este dispositivo.',
              )
            : L('The cloud is slower than usual. Your photos and note are already saved on this device.', 'La nube va más lenta de lo normal. Sus fotos y su nota ya están guardadas en este dispositivo.')}
        </p>
      )}
      {secs >= OFFER_STOP_S && run.cancel && (
        <button type="button" class="btn btn--ghost btn--sm" onClick={run.cancel}>
          <Icon name="clock" size={14} /> {L('Save for later', 'Guardar para después')}
        </button>
      )}
    </div>
  );
}

function RetryCountdown({ photos }: { photos: number }) {
  const { state } = useController();
  const at = state.nextRetryAt.value;
  const now = useNow(at !== null);
  if (at === null || !state.online.value) return null;
  // The retry loop is shared: its next try can't send this report's photos without a yes (a one-time
  // yes covers one send), so this card shows no countdown.
  const ctx = {
    online: state.online.value,
    device: state.device.value,
    policy: state.policy.value.policy,
    photoConsent: state.sessionConsent.value,
    override: state.override.value,
    cloudCallsUsed: state.cloudCallsUsed.value,
  };
  if (photos > 0 && planRoute({ kind: 'triage', photos }, ctx).decision === 'needs_consent') return null;
  // Not a live region: it changes every second, and a screen reader would say each one. The reason
  // above it and the toast say it is saved and retried.
  return (
    <p class="muted retry-at">
      <Icon name="refresh" size={13} /> {L(`Next automatic try in ${inTime(at - now)}.`, `Próximo intento automático en ${inTime(at - now)}.`)}
    </p>
  );
}

/** How many details the note and the street lose before they leave this device, by sync or a cloud request. */
function RedactTag({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <span class="tag tag--redact">
      <Icon name="lock" size={13} />{' '}
      {L(`${n} detail${n === 1 ? '' : 's'} redacted before sending`, `${n} dato${n === 1 ? '' : 's'} se ocultará${n === 1 ? '' : 'n'} antes de enviar`)}
    </span>
  );
}

function LiveExtraction({ redactions, laptop }: { redactions: number; laptop: boolean }) {
  const c = useController();
  let ex = c.state.extraction.value;
  // Run 91: with nothing here to read as you type (a phone), the idle line gives the router's reason, never Gemini Nano on this device.
  if (ex.status === 'idle') {
    const plan = c.plan({ kind: 'extract', photos: 0 });
    if (plan.decision !== 'run') ex = { status: 'unavailable', reason: plan.reason };
  }
  if (ex.status === 'idle')
    return (
      <p class="live live--idle muted">
        {import.meta.env.VITE_DEMO === 'true'
          ? L(
              `As you type, scripted AI picks out people, needs and hazards ${onDeviceWords(laptop)}, in place of Gemini Nano.`,
              `Mientras escribe, la IA guionizada detecta personas, necesidades y peligros ${onDeviceWords(laptop)}, en lugar de Gemini Nano.`,
            )
          : L(
              'As you type, Gemini Nano picks out people, needs and hazards — on this device.',
              'Mientras escribe, Gemini Nano detecta personas, necesidades y peligros, en este dispositivo.',
            )}
      </p>
    );
  // With no built-in model the note is still redacted (by pattern) before it is sent, so the count shows here too.
  if (ex.status === 'unavailable')
    return (
      <p class="live live--off muted">
        {/* One flex item, so a long reason wraps beside its icon instead of leaving the icon on a line of its own. */}
        <span>
          <Icon name="chip" size={14} /> {ex.reason}
        </span>
        <RedactTag n={redactions} />
      </p>
    );
  // Run 81: a div like the result below, so the region stays the same element and the result is read
  // out as it replaces this line (a new live region that arrives with its words is often not read).
  if (ex.status === 'running')
    return (
      <div class="live live--running" aria-live="polite">
        <Spinner label={L('Reading note', 'Leyendo la nota')} /> {L('Reading note on-device…', 'Leyendo la nota en el dispositivo…')}
      </div>
    );
  const v = ex.value;
  return (
    <div class="live" aria-live="polite">
      <RouteBadge source={ex.source} ms={ex.ms} />
      {v.occupants > 0 && (
        <span class="tag tag--people">
          <Icon name="users" size={13} /> {count(v.occupants, ['person', 'people'], ['persona', 'personas'])}
        </span>
      )}
      <TagList needs={v.needs} hazards={v.hazards} />
      <RedactTag n={redactions} />
      {v.occupants <= 0 && !v.needs.length && !v.hazards.length && !redactions && <span class="muted">{L('Nothing urgent detected yet.', 'Nada urgente por ahora.')}</span>}
    </div>
  );
}

/**
 * The volunteer's own call at the door while the report waits for AI (run 39): on a phone with no built-in
 * model and no signal, the team can still rank it, on what the volunteer saw. One button until asked.
 */
function CallBox({ report }: { report: ReportView }) {
  const { actions } = useController();
  const call = report.call;
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = openFor === report.id;
  const [level, setLevel] = useState<DamageLevel | null>(null);
  const [needs, setNeeds] = useState<Need[]>([]);
  useLayoutEffect(() => setOpenFor(null), [report.id]);
  // The button pressed goes away as the box opens or closes: take focus to the group, then back.
  const opener = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    if (open) group.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"], button')?.focus();
    else opener.current?.focus();
  }, [open]);
  const toggle = (to: string | null) => {
    moved.current = true;
    setOpenFor(to);
  };
  const start = () => {
    setLevel(call?.level ?? null);
    setNeeds(call?.needs ?? []);
    toggle(report.id);
  };
  if (!open)
    return call ? (
      <div class="call call--set">
        <p class="call__line">
          <span class="field__label">{L('Your call', 'Su evaluación')}</span> <SeverityChip level={call.level} />
          <button ref={opener} type="button" class="btn btn--ghost btn--sm" onClick={start}>
            {L('Change', 'Cambiar')}
          </button>
        </p>
        <TagList needs={call.needs} />
      </div>
    ) : (
      <button ref={opener} type="button" class="btn btn--ghost call__open" onClick={start}>
        <Icon name="users" size={16} /> {L('Set the level yourself', 'Indique usted el nivel')}
      </button>
    );
  return (
    <div ref={group} class="call" role="group" aria-label={L('Your call at the door', 'Su evaluación en la puerta')}>
      <span class="field__label">{L('Your call at the door', 'Su evaluación en la puerta')}</span>
      <div class="level-picker" role="group" aria-label={L('Damage level', 'Nivel de daño')}>
        {DAMAGE_LEVELS.map((l) => (
          <button key={l} type="button" aria-pressed={l === level} class={`btn btn--sm sevbtn sevbtn--${l} ${l === level ? 'is-on' : ''}`} onClick={() => setLevel(l)}>
            {label(l)}
          </button>
        ))}
      </div>
      <div class="call__needs" role="group" aria-label={L('Needs', 'Necesidades')}>
        {NEEDS.map((n) => {
          const on = needs.includes(n);
          return (
            <button key={n} type="button" aria-pressed={on} class={`call__need ${on ? 'is-on' : ''}`} onClick={() => setNeeds(on ? needs.filter((x) => x !== n) : [...needs, n])}>
              {on ? <Icon name="check" size={13} /> : NEED_ICON[n] && <Icon name={NEED_ICON[n]!} size={13} />}
              {label(n)}
            </button>
          );
        })}
      </div>
      <div class="btn-row">
        <button
          type="button"
          class="btn btn--primary"
          aria-disabled={level ? undefined : 'true'}
          onClick={() => {
            if (!level) return;
            void actions.setCall(report.id, level, needs);
            toggle(null);
          }}
        >
          {L('Save my call', 'Guardar mi evaluación')}
        </button>
        <button type="button" class="btn btn--ghost" onClick={() => toggle(null)}>
          {L('Cancel', 'Cancelar')}
        </button>
      </div>
    </div>
  );
}

function ResultCard({ report, demo }: { report: ReportView; demo?: DemoControls }) {
  const c = useController();
  const { state, actions } = c;
  const busy = state.busy.value.has(report.id);
  // Try now and the second opinion stay focused while they work (aria-disabled: Chrome blurs a
  // disabled button, and the photo dialog then has nothing to give focus back to). When the answer
  // replaces them, a keyboard user lands on it.
  const secondRef = useRef<HTMLDivElement>(null);
  useKeepFocus('result-retry', () => [document.getElementById('result-title')]);
  // The button itself when it moves (back online it sits in the cloud line, otherwise at the card's foot).
  useKeepFocus('second-opinion', () => [secondRef.current, document.querySelector<HTMLElement>('#result [data-focus-group="second-opinion"]'), document.getElementById('result-title')]);
  // No built-in AI here (a phone): a teammate's laptop with Gemini Nano can assess it instead, by file.
  const device = state.device.value;
  const teamable = !report.handoff && !report.sample && (report.ai.status === 'awaiting' || report.ai.status === 'failed') && (device === 'unsupported' || device === 'unavailable');
  const [TeamSheet, setTeamSheet] = useState<null | (typeof import('./TeamLaptop'))['TeamRequestSheet']>(null);
  const [teamFor, setTeamFor] = useState<string | null>(null);
  const openTeam = async () => {
    let m: Awaited<ReturnType<typeof loadTeamLaptop>>;
    try {
      m = await loadTeamLaptop();
    } catch (e) {
      // Its code comes on first use; the next press fetches it again (src/app/lazyChunk.ts).
      actions.toast('warn', notLoaded(e, L("Couldn't load the team-laptop steps. Try again once online.", 'No se pudieron cargar los pasos de la laptop del equipo. Vuelva a intentarlo con conexión.')), 8000);
      return;
    }
    setTeamSheet(() => m.TeamRequestSheet);
    setTeamFor(report.id);
  };
  const receipt = state.reportReceipts.value[report.id];
  // Run 87: who read the note's words: Gemini, or in the demo its scripted rules.
  const reader = demo?.ui.read ?? GEMINI_READ;
  const secondReceipt = state.secondOpinionReceipts.value[report.id];
  const photosOut = (r: Receipt | undefined) => (r ? r.attempts.reduce((a, b) => a + b.photosSentToCloud, 0) : 0);
  const photosSent = photosOut(receipt) + photosOut(secondReceipt);
  // Both are per report, so another report never renders open, not even for a frame.
  const [correctingFor, setCorrectingFor] = useState<string | null>(null);
  const correcting = correctingFor === report.id;
  const [fullFor, setFullFor] = useState<string | null>(null);
  const full = fullFor === report.id;
  const t = report.triage;
  // Run 88: a report's result rises into place the first time it shows (CSS: .is-landing). A new report landing
  // straight after another swaps to an identical keyframe (.is-landing-b) so the same elements run it again.
  const landing = useRef<{ id: string; b: boolean; at: number } | null>(null);
  const prev = landing.current;
  const now = Date.now();
  if (!t) waited.add(report.id);
  else if (!landed.has(report.id)) {
    landed.add(report.id);
    if (report.createdAt >= OPENED_AT || waited.has(report.id)) landing.current = { id: report.id, b: !!prev && !prev.b, at: now };
  }
  // Landed: the class goes at the next render, so a part that comes later (Looks right's line) just shows.
  if (landing.current && (landing.current.id !== report.id || now - landing.current.at > 600)) landing.current = null;
  const land = landing.current ? (landing.current.b ? ' is-landing is-landing-b' : ' is-landing') : '';
  // Coming back to a report starts it closed too. A layout effect, so it runs before the next paint
  // and can never undo a tap.
  useLayoutEffect(() => {
    setFullFor(null);
    setCorrectingFor(null);
  }, [report.id]);
  // The redacted note shows two lines until asked; the toggle says so when that hides some of it.
  const textRef = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || full) return;
    const check = () => {
      const n = el.querySelector<HTMLElement>('.is-clamped');
      setClipped(!!n && n.scrollHeight > n.clientHeight + 1);
    };
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [report.id, full, report.noteRedacted]);
  const policy = state.policy.value.policy;
  const lowConfidence =
    t && policy.secondOpinionAt !== 'never' && (t.confidence === 'low' || (policy.secondOpinionAt === 'medium' && t.confidence === 'medium'));
  const online = state.online.value;
  const so = report.secondOpinion;
  // The other way, from this session's receipt: not for a team laptop's run, and not "the cloud would send" once a
  // second opinion sent anything there anyway (the photo, or a note-only request). While one is landing (busy, or
  // answered and not yet on the report), the line and its button stay put until its answer takes their place.
  const answering = busy || (!!secondReceipt?.source && !so && !report.sample && !report.handoff);
  const alt =
    report.ai.status === 'done' &&
    report.ai.via !== 'team_laptop' &&
    receipt?.notTaken &&
    receipt.notTaken.route === (report.ai.source === 'on_device' ? 'in_cloud' : 'on_device') &&
    !(receipt.notTaken.route === 'in_cloud' && (photosOut(receipt) > 0 || !!so || (!answering && !!secondReceipt?.attempts.some((a) => a.cloudBytes > 0))))
      ? receipt.notTaken
      : undefined;
  // Run 92: an on-device read's cloud line offers the cloud's read once there's signal (low confidence keeps its own prompt).
  const offer = alt?.route === 'in_cloud' && !lowConfidence && !so;
  // Whether a press would ask first, as it is now: a yes for the session or the team's policy changes it.
  const askFirst = alt?.route === 'in_cloud' && alt.photos > 0 && policy.cloudPhotoPolicy === 'ask' && state.sessionConsent.value !== 'granted';
  const adds = so && t ? [...so.triage.needs.filter((n) => !t.needs.includes(n)), ...so.triage.hazards.filter((h) => !t.hazards.includes(h))].map(label).join(', ') : '';
  const secondButton = (
    <button
      type="button"
      class="btn btn--ghost btn--sm"
      disabled={!online}
      aria-disabled={busy ? 'true' : undefined}
      aria-busy={busy ? 'true' : undefined}
      data-focus-group="second-opinion"
      onClick={() => !busy && void actions.secondOpinion(report.id)}
    >
      {busy ? <Spinner /> : <Icon name="cloud" size={15} />} {L('Get a cloud second opinion', 'Pedir una segunda opinión en la nube')}
    </button>
  );
  // Run 92: the cloud's read in the card's own words, with its time; the second band, under the first read's.
  const second = so && (
    <div class={`second ${so.agrees ? 'is-agree' : 'is-disagree'}`} ref={secondRef} tabIndex={-1}>
      <RouteBadge
        source="in_cloud"
        ms={so.ms}
        sent={secondReceipt ? secondReceipt.attempts.reduce((a, b) => a + b.cloudBytes, 0) : undefined}
        where={cap(L('second opinion ', 'segunda opinión ') + whereRan('in_cloud', undefined, photosOut(secondReceipt), policy.cloudPhotoPolicy))}
        how={demo ? <demo.ui.Scripted route="in_cloud" /> : L('Gemini via Firebase AI Logic', 'Gemini con Firebase AI Logic')}
      />
      {/* Run 96: the band says it's the second opinion (after a cloud read the two bands would read the same). */}
      <span>
        {so.agrees ? L('Agrees:', 'Coincide:') : L('Differs:', 'No coincide:')} <SeverityChip level={so.triage.damageLevel} />
        {!so.agrees && L(' — verify on site', ' — verifique en el lugar')}
        {adds && L(` · adds: ${adds}`, ` · añade: ${adds}`)}
      </span>
    </div>
  );
  // What Lantern ranks it by: the read, plus what a second opinion added (its chips and its why).
  const ranked = rankedTriage(report);
  // Run 96: the second read landing on this card, not one already there: on a short phone the press was at the
  // card's foot, so bring the two bands up.
  const soSeen = useRef({ id: report.id, so: !!so });
  useEffect(() => {
    const was = soSeen.current;
    soSeen.current = { id: report.id, so: !!so };
    if (so && was.id === report.id && !was.so)
      requestAnimationFrame(() => secondRef.current && revealBand(secondRef.current, document.querySelector<HTMLElement>('#result .result__top > .route-badge') ?? undefined));
  }, [report.id, so]);
  useEffect(() => {
    shownReportId = report.id;
    const waiting = pendingReveal;
    if (waiting?.id === report.id) {
      pendingReveal = null;
      if (Date.now() - waiting.at <= REVEAL_WAIT_MS) revealResultCard();
    }
    return () => {
      if (shownReportId === report.id) shownReportId = null;
    };
  }, [report.id]);

  return (
    <>
    <Card
      title={L('Assessment', 'Evaluación')}
      icon="sparkle"
      id="result"
      class={`result${land}`}
      focusableTitle
      actions={
        <>
          <SyncBadge report={report} />
        </>
      }
    >
      {/* Run 107 (demo build): on a phone, one bad night as a band over the first card's title (src/ui/beforeAfter.tsx). */}
      {import.meta.env.VITE_DEMO === 'true' ? <NightStrip id={report.id} show={!!t && !!demo?.handheld} /> : null}
      {/* Outside the waiting block, so the sheet stays open while the result lands (the demo shows each step). */}
      {TeamSheet && teamFor === report.id && <TeamSheet report={report} demo={!!demo} onClose={() => setTeamFor(null)} />}
      {!t ? (
        <div class="result__waiting">
          {report.ai.status === 'awaiting' ? (
            <>
              <p class="plan-hint is-wait">
                <Icon name="clock" size={15} /> {report.ai.reason}
              </p>
              <p class="muted">
                {report.call
                  ? L('Photos and the full note never sync to the team. Until this is assessed, the team sees the place, its status and your call: the level and needs, nothing else.', 'Las fotos y la nota completa nunca se sincronizan con el equipo. Hasta que se evalúe, el equipo ve el lugar, su estado y su evaluación: el nivel y las necesidades, nada más.')
                  : L('Photos and the full note never sync to the team. Until this is assessed, the team sees only the place and its status.', 'Las fotos y la nota completa nunca se sincronizan con el equipo. Hasta que se evalúe, el equipo solo ve el lugar y su estado.')}
              </p>
              {!report.sample && !report.handoff && <CallBox report={report} />}
              <RetryCountdown photos={report.photoCount} />
            </>
          ) : report.ai.status === 'failed' ? (
            <p class="error">{report.ai.error}</p>
          ) : (
            <p>
              <Spinner /> {L('Assessing…', 'Evaluando…')}
            </p>
          )}
          <div class="btn-row">
            <button
              type="button"
              class="btn"
              aria-disabled={busy ? 'true' : undefined}
              aria-busy={busy ? 'true' : undefined}
              data-focus-group="result-retry"
              onClick={() => !busy && void actions.retry(report.id, true)}
            >
              {busy ? <Spinner /> : <Icon name="refresh" size={16} />} {L('Try now', 'Intentar ahora')}
            </button>
            {teamable && (
              <button type="button" class="btn btn--ghost" aria-disabled={busy ? 'true' : undefined} data-focus-group="result-retry" onClick={() => !busy && void openTeam()}>
                <Icon name="laptop" size={16} /> {L('Use a team laptop', 'Usar una laptop del equipo')}
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div class="result__top">
            {/* Run 60: the team's priority leads, the queue row's one chip from the same score (someone trapped
                is Critical, Rick's default), and the level is its dot and word, as in the queue. */}
            <TierChip tier={urgencyTier(urgencyScore(report))} large />
            <SeverityChip level={t.damageLevel} />
            <span class="muted">{label(t.structureType)}</span>
            {/* Run 89: in words, where it ran (with your OK, only when a photo went after a yes) and what ran it;
                in the demo, the scripted stand-in, never a model's name as what ran. */}
            {report.ai.status === 'done' && (
              <RouteBadge
                source={report.ai.source}
                via={report.ai.via}
                ms={report.ai.ms}
                sent={receipt ? receipt.attempts.reduce((a, b) => a + b.cloudBytes, 0) : undefined}
                where={cap(whereRan(report.ai.source, report.ai.via, photosOut(receipt), policy.cloudPhotoPolicy, !!demo?.handheld))}
                how={
                  demo ? (
                    <demo.ui.Scripted route={report.ai.source} />
                  ) : report.ai.source === 'on_device' ? (
                    L('Gemini Nano in desktop Chrome', 'Gemini Nano en Chrome de escritorio')
                  ) : (
                    L('Gemini via Firebase AI Logic', 'Gemini con Firebase AI Logic')
                  )
                }
              />
            )}
            {/* Run 96: the second read is a band right under the first, whatever ran the first: at the card's foot a
                phone's landed under its tab bar. */}
            {second}
            {alt &&
              (offer && online ? (
                <div class="refine">
                  <RouteNotTakenLine notTaken={alt} offline={false} askFirst={askFirst} />
                  {secondButton}
                </div>
              ) : (
                <RouteNotTakenLine notTaken={alt} offline={!online} askFirst={askFirst} />
              ))}
            {import.meta.env.VITE_DEMO === 'true' ? <DemoWhy t={ranked!} id={report.id} /> : <WhyTier t={ranked!} />}
          </div>
          {/* At a glance: the level and where it ran, what to act on, then the numbers, each said once. */}
          <TagList needs={ranked!.needs} hazards={ranked!.hazards} />
          <dl class="facts facts--strip">
            {t.waterLineInches > 0 && (
              <div>
                <dt>{L('Water line', 'Nivel del agua')}</dt>
                <dd>
                  ~{t.waterLineInches} {L('in', 'pulg')}
                </dd>
              </div>
            )}
            {t.occupants > 0 && (
              <div>
                <dt>{L('People on site', 'Ocupantes')}</dt>
                <dd>{t.occupants}</dd>
              </div>
            )}
            <div>
              <dt>{L('AI confidence', 'Confianza de la IA')}</dt>
              <dd class={`conf conf--${t.confidence}`}>{confidenceLabel(t.confidence)}</dd>
            </div>
            <div>
              <dt>{L('Photos', 'Fotos')}</dt>
              <dd>
                {/* Where the photo files are kept: on this device, never synced to the team. That stays
                    true after a cloud send, which this session's receipt records (a reload forgets it). */}
                {/* Run 59: in a phone's narrow card the count keeps the value's line and "on device" goes under it
                    in small type (CSS), so it never breaks mid-phrase; the text is the same either way. */}
                {report.photoCount}
                <span class="facts__where">
                  <span class="facts__sep"> · </span>
                  {L('on device', 'en el dispositivo')}
                </span>
                {report.ai.status === 'done' && report.ai.via === 'team_laptop' && (
                  <span class="facts__note">{L('also sent to a team laptop, by file', 'también se envió a una laptop del equipo, por archivo')}</span>
                )}
                {photosSent > 0 && (
                  <span class="facts__note">
                    {L('also sent to the cloud\u00a0AI', `también se ${report.photoCount === 1 ? 'envió' : 'enviaron'} a la IA en la nube`)}
                  </span>
                )}
              </dd>
            </div>
          </dl>
          {/* The note the team gets shows two lines: its [person] and [phone] are the redaction a visitor
              looks for. The AI's sentence mostly repeats the chips and the strip, so it waits for a tap. */}
          <div class={`result__text ${full ? 'is-full' : ''}`} ref={textRef} id={`result-text-${report.id}`}>
            {report.noteRedacted && (
              <p class="note-redacted">
                <Icon name="lock" size={14} />{' '}
                <span class={full ? '' : 'is-clamped'}>
                  <span class="sr-only">{L('Note the team gets: ', 'Nota que recibe el equipo: ')}</span>
                  <NoteMarks report={report} reader={reader} />
                </span>
              </p>
            )}
            {full && (
              <p class="result__summary">
                <span class="result__label">{L('AI summary', 'Resumen de la IA')}</span> <span lang="en">{t.summary}</span>
              </p>
            )}
            {/* Run 86: the words behind each chip, in words (src/ui/NoteMarks.tsx). */}
            {full && <NoteMarks report={report} reader={reader} list />}
            <button
              type="button"
              class="result__more"
              aria-expanded={full}
              aria-controls={`result-text-${report.id}`}
              onClick={() => setFullFor(full ? null : report.id)}
            >
              {full
                ? L('Show less', 'Mostrar menos')
                : clipped
                  ? L('AI summary and full note', 'Resumen de la IA y nota completa')
                  : L('AI summary', 'Resumen de la IA')}
              <Icon name="chevronDown" size={14} />
            </button>
          </div>

          {report.verified ? (
            <p class="verified">
              <Icon name="checkCircle" size={16} />{' '}
              {report.call && report.verified.at === report.call.at ? (
                // The AI's assessment landed on the volunteer's call at the door (run 39): theirs stands.
                report.verified.aiLevel && report.verified.aiLevel !== t.damageLevel ? (
                  L(`Your call at the door stands (AI said ${label(report.verified.aiLevel)})`, `Su evaluación en la puerta se mantiene (la IA dijo ${label(report.verified.aiLevel)})`)
                ) : (
                  L('Your call at the door; the AI agrees', 'Su evaluación en la puerta; la IA coincide')
                )
              ) : (
                <>
                  {L('Verified by a volunteer', 'Verificado por un voluntario')}
                  {report.verified.aiLevel && report.verified.aiLevel !== t.damageLevel ? L(` (AI said ${label(report.verified.aiLevel)})`, ` (la IA dijo ${label(report.verified.aiLevel)})`) : ''}
                </>
              )}
            </p>
          ) : (
            <div class="verify">
              <span class="field__label">{L('Does this match what you see?', '¿Coincide con lo que ve?')}</span>
              {!correcting ? (
                <div class="btn-row">
                  <button type="button" class="btn btn--good" onClick={() => void actions.verify(report.id, t.damageLevel)}>
                    <Icon name="check" size={16} /> {L('Looks right', 'Es correcto')}
                  </button>
                  <button type="button" class="btn" onClick={() => setCorrectingFor(report.id)}>
                    {L('Correct level', 'Corregir nivel')}
                  </button>
                </div>
              ) : (
                <div class="level-picker" role="group" aria-label={L('Correct damage level', 'Corregir el nivel de daño')}>
                  {DAMAGE_LEVELS.map((l: DamageLevel) => (
                    <button
                      key={l}
                      type="button"
                      class={`btn btn--sm sevbtn sevbtn--${l} ${l === t.damageLevel ? 'is-on' : ''}`}
                      onClick={() => {
                        void actions.verify(report.id, l);
                        setCorrectingFor(null);
                      }}
                    >
                      {label(l)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {!so && !offer && (lowConfidence || report.ai.status === 'done') && (
            <div class={`second-offer ${lowConfidence ? 'is-suggested' : ''}`}>
              {lowConfidence && <span>{L('Low confidence on-device. ', 'Confianza baja en el dispositivo. ')}</span>}
              {secondButton}
            </div>
          )}
          {receipt && <ReceiptView receipt={receipt} />}
          {secondReceipt && <ReceiptView receipt={secondReceipt} title={L('Second opinion receipt', 'Recibo de la segunda opinión')} />}
        </>
      )}
    </Card>
    {demo && t && <demo.ui.Scripted />}
    </>
  );
}

export function SyncBadge({ report }: { report: ReportView }) {
  const waiting = L('Saved on device · waiting to sync', 'Guardado en el dispositivo · por sincronizar');
  const map = {
    pending: { icon: 'sync' as const, text: waiting, cls: 'is-pending' },
    synced: { icon: 'checkCircle' as const, text: L('Synced', 'Sincronizado'), cls: 'is-synced' },
    error: { icon: 'alert' as const, text: L('Sync rejected', 'Sincronización rechazada'), cls: 'is-error' },
    local: { icon: 'sync' as const, text: waiting, cls: 'is-pending' },
  };
  const m = map[report.sync];
  return (
    <span class={`sync ${m.cls}`} title={m.text}>
      <Icon name={m.icon} size={14} />
      <span>{m.text}</span>
    </span>
  );
}

function ReportRow({ report, onOpen, active }: { report: ReportView; onOpen: () => void; active: boolean }) {
  const [thumb, setThumb] = useState<string | null>(null);
  const c = useController();
  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    void loadPhotosFor(c.deps.evidence, report.id).then((u) => {
      url = u;
      if (alive) setThumb(u);
      else if (u) URL.revokeObjectURL(u);
    });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [report.id]);
  const t = report.triage;
  // Run 91: the row's first need in NEEDS order (trapped first), else its first hazard; while it waits, the
  // volunteer's own call. So homes on one street read apart.
  const needs = NEEDS.filter((n) => (t ? t.needs : (report.call?.needs ?? [])).includes(n));
  const marks: (Need | Hazard)[] = [...needs, ...(t?.hazards ?? [])];
  const top = marks[0];
  const need = needs.length > 0;
  return (
    <li>
      <button type="button" class={`report-row ${active ? 'is-active' : ''}`} onClick={onOpen}>
        <span class="report-row__thumb">{thumb ? <img src={thumb} alt="" /> : <Icon name="image" size={18} />}</span>
        <span class="report-row__main">
          <span class="report-row__line">
            {t ? <SeverityChip level={t.damageLevel} /> : <span class="sev sev--pending">{L('Awaiting AI', 'Esperando IA')}</span>}
            <span class="report-row__area">{report.area || L('No street given', 'Sin calle')}</span>
          </span>
          {top && (
            <span class="report-row__tags">
              <span class={`tag tag--${need ? 'need' : 'hazard'}${top === 'trapped' ? ' tag--trapped' : ''}`}>
                <Icon name={(need ? NEED_ICON[top as Need] : HAZARD_ICON[top as Hazard]) ?? (need ? 'users' : 'alert')} size={13} />
                {label(top)}
              </span>
              {marks.length > 1 && <span class="report-row__more">+{marks.length - 1}</span>}
            </span>
          )}
          <span class="report-row__meta muted">
            {timeAgo(report.createdAt)}
            {report.ai.status === 'done' && <RouteBadge source={report.ai.source} via={report.ai.via} compact />}
            {!t && report.call && (
              <span>
                {L('Your call', 'Su evaluación')}: <SeverityChip level={report.call.level} />
              </span>
            )}
          </span>
        </span>
        {(() => {
          const syncText =
            report.sync === 'synced'
              ? L('Synced', 'Sincronizado')
              : report.sync === 'error'
                ? L('Sync rejected', 'Sincronización rechazada')
                : L('Waiting to sync', 'Por sincronizar');
          // The dot alone is invisible to a screen reader: its state is also in words.
          return (
            <span class={`dot-sync is-${report.sync}`} title={syncText}>
              <span class="sr-only">{syncText}</span>
            </span>
          );
        })()}
      </button>
    </li>
  );
}
