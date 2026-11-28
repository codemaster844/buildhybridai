import { batch, computed, signal } from '@preact/signals';
import { estimateCloudBytes, type ImageInput, type InferenceEngine } from '../ai/engine';
import { applyReceipt, EMPTY_LEDGER, loadLedger, saveLedger, type Ledger } from '../ai/ledger';
import { parsePolicy, type ParsedPolicy } from '../ai/policy';
import { planRoute } from '../ai/router';
import { runTask, type RunResult } from '../ai/runner';
import { keepQuotes, withoutQuotes } from '../data/evidence';
import { backoffMs, diagnose, failureFix, failureText, type FailureCause } from '../ai/failures';
import { EXTRACT, SECOND_OPINION, SITREP, TRIAGE, limitImages, sitrepText, triageText } from '../ai/tasks';
import { checkTrapped } from '../ai/trappedCheck';
import type { Consent, DeviceAvailability, InferenceSource, NoteLanguage, Receipt, RouteContext, RouteOverride, RoutePlan, TaskMeta } from '../ai/types';
import { NEEDS, type DamageLevel, type Extraction, type GeoPoint, type Incident, type Need, type Report, type Sitrep, type Triage } from '../data/model';
import { toImageInputs, type EvidenceStore, type StoredPhoto } from '../data/photos';
import { redact, redactArea } from '../data/redact';
import { L, count, label, uiLang } from '../i18n';
import type { Repo, ReportView } from '../data/repoCore';
import { buildSitrepPayload, foldCall, isRanked, type SitrepPayload } from '../data/stats';
import { PRACTICE_COUNT, practiceReports, sampleHandoffReports } from '../data/sampleTeam';
import { buildHandoff, mergeHandoff, parseHandoff, type HandoffFile, type HandoffParse, type HandoffStore } from '../data/handoff';
import type { TeamFileError, TeamRequest, TeamBatch, TeamMaps, TeamResult } from '../data/teamAssess';
import { teamAssessChunk } from './lazyChunk';
import type { SelfCheckRun } from '../ai/selfcheck';
import { DEVICE_MAX_IMAGES } from '../ai/router';
import type { InflightEntry, Journal } from '../data/journal';
import type { TriageRead } from '../ai/parse';

export type ConsentAnswer = 'once' | 'session' | 'deny';

export interface ConsentRequest {
  task: 'triage' | 'secondOpinion';
  photos: number;
  plan: RoutePlan;
  /** Run 55: the size of the request a yes sends (`estimateCloudBytes`, as its attempt will count it). */
  bytes?: number;
  resolve: (a: ConsentAnswer) => void;
}

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'warn' | 'error';
  text: string;
}

export type ExtractionState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'done'; value: Extraction; ms: number; source: InferenceSource }
  | { status: 'unavailable'; reason: string };

export interface SitrepDraft {
  running: boolean;
  text: string;
  source?: InferenceSource;
  receipt?: Receipt;
  error?: string;
  payload?: SitrepPayload;
  reason?: string;
  /** Built with practice reports from the sample teams, so it was not saved to the incident. */
  practice?: boolean;
  /** Run 49: the drill was asked for (the cloud's stream is cut partway, on purpose). */
  drill?: boolean;
  /**
   * The cloud leg failed and Gemini Nano took over (a drill's cut, or a real one): when the cloud
   * stopped, whether it was staged, and why. Set as the device leg starts, so the card can say it then.
   */
  takeover?: { afterMs: number; staged: boolean; cause?: FailureCause };
  /** Run 64: where the attempt now writing runs, named only when its mode pins it (ONLY_IN_CLOUD, ONLY_ON_DEVICE). */
  live?: InferenceSource;
}

/** Run 49: how long the cloud's text is on screen before the drill cuts the signal. */
export const DRILL_DROP_MS = 400;

/** The AI request in progress (the Field view shows where it runs and for how long). */
export interface ActiveRun {
  task: 'triage' | 'secondOpinion';
  /** Where the current attempt runs (false: the cloud). */
  onDevice: boolean;
  /** Attempt number, 0 = first; 1+ = a retry or fallback. */
  attempt: number;
  startedAt: number;
  /** Set when the volunteer can stop it and keep the report for later. */
  cancel?: () => void;
}

/** The last failure of a cloud request, for Hybrid AI → cloud status (and whoever deployed it). */
export interface CloudProblem {
  cause: FailureCause;
  text: string;
  fix?: string;
  detail?: string;
  at: number;
}

export interface AssessDraft {
  note: string;
  area: string;
  photos: StoredPhoto[];
  location?: GeoPoint;
}

export interface ControllerDeps {
  engine: InferenceEngine;
  repo: Repo;
  evidence: EvidenceStore;
  storage?: Storage;
  /** Outbox for reports created before sign-in (optional; tests can omit). */
  outbox?: { put(r: Report): Promise<void>; all(): Promise<Report[]>; remove(id: string): Promise<void> };
  now?: () => number;
  newId?: () => string;
  /** Firestore network switch, used by "Simulate offline" (optional). */
  network?: { disable(): Promise<void>; enable(): Promise<void> };
  /** Write-ahead journal: an assessment cut off by a closed or crashed tab comes back (optional). */
  journal?: Journal;
  /** Reports imported from hand-off files, kept on this device per incident (optional). */
  handoff?: HandoffStore;
  /** Phone demo only: a team laptop's own simulated Gemini Nano, so one device can play both parts. */
  teamLaptopEngine?: () => InferenceEngine;
}

/** What opening a team-laptop file did: a request to assess here, or a result applied to my report. */
export type TeamFileOpen =
  | { ok: false; error: TeamFileError | 'no_report' | 'not_waiting' | 'no_incident' }
  | { ok: true; kind: 'request'; request: TeamRequest }
  | { ok: true; kind: 'result'; reportId: string; level: DamageLevel; already: boolean }
  /** A day's reports from a teammate's phone, for this laptop's Gemini Nano. */
  | { ok: true; kind: 'batch'; batch: TeamBatch; skipped: number }
  /** A laptop's results for my waiting reports: `applied` now, `already` there, `other` not mine or not waiting. */
  | { ok: true; kind: 'batch_result'; applied: number; already: number; other: number; levels: DamageLevel[]; maps?: unknown };

/** Assessing a teammate's report on this laptop: the result file to send back, or why not. */
export type TeamAssess =
  | { ok: true; triage: Triage; ms: number; text: string; name: string }
  | { ok: false; reason: 'no_device' | 'failed'; message: string };

/** What importing a hand-off file did (for the toast and the team leader's card). */
export type HandoffImport =
  | { ok: false; error: Extract<HandoffParse, { ok: false }>['error'] | 'no_incident' }
  | {
      ok: true;
      incident: { id: string; name: string };
      /** The file is from another incident: its reports were kept for it, but are not shown here. */
      otherIncident: boolean;
      sample: boolean;
      added: number;
      updated: number;
      /** Already on this device (this device's own copy, or a newer import). */
      unchanged: number;
      /** Failed validation (left out). */
      skipped: number;
    };

const LANG_KEY = 'lantern.noteLanguage';
/** Practice reports added on this browser: { incidentId, at, center? } (they are rebuilt from it). */
const PRACTICE_KEY = 'lantern.practice.v1';
interface PracticeMark {
  incidentId: string;
  at: number;
  center?: GeoPoint;
}
function loadPractice(storage: Storage | undefined): PracticeMark | null {
  try {
    const m = JSON.parse(storage?.getItem(PRACTICE_KEY) ?? 'null') as PracticeMark | null;
    return m && typeof m.incidentId === 'string' && typeof m.at === 'number' ? m : null;
  } catch {
    return null;
  }
}
/** A model download with no progress for this long gets a "may be paused" hint. */
export const DOWNLOAD_STALL_MS = 45_000;
function loadNoteLanguage(storage: Storage | undefined): NoteLanguage {
  try {
    return storage?.getItem(LANG_KEY) === 'es' ? 'es' : 'en';
  } catch {
    return 'en';
  }
}

const randomId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
};

export type Controller = ReturnType<typeof createController>;

export function createController(deps: ControllerDeps) {
  const now = deps.now ?? (() => Date.now());
  const newId = deps.newId ?? randomId;

  /** The incident's latest reports from the repo (Firestore and its offline cache): `REPORT_WINDOW`. */
  const remoteReports = signal<ReportView[]>([]);
  /** Whether that window is full (there may be older reports Command doesn't count). */
  const windowFull = signal(false);
  /** This user's own reports in the incident, outside the window too (`watchOwnReports`). */
  const ownReports = signal<ReportView[]>([]);
  /** Every report the repo gave this device: the window, plus its own older ones. */
  const repoReports = computed(() => mergeReports(remoteReports.value, ownReports.value));
  /**
   * Reports created before sign-in finished (e.g. the app was first opened with no signal). They
   * wait in the on-device outbox and are shown like any other report until the repo has them.
   */
  const localReports = signal<ReportView[]>([]);
  /** Practice reports from the fictional sample teams (hosted app, opt-in): never uploaded. */
  const sampleReports = signal<ReportView[]>([]);
  /** Where and when they were placed (also in storage, which can be blocked). */
  let practiceMark: PracticeMark | null = null;
  /**
   * Practice reports added before the volunteer's first GPS fix (the tour's first tap, run 47) sit
   * around a default spot; the first fix in that incident moves them around it, so the relative map
   * keeps its scale instead of spanning a continent.
   */
  function centerPractice(incidentId: string, at: GeoPoint | undefined) {
    const m = practiceMark;
    if (!at || !m || m.center || m.incidentId !== incidentId) return;
    practiceMark = { ...m, center: { lat: at.lat, lng: at.lng } };
    sampleReports.value = practiceReports(m.incidentId, m.at, practiceMark.center);
    try {
      deps.storage?.setItem(PRACTICE_KEY, JSON.stringify(practiceMark));
    } catch {
      /* storage blocked: they last for this visit */
    }
  }
  /** Reports imported from hand-off files for the open incident: read-only, never uploaded. */
  const handedOff = signal<ReportView[]>([]);
  const incident = signal<Incident | null>(null);

  const state = {
    online: signal(typeof navigator === 'undefined' ? true : navigator.onLine),
    /** The browser's real connectivity; `online` is this AND NOT simulatedOffline. */
    realOnline: signal(typeof navigator === 'undefined' ? true : navigator.onLine),
    simulatedOffline: signal(false),
    device: signal<DeviceAvailability>('unsupported'),
    downloadProgress: signal<number | null>(null),
    downloadError: signal<string | null>(null),
    /** Technical detail of the last download failure (for chrome://on-device-internals comparisons). */
    downloadErrorDetail: signal<string | null>(null),
    /** True while a download is running but no progress has arrived for a while. */
    downloadStalled: signal(false),
    /** The photo assessment running right now, if any. */
    activeRun: signal<ActiveRun | null>(null),
    /** When saved reports will be retried automatically (after a temporary failure), if scheduled. */
    nextRetryAt: signal<number | null>(null),
    cloudProblem: signal<CloudProblem | null>(null),
    policy: signal<ParsedPolicy>(parsePolicy({})),
    override: signal<RouteOverride>('auto'),
    sessionConsent: signal<Consent>('unknown'),
    ledger: signal<Ledger>(loadLedger(deps.storage)),
    /** Language volunteers write notes in on this device; assessments are always stored in English. */
    noteLanguage: signal<NoteLanguage>(loadNoteLanguage(deps.storage)),
    receipts: signal<Receipt[]>([]),
    cloudCallsUsed: signal(0),
    uid: signal<string | null>(null),
    incident,
    /**
     * Every report this device knows: repo reports (its own older ones too) plus outbox reports the
     * repo doesn't have yet. My reports, the background pass and every lookup by id use this.
     */
    reports: computed(() => withLocal(repoReports.value)),
    /**
     * What Command counts and the situation report reads: the incident's latest `REPORT_WINDOW`
     * reports (the same on every device), plus this device's outbox, hand-offs and practice.
     */
    incidentReports: computed(() => withLocal(remoteReports.value)),
    /** The window is full: Command says its counts are the latest `REPORT_WINDOW`. */
    reportWindowFull: computed(() => windowFull.value),
    /** How many practice reports are shown (0: none added). */
    practiceCount: computed(() => sampleReports.value.length),
    /** Handed-off reports shown (real and sample). */
    handoffCount: computed(() => handedOff.value.filter((r) => r.incidentId === incident.value?.id).length),
    /** Any fictional report on screen (practice or a sample hand-off): nothing written from it is saved. */
    practiceActive: computed(() => sampleReports.value.length > 0 || handedOff.value.some((r) => r.sample && r.incidentId === incident.value?.id)),
    sitreps: signal<Sitrep[]>([]),
    consentRequest: signal<ConsentRequest | null>(null),
    extraction: signal<ExtractionState>({ status: 'idle' }),
    sitrep: signal<SitrepDraft | null>(null),
    toasts: signal<Toast[]>([]),
    busy: signal<ReadonlySet<string>>(new Set()),
    lastAssessedId: signal<string | null>(null),
    /** Reports created in this session, with the connectivity when Assess was pressed (the quick tour reads it). */
    assessments: signal<{ id: string; online: boolean }[]>([]),
    /** Latest route receipt per report for its assessment (local only — receipts never sync). */
    reportReceipts: signal<Record<string, Receipt>>({}),
    /** The cloud second opinion's receipt per report, kept apart so the assessment's own badge counts only its own bytes. */
    secondOpinionReceipts: signal<Record<string, Receipt>>({}),
  };

  /** Repo reports plus this incident's outbox, hand-off and practice reports. */
  function withLocal(repo: ReportView[]): ReportView[] {
    const here = (r: ReportView) => r.incidentId === incident.value?.id;
    return withPractice(
      // This device's own copy (repo, then outbox) always wins over a handed-off one.
      mergeReports(mergeReports(repo, localReports.value.filter(here)), handedOff.value.filter(here)),
      sampleReports.value.filter(here),
    );
  }

  /** Reports from either repo listener: settle what this device was waiting to see arrive. */
  function arrived(reports: ReportView[]) {
    if (assessedHere.size) for (const r of reports) if (assessedHere.has(r.id) && !isWaiting(r)) assessedHere.delete(r.id);
    // A handed-off report that has now synced from its author's device: the synced copy replaces it.
    if (handedOff.value.length && reports.length) {
      const ids = new Set(reports.map((r) => r.id));
      const left = handedOff.value.filter((r) => !ids.has(r.id));
      if (left.length !== handedOff.value.length) {
        handedOff.value = left;
        const inc = state.incident.value;
        if (inc) void deps.handoff?.save(inc.id, left.map(stripView)).catch(() => {});
      }
    }
    if (awaitingDurable.size) for (const r of reports) if (awaitingDurable.has(r.id)) journalRemove(r.id);
    // Outbox reports that have reached the repo are shown from there now.
    if (localReports.value.length && reports.length) {
      const ids = new Set(reports.map((r) => r.id));
      const left = localReports.value.filter((r) => !ids.has(r.id));
      if (left.length !== localReports.value.length) localReports.value = left;
    }
    tryUntriedOnce();
  }

  const derived = {
    /** This device's reports still to upload (handed-off ones sync from their authors' devices). */
    pendingSync: computed(() => state.reports.value.filter((r) => !r.handoff && !r.sample && (r.sync === 'pending' || r.sync === 'local')).length),
    awaitingAi: computed(() => state.reports.value.filter((r) => r.ai.status === 'awaiting' || r.ai.status === 'failed').length),
    /** My waiting reports in the open incident: what Field offers to send to a team laptop in one file. */
    teamWaiting: computed(() => teamWaiting().length),
    myReports: computed(() => state.reports.value.filter((r) => isMine(r))),
    /** Reports from other volunteers (not practice ones): 0 on a new incident only one person uses. */
    teamReports: computed(() => state.reports.value.filter((r) => !r.sample && !isMine(r)).length),
  };

  // ---------- helpers ----------
  let toastSeq = 0;
  /** The live extraction now on screen: a result for an older note, or a form cleared since, is dropped. */
  let extractSeq = 0;
  function toast(kind: Toast['kind'], text: string, ms = 4500) {
    const t = { id: ++toastSeq, kind, text };
    state.toasts.value = [...state.toasts.value, t].slice(-4);
    setTimeout(() => (state.toasts.value = state.toasts.value.filter((x) => x.id !== t.id)), ms);
  }

  function setBusy(id: string, on: boolean) {
    const next = new Set(state.busy.value);
    if (on) next.add(id);
    else next.delete(id);
    state.busy.value = next;
  }

  function ctx(photoConsent?: Consent): RouteContext {
    return {
      online: state.online.value,
      device: state.device.value,
      policy: state.policy.value.policy,
      photoConsent: photoConsent ?? state.sessionConsent.value,
      override: state.override.value,
      cloudCallsUsed: state.cloudCallsUsed.value,
      lang: uiLang.value,
    };
  }

  /**
   * Triage on this device's Gemini Nano and nowhere else: a fixed ONLY_ON_DEVICE plan with no
   * fallback, whatever the session's photo consent or route override says. Used for a teammate's
   * request and for Diagnostics' on-device check.
   */
  /** An on-device "trapped" is asked again on the device before it can rank a report Critical (trappedCheck.ts). */
  async function recheckTrapped(
    eng: InferenceEngine,
    res: RunResult<TriageRead>,
    input: { note: string; images: ImageInput[]; lang?: NoteLanguage; signal?: AbortSignal },
  ): Promise<RunResult<TriageRead>> {
    const v = res.value;
    if (res.source !== 'on_device' || !v?.needs.includes('trapped')) return res;
    const check = await checkTrapped(eng, {
      note: input.note,
      images: input.images,
      cloudModel: state.policy.value.policy.cloudModel,
      inputLanguage: input.lang ?? 'en',
      signal: input.signal,
    });
    const value = check.kept
      ? v
      : { ...v, needs: v.needs.filter((n) => n !== 'trapped'), ...(v.evidence ? { evidence: v.evidence.filter((e) => e.tag !== 'trapped') } : {}) };
    return { ...res, value, receipt: { ...res.receipt, totalMs: res.receipt.totalMs + check.ms, trappedCheck: check } };
  }

  async function triageOnDeviceOnly(
    eng: InferenceEngine,
    input: { note: string; area: string; lang: NoteLanguage; photos: { base64: string; hint?: string }[] },
    reason: string,
    extra: { signal?: AbortSignal; onRaw?: (raw: string) => void } = {},
  ) {
    const images = input.photos.map((p) => ({ mimeType: 'image/jpeg' as const, base64: p.base64, ...(p.hint ? { hint: p.hint } : {}) }));
    const plan: RoutePlan = { decision: 'run', mode: 'only_on_device', expected: 'on_device', reason, budget: { maxImages: DEVICE_MAX_IMAGES }, photosMayLeaveDevice: false };
    const onRaw = extra.onRaw;
    const res = await runTask(eng, {
      spec: onRaw
        ? {
            ...TRIAGE,
            parse: (text: string) => {
              onRaw(text);
              return TRIAGE.parse(text);
            },
          }
        : TRIAGE,
      meta: { kind: 'triage', photos: images.length },
      ctx: { ...ctx('denied'), device: 'available', override: 'auto' },
      plan,
      cloudModel: state.policy.value.policy.cloudModel,
      inputLanguage: input.lang,
      signal: extra.signal,
      build: (budget) => {
        const imgs = limitImages(images, budget);
        return { text: triageText(input.note, input.area, imgs.length), images: imgs };
      },
    });
    return recheckTrapped(eng, res, { note: input.note, images: limitImages(images, plan.budget), lang: input.lang, signal: extra.signal });
  }

  function record(receipt: Receipt) {
    const cloudAttempts = receipt.attempts.filter((a) => a.source === 'in_cloud' || (!a.ok && a.mode === 'only_in_cloud')).length;
    // Cloud status for Hybrid AI: the latest cloud failure, cleared by the next cloud success.
    const cloudFail = [...receipt.attempts].reverse().find((a) => !a.ok && !a.staged && a.cause?.startsWith('cloud_'));
    const cloudOk = receipt.attempts.some((a) => a.ok && a.source === 'in_cloud');
    batch(() => {
      if (cloudFail?.cause)
        state.cloudProblem.value = { cause: cloudFail.cause, text: cloudFail.error ?? '', fix: failureFix(cloudFail.cause, uiLang.value), detail: cloudFail.detail, at: now() };
      else if (cloudOk) state.cloudProblem.value = null;
      state.receipts.value = [receipt, ...state.receipts.value].slice(0, 100);
      state.ledger.value = applyReceipt(state.ledger.value, receipt);
      state.cloudCallsUsed.value += cloudAttempts;
    });
    saveLedger(deps.storage, state.ledger.value);
  }

  /** Ask the volunteer before photos may leave the device. Resolves to the effective consent. */
  async function resolveConsent(task: 'triage' | 'secondOpinion', photos: number, plan: RoutePlan, interactive: boolean, bytes?: number): Promise<Consent> {
    if (!interactive) return 'denied';
    let unwatch = () => {};
    const answer = await new Promise<ConsentAnswer | 'team'>((resolve) => {
      state.consentRequest.value = { task, photos, plan, ...(bytes !== undefined ? { bytes } : {}), resolve };
      // Remote Config updates live: once the team's policy answers (allow or never), the question is
      // gone, and the request takes the team's answer (the router's order: the team's word wins).
      unwatch = state.policy.subscribe((p) => {
        if (p.policy.cloudPhotoPolicy !== 'ask') resolve('team');
      });
    });
    unwatch();
    state.consentRequest.value = null;
    if (answer === 'team') {
      toast(
        'info',
        state.policy.value.policy.cloudPhotoPolicy === 'never'
          ? L(
              "Your team's policy changed while Lantern was asking: photos now stay on this device, so nothing was sent.",
              'La política de su equipo cambió mientras Lantern preguntaba: ahora las fotos se quedan en este dispositivo, así que no se envió nada.',
            )
          : L(
              "Your team's policy changed while Lantern was asking: photos now go to the cloud without asking.",
              'La política de su equipo cambió mientras Lantern preguntaba: ahora las fotos van a la nube sin preguntar.',
            ),
      );
      return state.sessionConsent.value;
    }
    if (answer === 'session' && state.sessionConsent.value !== 'granted') {
      state.sessionConsent.value = 'granted';
      rulesChanged();
    }
    return answer === 'deny' ? 'denied' : 'granted';
  }

  /** Run a photo task, handling the consent round-trip. */
  async function runPhotoTask(
    kind: 'triage' | 'secondOpinion',
    evidence: { photos: StoredPhoto[]; note: string; area: string; lang?: NoteLanguage },
    interactive: boolean,
  ): Promise<RunResult<TriageRead>> {
    const stop = interactive ? new AbortController() : undefined;
    const spec = kind === 'triage' ? TRIAGE : SECOND_OPINION;
    const images = toImageInputs(evidence.photos);
    const meta: TaskMeta = { kind, photos: images.length };
    const build = (budget: { maxImages?: number } | undefined, mode: string) => {
      const imgs = limitImages(images, budget);
      // On-device sees the raw note (it never leaves). Anything cloud-capable gets a redacted note:
      // regex rules plus any names the on-device model already found while the volunteer typed.
      const ex = state.extraction.value;
      const known = ex.status === 'done' ? ex.value.personalNames : [];
      const note = mode === 'only_on_device' ? evidence.note : redact(evidence.note, known).text;
      return { text: triageText(note, redactArea(evidence.area), imgs.length), images: imgs };
    };
    let consent = state.sessionConsent.value;
    let plan = planRoute(meta, ctx(consent));
    let answered = false;
    // Only a run the volunteer started can ask. A background retry that would need a yes (a
    // one-time yes was for one send) stops here and says so, rather than reading as a no.
    if (plan.decision === 'needs_consent' && interactive) {
      // What a yes would send, sized before it is given: the cloud's own input (the redacted note) with
      // the budget of the plan a yes makes.
      const sent = build(planRoute(meta, ctx('granted')).budget, 'only_in_cloud');
      const bytes = estimateCloudBytes({ system: spec.system, schema: spec.schema, cloud: evidence.lang === 'es' ? spec.cloudEs : undefined, text: sent.text, images: sent.images });
      consent = await resolveConsent(kind, images.length, plan, interactive, bytes);
      answered = true;
      plan = planRoute(meta, ctx(consent));
    }
    // Before a fallback sends the photos to the cloud: do the rules as they are now still let them go
    // (the team's policy, this run's own answer or else the session's choice, the route override)?
    // The network and the cloud budget are left as they were: the attempt itself meets those.
    const photosMayStillLeave = () =>
      planRoute(meta, { ...ctx(answered ? consent : state.sessionConsent.value), online: true, cloudCallsUsed: 0 }).photosMayLeaveDevice;
    // Run 112: the note's English is asked for, and kept, only on a send the volunteer said yes to: a photo, asked about first.
    const translateNote = images.length > 0 && state.policy.value.policy.cloudPhotoPolicy === 'ask' && consent === 'granted';
    const startedAt = now();
    try {
      const res = await runTask(deps.engine, {
        spec,
        meta,
        ctx: ctx(consent),
        plan,
        cloudModel: state.policy.value.policy.cloudModel,
        inputLanguage: evidence.lang ?? 'en',
        translateNote,
        build,
        signal: stop?.signal,
        photosMayStillLeave,
        // Background retries run quietly; only a run the volunteer started shows progress.
        onAttempt: stop
          ? ({ onDevice, index }) => (state.activeRun.value = { task: kind, onDevice, attempt: index, startedAt: index === 0 ? startedAt : now(), cancel: () => stop.abort() })
          : undefined,
      });
      const checked =
        kind === 'triage'
          ? await recheckTrapped(deps.engine, res, { note: evidence.note, images: build(res.plan.budget, 'only_on_device').images, lang: evidence.lang, signal: stop?.signal })
          : res;
      if (checked.receipt.attempts.length) record(checked.receipt);
      return translateNote || !checked.value ? checked : { ...checked, value: plain(checked.value) };
    } finally {
      if (stop) state.activeRun.value = null;
    }
  }

  let downloadInFlight = false;
  /** Chrome refused to let us follow a running download without a click (older builds): stop asking. */
  let followRefused = false;

  // Automatic retries after a temporary failure (cloud busy, server error, slow device): one timer
  // for all saved reports, with backoff. Reconnecting or the model becoming ready also retries.
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryStreak = 0;
  function scheduleRetry(serverHintMs?: number) {
    if (retryTimer) return;
    const wait = backoffMs(retryStreak, serverHintMs);
    retryStreak++;
    state.nextRetryAt.value = now() + wait;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      state.nextRetryAt.value = null;
      void actions.processDeferred();
    }, wait);
  }
  function retrySucceeded() {
    retryStreak = 0;
  }
  /**
   * Would the next background try of a report with these photos need a yes it can't ask for?
   * A one-time yes covers one send, so after a busy or stalled cloud the automatic retry would
   * send nothing: the card says so, and no countdown promises otherwise.
   */
  function retryNeedsYes(photos: number): boolean {
    return photos > 0 && planRoute({ kind: 'triage', photos }, ctx()).decision === 'needs_consent';
  }
  /** After a run: keep the retry loop going while temporary failures remain. */
  function afterRun(res: RunResult<unknown>, needsYes = false) {
    if (res.status === 'done') retrySucceeded();
    else if (res.transient && res.cause !== 'offline' && !needsYes) scheduleRetry(res.retryAfterMs);
  }
  /**
   * Will a saved report be assessed with no press: once online with the session's photo consent (the plan
   * the background pass makes), or once Gemini Nano, downloading here, is ready (the pass runs again then)?
   * Not after a one-time yes or a no (a photo then needs a yes), not while Gemini Nano waits for someone to
   * press Download, and not where the route sends it to the cloud only (a policy or the Cloud override).
   */
  function runsByItself(photos: number): boolean {
    if (reconnectPlan(photos) === 'run') return true;
    return state.device.value === 'downloading' && reconnectPlan(photos, { device: 'available' }) === 'run';
  }
  /** The plan the background pass will make for a report with these photos, with the session's consent: once online, unless `at` says otherwise. */
  function reconnectPlan(photos: number, at: Partial<RouteContext> = {}): RoutePlan['decision'] {
    return planRoute({ kind: 'triage', photos }, { ...ctx(), online: true, ...at }).decision;
  }
  /** Go offline's toast: what happens to a photo report saved now, from the same plans as its card and the save toast. */
  function offlineToast(): string {
    if (planRoute({ kind: 'triage', photos: 1 }, { ...ctx(), online: false }).decision === 'run')
      return L(
        'Offline (simulated). The AI keeps working on this device; reports wait here and sync when the signal is back.',
        'Sin conexión (simulado). La IA sigue funcionando en este dispositivo; los informes esperan aquí y se sincronizan al volver la señal.',
      );
    if (runsByItself(1))
      return L(
        'Offline (simulated). Reports are saved on this device and assessed and synced when the signal is back.',
        'Sin conexión (simulado). Los informes se guardan en este dispositivo y se evalúan y sincronizan al volver la señal.',
      );
    const saved = L('Offline (simulated). Reports are saved on this device and sync when the signal is back.', 'Sin conexión (simulado). Los informes se guardan en este dispositivo y se sincronizan al volver la señal.');
    if (reconnectPlan(1) === 'needs_consent') return `${saved} ${L('A photo still needs your yes before it goes to the cloud.', 'Una foto sigue necesitando su sí antes de ir a la nube.')}`;
    // Photos stay only where the consent or the route keeps them here; where only the session's cloud limit
    // holds them, a later session may send them, so say nothing about photos.
    const unlimited = reconnectPlan(1, { cloudCallsUsed: 0 });
    if (unlimited !== 'run' && unlimited !== 'needs_consent') return `${saved} ${L('Photos stay on this device.', 'Las fotos se quedan en este dispositivo.')}`;
    return saved;
  }
  /** "Or ... once Gemini Nano is ready", only where Gemini Nano can still get ready here. */
  function orOnDevice(): string {
    const d = state.device.value;
    return d === 'downloading' || d === 'downloadable' ? ` ${L('Or Lantern assesses it here once Gemini Nano is ready.', 'O Lantern lo evalúa aquí cuando Gemini Nano esté listo.')}` : '';
  }
  function needsYesText(photos: number): string {
    const what = photos === 1 ? L('the photo', 'la foto') : L('the photos', 'las fotos');
    return `${L(`Saved on this device. Sending ${what} to the cloud needs your yes: press Try now.`, `Guardado en este dispositivo. Enviar ${what} a la nube requiere su sí: pulse Intentar ahora.`)}${orOnDevice()}`;
  }
  /** Why a report could not be kept on this device (storage full, or storage refused), in plain words. */
  function saveFailedText(e: unknown): string {
    const name = (e as { name?: unknown } | null)?.name;
    const full = name === 'QuotaExceededError' || /quota|full disk|disk.*full/i.test(String((e as { message?: unknown } | null)?.message ?? ''));
    // SecurityError: this page may not store anything here, at all (Chromium throws it at once in
    // a sandboxed frame: "access to the Indexed Database API is denied in this context"). Pressing
    // again can't work, so the words don't say to.
    if (!full && name === 'SecurityError')
      return L(
        "This browser doesn't let this page save anything on this device, so the report wasn't saved and nothing was sent. Your photos and note are still in the form. Pressing again won't help here: open Lantern in its own browser tab, with site data allowed for it.",
        'Este navegador no deja que esta página guarde nada en este dispositivo, así que el informe no se guardó y no se envió nada. Sus fotos y la nota siguen en el formulario. Volver a pulsar no servirá aquí: abra Lantern en su propia pestaña del navegador, con los datos del sitio permitidos.',
      );
    return full
      ? L(
          "This device's storage is full, so the report wasn't saved and nothing was sent. Your photos and note are still in the form: free some space, then press Assess damage again.",
          'El almacenamiento de este dispositivo está lleno, así que el informe no se guardó y no se envió nada. Sus fotos y la nota siguen en el formulario: libere espacio y vuelva a pulsar Evaluar daños.',
        )
      : L(
          "This browser wouldn't let Lantern save the report on this device, so nothing was sent. Your photos and note are still in the form: press Assess damage again.",
          'Este navegador no dejó a Lantern guardar el informe en este dispositivo, así que no se envió nada. Sus fotos y la nota siguen en el formulario: vuelva a pulsar Evaluar daños.',
        );
  }
  /** What a saved report says while it waits. */
  function waitingReason(res: RunResult<unknown>, photos: number, needsYes = false): string {
    if (res.status === 'needs_consent') return needsYesText(photos);
    if (res.failure === 'abort')
      return needsYes
        ? `${L('Stopped by you.', 'Detenido por usted.')} ${needsYesText(photos)}`
        : L('Stopped by you. Saved on this device; press Try now, or Lantern tries again when the model is ready or you reconnect.', 'Detenido por usted. Guardado en este dispositivo; pulse Intentar ahora, o Lantern lo intentará al estar listo el modelo o al reconectar.');
    if (!res.error) return res.plan.reason;
    if (needsYes) return `${res.error} ${needsYesText(photos)}`;
    if (res.transient && res.cause !== 'offline') return `${res.error} ${L('Saved; Lantern retries by itself.', 'Guardado; Lantern reintenta solo.')}`;
    if (res.cause === 'offline') return `${res.error} ${L('Saved; Lantern retries when you reconnect.', 'Guardado; Lantern reintenta al reconectar.')}`;
    return `${res.error} ${L('Saved; Lantern retries when Gemini Nano is ready or the cloud is fixed.', 'Guardado; Lantern reintenta cuando Gemini Nano esté listo o la nube se arregle.')}`;
  }

  // ---------- write-ahead journal (assessments cut off by a closed or crashed tab) ----------
  /** Saved to the repo, but its journal entry stays until the repo's own listener shows it. */
  const awaitingDurable = new Set<string>();
  async function journalPut(e: Omit<InflightEntry, 'tab'>) {
    if (!deps.journal) return;
    try {
      await deps.journal.put({ ...e, tab: deps.journal.tab });
    } catch {
      /* no journal: the assessment still runs */
    }
  }
  function journalRemove(id: string) {
    awaitingDurable.delete(id);
    if (deps.journal) void deps.journal.remove(id).catch(() => {});
  }
  /**
   * After persist(): the outbox write is durable once it resolves; a Firestore write is only queued
   * (saveReport doesn't wait for it), so the entry stays until the listener delivers the report.
   */
  function journalSettled(report: Report) {
    if (!deps.journal) return;
    if (localReports.value.some((r) => r.id === report.id && r.sync === 'local') || repoReports.value.some((r) => r.id === report.id)) journalRemove(report.id);
    else awaitingDurable.add(report.id);
  }
  let recovery: Promise<number> | null = null;
  /** Run `then` once every id is in the views' report list (gives up after 30 s). */
  function whenShown(ids: string[], then: () => void) {
    let done = false;
    let stop: (() => void) | undefined;
    const check = (list: ReportView[]) => {
      if (done || !ids.every((id) => list.some((r) => r.id === id))) return;
      done = true;
      stop?.();
      then();
    };
    stop = state.reports.subscribe(check);
    if (done) stop();
    else setTimeout(() => ((done = true), stop?.()), 30_000);
  }

  function linkReceipt(reportId: string, receipt: Receipt, task: 'triage' | 'secondOpinion' = 'triage') {
    if (!receipt.attempts.length) return;
    const store = task === 'triage' ? state.reportReceipts : state.secondOpinionReceipts;
    store.value = { ...store.value, [reportId]: receipt };
  }

  /** Mine: written by this user, or still in this device's outbox (not signed in yet). */
  function isMine(r: ReportView) {
    return !r.handoff && !r.sample && (r.sync === 'local' || r.authorUid === state.uid.value);
  }
  const isWaiting = (r: ReportView) => r.ai.status === 'awaiting' || r.ai.status === 'failed';

  // Reports assessed here whose update hasn't come back from the repo yet (Firestore's snapshot lands
  // a moment after the write, so the list can still say "waiting"): a background pass skips them.
  const assessedHere = new Set<string>();
  // One background pass over the saved reports at a time. A trigger during a pass (reconnecting, the
  // model ready, the retry timer) sends it round again instead of starting a second pass beside it,
  // which would assess again a report the first pass reaches after the second has finished it.
  // (A flag, not the pass's promise: a pass with nothing to do ends before its promise is stored.)
  let passRunning = false;
  let deferredAgain = false;
  let deferredPass: Promise<number> = Promise.resolve(0);
  // A report saved on an earlier visit and still waiting is tried once when it first shows, after
  // the first check of this device's model, as its card promises: reopening online (or with Gemini
  // Nano ready) is no reconnect, so nothing else would try it. Same route a reconnect would take.
  const triedThisVisit = new Set<string>();
  let deviceChecked = false;
  /** The policy keys a saved report's route depends on. */
  const ROUTE_KEYS = ['triageMode', 'cloudPhotoPolicy', 'runtimeFallback', 'cloudCallsPerSession'] as const;
  /**
   * A rule a saved report's route depends on changed (the team's policy, which Remote Config updates
   * live, the session's photo choice, the route override): the waiting reports go round again, so
   * each takes the route it has now (a yes the team or the volunteer just gave sends it) and its card
   * says why it still waits. Not before this device's model is checked: Remote Config answers twice
   * at startup, and a pass then could send to the cloud what Gemini Nano, a moment later, would keep.
   */
  function rulesChanged() {
    if (deviceChecked) void actions.processDeferred();
  }
  function tryUntriedOnce() {
    if (!deviceChecked) return;
    if (state.reports.value.some((r) => isWaiting(r) && isMine(r) && !triedThisVisit.has(r.id) && !state.busy.value.has(r.id))) void actions.processDeferred();
  }

  function setLocal(report: Report) {
    const view: ReportView = { ...report, sync: 'local' };
    localReports.value = [view, ...localReports.value.filter((x) => x.id !== report.id)];
  }

  function persist(report: Report): Promise<void> {
    if (!state.uid.value && deps.outbox) {
      setLocal(report);
      return deps.outbox.put(report);
    }
    return deps.repo.saveReport(report);
  }

  /** Update a report wherever it lives: the outbox if it hasn't reached the repo yet, else the repo. */
  function patchReport(r: ReportView, patch: Partial<Report>): Promise<void> {
    if (r.sample || r.handoff) return Promise.resolve(); // practice and handed-off reports are read-only, never uploaded
    // The AI's answer landing on a report its volunteer called at the door (run 39): their level stands,
    // as a verification. Read the report as it is now, not as the run found it, so a call made while the
    // model ran is kept.
    const cur = state.reports.value.find((x) => x.id === r.id) ?? r;
    if (patch.triage && patch.ai?.status === 'done' && cur.call && !cur.triage) patch = { ...patch, ...foldCall(cur.call, patch.triage) };
    const local = localReports.value.find((x) => x.id === r.id);
    if (local && deps.outbox && !repoReports.value.some((x) => x.id === r.id)) {
      const { sync: _sync, ...base } = local;
      void _sync;
      const next: Report = { ...base, ...patch, updatedAt: now() };
      setLocal(next);
      return deps.outbox.put(next);
    }
    return deps.repo.updateReport(r.incidentId, r.id, patch);
  }

  // ---------- actions ----------
  /** My reports in the open incident with no assessment yet, oldest first: what a team laptop can take. */
  function teamWaiting(): ReportView[] {
    const inc = state.incident.value;
    return state.reports.value
      .filter((r) => inc && r.incidentId === inc.id && isMine(r) && !r.handoff && !r.sample && (r.ai.status === 'awaiting' || r.ai.status === 'failed'))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /**
   * A team laptop's result for one of my reports in the open incident that is still waiting: its note is
   * redacted here with the names the laptop found, then it syncs as usual.
   */
  async function applyTeamResult(res: TeamResult): Promise<'applied' | 'already' | 'no_report' | 'not_waiting'> {
    const { teamNote } = await teamAssessChunk.load();
    const r = state.reports.value.find((x) => x.id === res.reportId);
    if (!r || !isMine(r)) return 'no_report';
    if (r.ai.status === 'done' && r.ai.via === 'team_laptop' && r.triage?.damageLevel === res.triage.damageLevel) return 'already';
    if (r.ai.status !== 'awaiting' && r.ai.status !== 'failed') return 'not_waiting';
    const ev = await deps.evidence.load(r.id);
    assessedHere.add(r.id);
    await patchReport(r, {
      triage: redactedWith({ ...res.triage, personalNames: res.names }).triage,
      // Held back until names could be found on a device; without the note here, nothing is shared.
      // Only the part the laptop read (teamNote) is redacted and shared.
      noteRedacted: ev ? redact(teamNote(ev.note), res.names).text : '',
      ai: {
        status: 'done',
        source: 'on_device',
        ms: res.ms,
        // Run 91: the demo's laptop runs scripted AI, and its Why line says so.
        reason:
          import.meta.env.VITE_DEMO === 'true'
            ? L(
                'Scripted AI on a team laptop, in place of Gemini Nano. The photos went there by file, never to the cloud.',
                'IA guionizada en una laptop del equipo, en lugar de Gemini Nano. Las fotos llegaron por archivo, nunca a la nube.',
              )
            : L(
                'Gemini Nano on a team laptop. The photos went there by file, never to the cloud.',
                'Gemini Nano en una laptop del equipo. Las fotos llegaron por archivo, nunca a la nube.',
              ),
        via: 'team_laptop',
      },
    });
    return 'applied';
  }

  const actions = {
    toast,

    setOnline(online: boolean) {
      state.realOnline.value = online;
      const effective = online && !state.simulatedOffline.value;
      const cameBack = effective && !state.online.value;
      state.online.value = effective;
      if (cameBack) void actions.processDeferred();
    },

    /** Demo/testing switch: behave as if offline (router + Firestore), without airplane mode. */
    async setSimulatedOffline(on: boolean) {
      state.simulatedOffline.value = on;
      try {
        if (on) await deps.network?.disable();
        else await deps.network?.enable();
      } catch {
        /* ignore */
      }
      actions.setOnline(state.realOnline.value);
      toast(
        'info',
        on
          ? offlineToast()
          : L('Back online: queued reports are syncing.', 'De nuevo en línea: los informes en espera se están sincronizando.'),
      );
    },

    /** Switch the note language; on-device availability is re-checked for it. */
    async setNoteLanguage(lang: NoteLanguage) {
      if (lang === state.noteLanguage.value) return;
      state.noteLanguage.value = lang;
      actions.clearExtraction();
      try {
        deps.storage?.setItem(LANG_KEY, lang);
      } catch {
        /* storage blocked: the setting lasts for this visit */
      }
      await actions.refreshDevice();
    },

    async refreshDevice() {
      const before = state.device.value;
      state.device.value = await deps.engine.deviceAvailability(state.noteLanguage.value);
      if (before !== 'available' && state.device.value === 'available') void actions.processDeferred();
      // A refused download that Chrome finished anyway (its own download, or another tab's): the
      // refusal is no longer true.
      if (state.device.value === 'available' && !downloadInFlight) {
        state.downloadError.value = null;
        state.downloadErrorDetail.value = null;
      }
      if (!deviceChecked) {
        deviceChecked = true;
        tryUntriedOnce();
      }
      // Chrome is already downloading (started in another tab, or before a reload): follow it.
      // Chrome only asks for a click while the model is "downloadable", so this needs none.
      if (state.device.value !== 'downloading') followRefused = false;
      else if (!downloadInFlight && !followRefused) void actions.enableOnDevice({ quiet: true });
      return state.device.value;
    },

    /**
     * Download (or follow the download of) Gemini Nano through the SDK, with progress.
     * Starting a download must come from a click: Chrome requires user activation while the model
     * is "downloadable" (Chromium: RequiresUserActivation). `quiet` follows a download that is
     * already running and stays silent if Chrome refuses.
     */
    async enableOnDevice(opts: { quiet?: boolean } = {}) {
      if (downloadInFlight) return;
      downloadInFlight = true;
      state.downloadError.value = null;
      state.downloadErrorDetail.value = null;
      state.downloadStalled.value = false;
      state.downloadProgress.value = 0;
      state.device.value = state.device.value === 'downloadable' ? 'downloading' : state.device.value;
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      // No progress for a while: Chrome may be waiting for disk space or the network.
      const armStall = () => {
        clearTimeout(stallTimer);
        state.downloadStalled.value = false;
        stallTimer = setTimeout(() => {
          if ((state.downloadProgress.value ?? 0) < 1) state.downloadStalled.value = true;
        }, DOWNLOAD_STALL_MS);
      };
      armStall();
      let ok = false;
      try {
        await deps.engine.initializeDevice((p) => {
          state.downloadProgress.value = Math.max(0, Math.min(1, p));
          armStall();
        });
        ok = true;
      } catch (e) {
        // A quiet follow that failed isn't tried again until the state changes (refreshDevice). A
        // press Chrome refused at once isn't followed either: the follow would be refused too, and
        // would wipe the words the press just showed. A press that failed later (a network drop at
        // 30 %) while Chrome goes on downloading is followed again, once, with its progress.
        const d = diagnose(e, 'only_on_device');
        if (opts.quiet || d.cause === 'device_not_started' || d.cause === 'device_not_followed' || d.cause === 'device_gesture') followRefused = true;
        if (!opts.quiet) {
          const fix = failureFix(d.cause, uiLang.value);
          state.downloadError.value = `${failureText(d.cause, uiLang.value)}${d.cause === 'device_gesture' ? ` ${L('Try again.', 'Inténtelo de nuevo.')}` : fix ? ` ${fix}` : ''}`;
          state.downloadErrorDetail.value = d.detail;
        }
      } finally {
        clearTimeout(stallTimer);
        downloadInFlight = false;
        state.downloadStalled.value = false;
      }
      // The progress stays until the device state is fresh: cleared first, the state still said
      // "downloading" with no progress for a moment, and the tour flashed Keep going and Show
      // progress at the end of every download. A follow refreshDevice starts keeps its own.
      try {
        await actions.refreshDevice();
      } finally {
        if (!downloadInFlight) state.downloadProgress.value = null;
      }
      if (ok && state.device.value === 'available') toast('success', L('On-device AI is ready. Lantern now works offline.', 'La IA del dispositivo está lista. Lantern ya funciona sin conexión.'));
    },

    setPolicy(p: ParsedPolicy) {
      const before = state.policy.value.policy;
      state.policy.value = p;
      if (ROUTE_KEYS.some((k) => before[k] !== p.policy[k])) rulesChanged();
    },
    setOverride(o: RouteOverride) {
      if (o === state.override.value) return;
      state.override.value = o;
      rulesChanged();
    },
    setSessionConsent(c: Consent) {
      if (c === state.sessionConsent.value) return;
      state.sessionConsent.value = c;
      rulesChanged();
    },
    answerConsent(a: ConsentAnswer) {
      state.consentRequest.value?.resolve(a);
    },
    resetLedger() {
      state.ledger.value = EMPTY_LEDGER;
      state.receipts.value = [];
      saveLedger(deps.storage, EMPTY_LEDGER);
    },

    setUser(uid: string | null) {
      state.uid.value = uid;
      if (uid) void actions.flushOutbox();
    },

    async flushOutbox() {
      if (!deps.outbox || !state.uid.value) return;
      const uid = state.uid.value;
      const pending = await deps.outbox.all();
      // A call or check made before sign-in was this device's volunteer's: name them now (run 39).
      const named = <T extends { by: string }>(x: T): T => (x.by === 'unknown' ? { ...x, by: uid } : x);
      for (const r of pending) {
        await deps.repo.saveReport({ ...r, authorUid: uid, ...(r.call ? { call: named(r.call) } : {}), ...(r.verified ? { verified: named(r.verified) } : {}) });
        await deps.outbox.remove(r.id);
        // Keep showing it (now as pending sync) until the repo's listener delivers it.
        localReports.value = localReports.value.map((x) => (x.id === r.id ? { ...x, authorUid: uid, sync: 'pending' } : x));
      }
    },

    /** On start: show reports still waiting in the outbox from an earlier visit. */
    async restoreOutbox() {
      if (!deps.outbox) return;
      const saved = await deps.outbox.all();
      const known = new Set(localReports.value.map((r) => r.id));
      const add = saved.filter((r) => !known.has(r.id)).map((r): ReportView => ({ ...r, sync: 'local' }));
      if (add.length) localReports.value = [...localReports.value, ...add];
      tryUntriedOnce();
    },

    /**
     * On start, once the repo has shown what it holds: assessments that a closed or crashed tab
     * never finished become saved reports that wait for the AI (photos and note are on this device).
     * Runs once; later calls return the first run's count.
     */
    recoverInterrupted(): Promise<number> {
      return (recovery ??= (async () => {
        const j = deps.journal;
        if (!j) return 0;
        let list: InflightEntry[];
        try {
          list = await j.all();
        } catch {
          return 0;
        }
        const recovered: string[] = [];
        for (const e of list) {
          if (state.busy.value.has(e.id) || (await j.isLive(e.tab))) continue;
          // Saved after all (the tab closed just after saving): only the entry was left behind.
          if (state.reports.value.some((r) => r.id === e.id)) {
            journalRemove(e.id);
            continue;
          }
          const t = now();
          const report: Report = {
            id: e.id,
            incidentId: e.incidentId,
            authorUid: state.uid.value ?? 'pending',
            createdAt: e.createdAt,
            updatedAt: t,
            area: e.area,
            ...(e.location ? { location: e.location } : {}),
            noteRedacted: '',
            photoCount: e.photoCount,
            ai: {
              status: 'awaiting',
              reason: L(
                'Lantern closed before this assessment finished (phones close background tabs to free memory). The photos and note were kept on this device, and Lantern assesses it again automatically.',
                'Lantern se cerró antes de terminar esta evaluación (los teléfonos cierran pestañas en segundo plano para liberar memoria). Las fotos y la nota se guardaron en este dispositivo, y Lantern la evalúa de nuevo automáticamente.',
              ),
            },
          };
          try {
            await persist(report);
            journalSettled(report);
            recovered.push(report.id);
          } catch {
            /* keep the entry for the next start */
          }
        }
        const n = recovered.length;
        if (n) {
          toast(
            'info',
            count(
              n,
              ['report recovered: Lantern closed while it was being assessed. It will be assessed again automatically.', 'reports recovered: Lantern closed while they were being assessed. They will be assessed again automatically.'],
              ['informe recuperado: Lantern se cerró mientras se evaluaba. Se evaluará de nuevo automáticamente.', 'informes recuperados: Lantern se cerró mientras se evaluaban. Se evaluarán de nuevo automáticamente.'],
            ),
            8000,
          );
          // Assess them as soon as the views have them (a Firestore write shows up a moment later).
          whenShown(recovered, () => void actions.processDeferred());
        }
        return n;
      })());
    },

    setIncident(incident: Incident | null) {
      state.incident.value = incident;
      state.sitrep.value = null;
      // Practice reports belong to the incident they were added to (and survive a reload).
      const mark = loadPractice(deps.storage);
      practiceMark = incident && mark?.incidentId === incident.id ? mark : null;
      sampleReports.value = practiceMark ? practiceReports(practiceMark.incidentId, practiceMark.at, practiceMark.center) : [];
      handedOff.value = [];
      if (incident && deps.handoff)
        void deps.handoff
          .load(incident.id)
          .then((list) => {
            if (state.incident.value?.id === incident.id) handedOff.value = list.map(handoffView);
          })
          .catch(() => {});
    },

    /** A hand-off file of everything this device holds for the open incident (practice reports left out). */
    handoffFile(): HandoffFile | null {
      const inc = state.incident.value;
      if (!inc) return null;
      return buildHandoff(inc, state.reports.value.filter((r) => !r.sample), new Date(now()));
    },

    /**
     * Import a hand-off file (its text). Reports for the open incident appear at once; a file from
     * another incident is kept for that incident (the caller offers to switch). Never uploaded.
     */
    async importHandoff(text: string): Promise<HandoffImport> {
      const parsed = parseHandoff(text);
      if (!parsed.ok) return parsed;
      const inc = state.incident.value;
      const file = parsed.file;
      // A sample file is practice: it joins whatever incident is open.
      const sample = !!file.sample;
      if (sample && !inc) return { ok: false, error: 'no_incident' };
      const target = sample ? { id: inc!.id, name: inc!.name } : file.incident;
      const incoming = file.reports.map((r) => ({ ...r, incidentId: target.id }));
      const here = target.id === inc?.id;
      // This device's own copy wins: those are counted, not stored.
      const own = here ? new Set([...repoReports.value, ...localReports.value].map((r) => r.id)) : new Set<string>();
      const fresh = incoming.filter((r) => !own.has(r.id));
      const held = here ? handedOff.value.map(stripView) : ((await deps.handoff?.load(target.id).catch(() => [])) ?? []);
      const merged = mergeHandoff(held, fresh.map((r) => (sample ? { ...r, sample: true } : r)));
      try {
        await deps.handoff?.save(target.id, merged.reports);
      } catch {
        /* kept for this visit only */
      }
      if (here) {
        handedOff.value = merged.reports.map(handoffView);
        state.sitrep.value = null;
      }
      return {
        ok: true,
        incident: target,
        otherIncident: !here,
        sample,
        added: merged.added,
        updated: merged.updated,
        unchanged: merged.unchanged + (incoming.length - fresh.length),
        skipped: parsed.skipped,
      };
    },

    /** A sample hand-off file from a fictional team cut off on the north side (practice). */
    sampleHandoffText(): string | null {
      const inc = state.incident.value;
      if (!inc) return null;
      const center = state.reports.value.find((r) => isMine(r) && r.location)?.location;
      const from = { id: 'north-team-sample', name: 'North side (sample team)' };
      const file = buildHandoff(from, sampleHandoffReports(from.id, now(), center ? { lat: center.lat, lng: center.lng } : undefined), new Date(now()));
      return JSON.stringify({ ...file, sample: true });
    },

    /** Forget the reports imported for the open incident (practice ones too). */
    async removeHandoffs() {
      const inc = state.incident.value;
      if (!inc) return;
      handedOff.value = [];
      state.sitrep.value = null;
      await deps.handoff?.save(inc.id, []).catch(() => {});
    },

    /**
     * Add the sample teams' reports to this incident as practice (hosted app): one person can then
     * try the coordinator's view and a situation report. Only in this browser; never uploaded.
     */
    addPracticeReports() {
      const inc = state.incident.value;
      if (!inc) return;
      // Around this volunteer's own last GPS fix, if any, so the relative map keeps its scale.
      const center = state.reports.value.find((r) => isMine(r) && r.location)?.location;
      const mark: PracticeMark = { incidentId: inc.id, at: now(), ...(center ? { center: { lat: center.lat, lng: center.lng } } : {}) };
      practiceMark = mark;
      sampleReports.value = practiceReports(inc.id, mark.at, mark.center);
      state.sitrep.value = null;
      try {
        deps.storage?.setItem(PRACTICE_KEY, JSON.stringify(mark));
      } catch {
        /* storage blocked: they last for this visit */
      }
      toast(
        'info',
        L(
          `Added ${PRACTICE_COUNT} practice reports from two fictional teams. They stay in this browser.`,
          `Se agregaron ${PRACTICE_COUNT} informes de práctica de dos equipos ficticios. Se quedan en este navegador.`,
        ),
      );
    },
    removePracticeReports() {
      practiceMark = null;
      sampleReports.value = [];
      state.sitrep.value = null;
      try {
        deps.storage?.removeItem(PRACTICE_KEY);
      } catch {
        /* nothing to forget */
      }
    },
    setReports(reports: ReportView[], full = false) {
      remoteReports.value = reports;
      windowFull.value = full;
      arrived(reports);
    },
    /** This user's own reports from `watchOwnReports` (older than the window too). */
    setOwnReports(reports: ReportView[]) {
      ownReports.value = reports;
      arrived(reports);
    },
    setSitreps(s: Sitrep[]) {
      state.sitreps.value = s;
    },

    /** Live, on-device-only extraction of needs/hazards/people as the volunteer types. */
    async extract(note: string) {
      const seq = ++extractSeq;
      if (note.trim().length < 12) {
        state.extraction.value = { status: 'idle' };
        return;
      }
      const meta: TaskMeta = { kind: 'extract', photos: 0 };
      const plan = planRoute(meta, ctx());
      if (plan.decision !== 'run') {
        state.extraction.value = { status: 'unavailable', reason: plan.reason };
        return;
      }
      state.extraction.value = { status: 'running' };
      const res = await runTask(deps.engine, {
        spec: EXTRACT,
        meta,
        ctx: ctx(),
        plan,
        cloudModel: state.policy.value.policy.cloudModel,
        inputLanguage: state.noteLanguage.value,
        build: () => ({ text: note, images: [] }),
      });
      if (res.receipt.attempts.length) record(res.receipt);
      // It ran (the ledger counts it), but the note it read is gone: typed over, or saved and cleared by
      // Assess. Showing it would put an empty form's chips back, and pull them away again on the next read.
      if (seq !== extractSeq) return;
      state.extraction.value =
        res.status === 'done' && res.value
          ? { status: 'done', value: res.value, ms: res.receipt.totalMs, source: res.source! }
          : { status: 'unavailable', reason: res.error ?? 'Extraction failed' };
    },

    /** Clear the live chips (the form was saved, or the note's language changed); a read still running is dropped. */
    clearExtraction() {
      extractSeq++;
      state.extraction.value = { status: 'idle' };
    },

    /** Create a report: photos + note -> structured, redacted assessment, routed by policy. */
    async assess(draft: AssessDraft): Promise<string | null> {
      const incident = state.incident.value;
      if (!incident) return null;
      // Names the live extraction found while the volunteer typed: as Assess is pressed, and again when
      // the result lands (one still running at the press may finish meanwhile; a language switch clears it).
      const typedNames = () => {
        const ex = state.extraction.value;
        return ex.status === 'done' ? ex.value.personalNames : [];
      };
      const namesAtPress = typedNames();
      centerPractice(incident.id, draft.location);
      const id = newId();
      const onlineAtStart = state.online.value;
      setBusy(id, true);
      triedThisVisit.add(id);
      try {
        const lang = state.noteLanguage.value;
        try {
          await deps.evidence.save(id, { photos: draft.photos, note: draft.note, area: draft.area, ...(lang !== 'en' ? { lang } : {}) });
        } catch (e) {
          // The form keeps the draft when this throws; say so in the volunteer's words, not the browser's.
          throw new Error(saveFailedText(e));
        }
        // Before the AI runs: if the tab dies from here on, the next start saves this report.
        await journalPut({ id, incidentId: incident.id, createdAt: now(), area: redactArea(draft.area), location: draft.location, photoCount: draft.photos.length });
        let res: RunResult<TriageRead>;
        try {
          res = await runPhotoTask('triage', { photos: draft.photos, note: draft.note, area: draft.area, lang }, true);
        } catch (e) {
          // Unexpected: the form keeps the draft for another try, so nothing is left behind here.
          journalRemove(id);
          await deps.evidence.remove(id).catch(() => {});
          throw e;
        }
        linkReceipt(id, res.receipt);
        // Only a failed or stopped send can promise a retry; a no (Keep on device) has its own words.
        const needsYes = (!!res.error || res.failure === 'abort') && retryNeedsYes(draft.photos.length);
        const t = now();
        const base: Report = {
          id,
          incidentId: incident.id,
          authorUid: state.uid.value ?? 'pending',
          createdAt: t,
          updatedAt: t,
          area: redactArea(draft.area),
          location: draft.location,
          noteRedacted: '',
          photoCount: draft.photos.length,
          ai: { status: 'running' },
          // Run 54: the team's queue says it was made with no signal (the press, as `assessments` records it).
          ...(onlineAtStart ? {} : { madeOffline: true }),
          ...(lang === 'es' ? { noteLang: 'es' as const } : {}),
        };
        let report: Report;
        if (res.status === 'done' && res.value) {
          const { triage, names } = redactedWith(plain(res.value), [...namesAtPress, ...typedNames()]);
          const noteRedacted = redact(draft.note, names).text;
          report = {
            ...base,
            // Run 87: the model's quotes stay only where they are in this note word for word.
            triage: keepQuotes(triage, noteRedacted),
            noteRedacted,
            ...englishOf(res, lang, names),
            ai: { status: 'done', source: res.source!, ms: res.receipt.totalMs, reason: res.receipt.attempts.at(-1)?.reason ?? res.plan.reason },
          };
        } else if (res.status === 'defer' || res.status === 'needs_consent' || res.failure === 'abort') {
          // The note is held on this device until on-device redaction can find names.
          report = { ...base, ai: { status: 'awaiting', reason: waitingReason(res, draft.photos.length, needsYes) } };
        } else {
          report = { ...base, ai: { status: 'failed', error: res.error ?? res.plan.reason } };
        }
        await persist(report);
        journalSettled(report);
        afterRun(res, needsYes);
        batch(() => {
          state.lastAssessedId.value = id;
          state.assessments.value = [...state.assessments.value, { id, online: onlineAtStart }];
        });
        // Run 97: no toast that only points at the card, which the form brings into view.
        const said =
          report.ai.status === 'awaiting' &&
          (needsYes
            ? `${res.failure === 'abort' ? L('Stopped by you.', 'Detenido por usted.') : (res.error ?? '')} ${L('Saved on this device; Try now on the report sends it.', 'Guardado en este dispositivo; Intentar ahora en el informe lo envía.')}`.trim()
            : res.error && res.failure !== 'abort'
              ? `${res.error} ${L('Saved; it will be assessed automatically.', 'Guardado; se evaluará automáticamente.')}`
              : runsByItself(draft.photos.length) && L('Saved. AI assessment will run automatically when possible.', 'Guardado. La evaluación con IA se hará sola en cuanto sea posible.'));
        if (said) toast('info', said);
        if (report.ai.status === 'failed') toast('warn', `${res.error ?? ''} ${L('Saved; you can retry from the report.', 'Guardado; puede reintentarlo desde el informe.')}`.trim());
        return id;
      } finally {
        setBusy(id, false);
      }
    },

    /**
     * Re-run triage for my reports that are waiting (offline, no model, or no consent earlier).
     * A call during a pass joins it: the pass goes round once more, taking the reports still waiting
     * (one that failed offline a moment ago too, since nothing else would try it again).
     */
    processDeferred(interactive = false): Promise<number> {
      if (passRunning) {
        deferredAgain = true;
        return deferredPass;
      }
      passRunning = true;
      deferredPass = (async () => {
        let done = 0;
        try {
          do {
            deferredAgain = false;
            const mine = state.reports.value.filter((r) => isWaiting(r) && isMine(r) && !state.busy.value.has(r.id) && !assessedHere.has(r.id));
            // Taken up now: their own updates during this pass don't send it round again (only a
            // trigger does), so a report that fails here keeps the wait its failure asked for.
            for (const r of mine) triedThisVisit.add(r.id);
            for (const r of mine) {
              if (await actions.retry(r.id, interactive)) done++;
            }
          } while (deferredAgain);
        } finally {
          passRunning = false; // in the same step as the last check of deferredAgain: no trigger is lost
        }
        if (done) toast('success', count(done, ['saved report assessed.', 'saved reports assessed.'], ['informe guardado evaluado.', 'informes guardados evaluados.']));
        return done;
      })();
      return deferredPass;
    },

    async retry(reportId: string, interactive = true): Promise<boolean> {
      const r = state.reports.value.find((x) => x.id === reportId);
      // A team laptop's result is never run again here: its photos stay out of this device's runs.
      const fromTeam = (x: ReportView | undefined) => x?.ai.status === 'done' && x.ai.via === 'team_laptop';
      if (!r || fromTeam(r) || state.busy.value.has(reportId)) return false;
      // Assessed already (by another run, or its update is still on the way back): never again.
      if (!isWaiting(r) || (assessedHere.has(reportId) && !interactive)) return false;
      // Busy before the first await, so a caller in the meantime leaves this report alone.
      setBusy(reportId, true);
      triedThisVisit.add(reportId);
      try {
        const ev = await deps.evidence.load(reportId);
        if (!ev) {
          if (interactive) toast('warn', L('Photos for this report are on another device.', 'Las fotos de este informe están en otro dispositivo.'));
          return false;
        }
        const res = await runPhotoTask('triage', ev, interactive);
        const needsYes = (!!res.error || res.failure === 'abort') && retryNeedsYes(ev.photos.length);
        // A team laptop's result may have landed while this ran: it stays.
        if (fromTeam(state.reports.value.find((x) => x.id === reportId))) {
          afterRun(res, needsYes);
          return false;
        }
        linkReceipt(reportId, res.receipt);
        if (res.status === 'done' && res.value) {
          assessedHere.add(reportId);
          const noteRedacted = redact(ev.note, res.value.personalNames).text;
          await patchReport(r, {
            triage: keepQuotes(plain(res.value), noteRedacted),
            noteRedacted,
            ...englishOf(res, ev.lang, res.value.personalNames),
            ai: { status: 'done', source: res.source!, ms: res.receipt.totalMs, reason: res.receipt.attempts.at(-1)?.reason ?? res.plan.reason },
          });
          afterRun(res);
          return true;
        }
        afterRun(res, needsYes);
        // Keep the card honest about why it is still waiting: after an error, a stop or a needed yes,
        // and after a plan that waits (a report saved offline is no longer offline once this runs).
        if (res.error || res.failure === 'abort' || res.status === 'needs_consent' || res.status === 'defer') {
          const next: Report['ai'] =
            res.status === 'failed' && res.failure !== 'abort' ? { status: 'failed', error: res.error ?? '' } : { status: 'awaiting', reason: waitingReason(res, ev.photos.length, needsYes) };
          if (JSON.stringify(next) !== JSON.stringify(r.ai)) await patchReport(r, { ai: next });
        }
        if (interactive && res.status !== 'done') toast('info', res.error ?? res.plan.reason);
        return false;
      } finally {
        setBusy(reportId, false);
      }
    },

    /** Independent cloud assessment of the same photos (consent-gated). */
    async secondOpinion(reportId: string) {
      const r = state.reports.value.find((x) => x.id === reportId);
      if (!r?.triage || state.busy.value.has(reportId)) return;
      // Busy before the first await, so a second press in the meantime asks once, not twice.
      setBusy(reportId, true);
      try {
        const ev = await deps.evidence.load(reportId);
        if (!ev) {
          toast('warn', L('Photos for this report are on another device.', 'Las fotos de este informe están en otro dispositivo.'));
          return;
        }
        const res = await runPhotoTask('secondOpinion', ev, true);
        linkReceipt(reportId, res.receipt, 'secondOpinion');
        if (res.status === 'done' && res.value) {
          const agrees = res.value.damageLevel === r.triage.damageLevel;
          // Run 112: a note read on the device gets its English here, from the cloud read the volunteer said yes to,
          // redacted also with the words the stored note left out (the first read's names, kept on no device).
          const english = r.noteEnglish || !r.noteRedacted ? {} : englishOf(res, ev.lang, [...res.value.personalNames, ...leftOut(ev.note, r.noteRedacted)]);
          await patchReport(r, { secondOpinion: { triage: withoutQuotes(plain(res.value)), ms: res.receipt.totalMs, agrees }, ...english });
          toast(
            agrees ? 'success' : 'warn',
            agrees
              ? L('Cloud second opinion agrees.', 'La segunda opinión en la nube coincide.')
              : L(`Cloud second opinion: ${label(res.value.damageLevel)}. Please verify on site.`, `Segunda opinión en la nube: ${label(res.value.damageLevel)}. Verifíquelo en el lugar.`),
          );
        } else {
          toast('info', res.error ?? res.plan.reason);
        }
      } finally {
        setBusy(reportId, false);
      }
    },

    /**
     * Assess on a team laptop, phone side: the file for one of my saved reports that has no assessment
     * yet. It holds the photos and the note as typed, so the UI makes it only after a person's yes and
     * never for an agent (data-agent-confirm). Null if this device no longer has the photos.
     */
    async teamRequestFile(reportId: string): Promise<{ text: string; name: string } | null> {
      const r = state.reports.value.find((x) => x.id === reportId);
      const inc = state.incident.value;
      if (!r || !inc || !isMine(r) || (r.ai.status !== 'awaiting' && r.ai.status !== 'failed')) return null;
      const ev = await deps.evidence.load(reportId);
      if (!ev) return null;
      const { buildTeamRequest, teamFileName } = await teamAssessChunk.load();
      const req = buildTeamRequest({ id: inc.id, name: inc.name }, r, ev, new Date(now()));
      return { text: JSON.stringify(req), name: teamFileName('request', r.id) };
    },

    /**
     * A team-laptop file opened on this device. A request is handed back for the laptop's panel (held
     * in memory only, never stored); a result is applied to my own report that is still waiting, in
     * the open incident: its note is redacted here with the names the laptop found, then it syncs.
     */
    async openTeamFile(text: string): Promise<TeamFileOpen> {
      const { parseTeamFile } = await teamAssessChunk.load();
      const parsed = parseTeamFile(text);
      if (!parsed.ok) return parsed;
      if (parsed.kind === 'request') return { ok: true, kind: 'request', request: parsed.file };
      if (parsed.kind === 'batch') return { ok: true, kind: 'batch', batch: parsed.file, skipped: parsed.skipped };
      const inc = state.incident.value;
      if (parsed.kind === 'batch_result') {
        if (!inc || inc.id !== parsed.file.incidentId) return { ok: false, error: 'no_incident' };
        let applied = 0;
        let already = 0;
        const levels: DamageLevel[] = [];
        for (const res of parsed.file.results) {
          const out = await applyTeamResult(res);
          if (out === 'applied') {
            applied++;
            levels.push(res.triage.damageLevel);
          } else if (out === 'already') already++;
        }
        const maps = parsed.file.maps?.pack;
        return { ok: true, kind: 'batch_result', applied, already, other: parsed.file.results.length - applied - already + parsed.skipped, levels, ...(maps ? { maps } : {}) };
      }
      const res = parsed.file;
      if (!inc || inc.id !== res.incidentId) return { ok: false, error: 'no_incident' };
      const out = await applyTeamResult(res);
      if (out === 'no_report' || out === 'not_waiting') return { ok: false, error: out };
      return { ok: true, kind: 'result', reportId: res.reportId, level: res.triage.damageLevel, already: out === 'already' };
    },

    /**
     * Assess on a team laptop, phone side, for a whole shift: one file with every one of my reports in the open
     * incident still waiting for an assessment (oldest first, at most TEAM_BATCH_MAX). Like the single file it
     * holds the photos and the notes as typed, so the UI makes it only after a person's yes. Null if none.
     * `maps`: this phone's saved street maps, and the areas it has (src/map/pack.ts), made by the UI.
     */
    async teamBatchFile(maps?: TeamMaps): Promise<{ text: string; name: string; count: number; left: number } | null> {
      const inc = state.incident.value;
      if (!inc) return null;
      const waiting = teamWaiting();
      const { buildTeamRequest, buildTeamBatch, teamBatchFileName, TEAM_BATCH_MAX } = await teamAssessChunk.load();
      const at = new Date(now());
      const requests: TeamRequest[] = [];
      for (const r of waiting) {
        if (requests.length >= TEAM_BATCH_MAX) break;
        const ev = await deps.evidence.load(r.id);
        if (ev) requests.push(buildTeamRequest({ id: inc.id, name: inc.name }, r, ev, at));
      }
      if (!requests.length) return null;
      return { text: JSON.stringify(buildTeamBatch(inc, requests, at, maps)), name: teamBatchFileName('request', requests.length, at), count: requests.length, left: Math.max(0, waiting.length - requests.length) };
    },

    /**
     * Assess a teammate's request on this device's Gemini Nano, and only there: a fixed on-device
     * plan with no fallback, whatever this session's photo consent or route override says, so a
     * teammate's photos never go to the cloud. Nothing is stored; the result file goes back.
     * `demoLaptop`: the phone demo plays the laptop's part with the laptop's own simulated Gemini Nano.
     */
    async assessTeamRequest(req: TeamRequest, photos: { base64: string; hint?: string }[], demoLaptop = false): Promise<TeamAssess> {
      const engine = demoLaptop ? deps.teamLaptopEngine?.() : undefined;
      const eng = engine ?? deps.engine;
      const device = engine ? await eng.deviceAvailability(req.lang ?? 'en').catch(() => 'unavailable' as const) : state.device.value;
      if (device !== 'available')
        return {
          ok: false,
          reason: 'no_device',
          message:
            device === 'downloadable' || device === 'downloading'
              ? L(
                  "Gemini Nano isn't ready on this device yet: finish its download in Hybrid AI. Lantern never sends a teammate's photos to the cloud, so try again once it's ready.",
                  'Gemini Nano aún no está listo en este dispositivo: termine su descarga en IA híbrida. Lantern nunca envía a la nube las fotos de otra persona, así que vuelva a intentarlo cuando esté listo.',
                )
              : L(
                  "This device can't run Gemini Nano, and Lantern never sends a teammate's photos to the cloud. Open the file on a laptop with Gemini Nano ready.",
                  'Este dispositivo no puede ejecutar Gemini Nano, y Lantern nunca envía a la nube las fotos de otra persona. Abra el archivo en una laptop con Gemini Nano listo.',
                ),
        };
      const res = await triageOnDeviceOnly(
        eng,
        { note: req.note, area: req.area, lang: req.lang ?? 'en', photos },
        L("A teammate's photos: on this device only, never the cloud.", 'Fotos de otra persona del equipo: solo en este dispositivo, nunca en la nube.'),
      );
      // The laptop's own ledger and request log count its run. In the phone demo the "laptop" runs
      // inside the phone's page: its run is not this phone's, so it is left out of this ledger.
      if (res.receipt.attempts.length && !demoLaptop) record(res.receipt);
      if (res.status !== 'done' || !res.value || res.source !== 'on_device')
        return { ok: false, reason: 'failed', message: res.error ?? res.plan.reason };
      const { buildTeamResult, teamFileName } = await teamAssessChunk.load();
      const out = buildTeamResult(req, res.value, res.receipt.totalMs, new Date(now()));
      return { ok: true, triage: res.value, ms: out.ms, text: JSON.stringify(out), name: teamFileName('result', req.reportId) };
    },

    /**
     * Diagnostics' on-device check: one bundled sample through the triage prompt on this device's
     * Gemini Nano only (the same fixed plan as a teammate's request). Nothing is recorded: no
     * receipt, no ledger, no report, so the check never shows up as the volunteer's work.
     */
    async checkOnDevice(c: { note: string; lang: NoteLanguage; photos: { base64: string; hint?: string }[] }, signal?: AbortSignal): Promise<SelfCheckRun> {
      if (state.device.value !== 'available') return { ok: false, ms: 0, raw: null, cause: `device ${state.device.value}` };
      let raw: string | null = null;
      const res = await triageOnDeviceOnly(
        deps.engine,
        { note: c.note, area: '', lang: c.lang, photos: c.photos },
        L('On-device check: bundled samples, on this device only.', 'Comprobación en el dispositivo: ejemplos incluidos, solo en este dispositivo.'),
        { signal, onRaw: (t) => (raw = t) },
      );
      const last = res.receipt.attempts[res.receipt.attempts.length - 1];
      const ok = res.status === 'done' && !!res.value && res.source === 'on_device';
      return {
        ok,
        ms: res.receipt.totalMs,
        raw,
        ...(ok ? { triage: res.value } : {}),
        ...(ok ? {} : { cause: res.cause ?? last?.cause ?? res.status, detail: res.detail ?? last?.detail }),
      };
    },

    /**
     * The volunteer's own call at the door, while the report waits for AI (run 39): a level and needs, so
     * the team can rank it now. If the AI's answer is already in, it counts as a verification instead.
     */
    async setCall(reportId: string, level: DamageLevel, needs: readonly Need[]) {
      const r = state.reports.value.find((x) => x.id === reportId);
      if (!r || !isMine(r)) return;
      const call = { level, needs: NEEDS.filter((n) => needs.includes(n)), by: state.uid.value ?? 'unknown', at: now() };
      if (!r.triage) return patchReport(r, { call });
      await patchReport(r, {
        call,
        triage: { ...r.triage, damageLevel: level, needs: NEEDS.filter((n) => r.triage!.needs.includes(n) || call.needs.includes(n)) },
        verified: { by: call.by, at: call.at, aiLevel: r.verified?.aiLevel ?? r.triage.damageLevel },
      });
    },

    /** A volunteer confirms or corrects the AI's damage level (human in the loop). */
    async verify(reportId: string, level: DamageLevel) {
      const r = state.reports.value.find((x) => x.id === reportId);
      if (!r?.triage) return;
      await patchReport(r, {
        triage: { ...r.triage, damageLevel: level },
        verified: { by: state.uid.value ?? 'unknown', at: now(), aiLevel: r.verified?.aiLevel ?? r.triage.damageLevel },
      });
    },

    /**
     * Exactly what the situation report would send, given the current route: the data, the
     * instructions that go with it, and the size the receipt will count (the same function).
     */
    sitrepPreview(): { plan: RoutePlan; payload: SitrepPayload; request: { system: string; text: string }; bytes: number } | null {
      const incident = state.incident.value;
      if (!incident) return null;
      const assessed = state.incidentReports.value.filter(isRanked);
      const plan = planRoute({ kind: 'sitrep', photos: 0, items: assessed.length }, ctx());
      const max = plan.budget?.maxItems ?? state.policy.value.policy.maxCloudSitrepItems;
      const payload = buildSitrepPayload(incident.name, state.incidentReports.value, max, now());
      const request = { system: SITREP.system, text: sitrepText(payload.text) };
      return { plan, payload, request, bytes: estimateCloudBytes({ ...request, images: [] }) };
    },

    /** `drill`: cut the cloud's stream partway on purpose, so Gemini Nano takes over (run 49). */
    async generateSitrep(opts: { drill?: boolean } = {}) {
      const incident = state.incident.value;
      if (!incident || state.sitrep.value?.running) return;
      const assessed = state.incidentReports.value.filter(isRanked);
      const meta: TaskMeta = { kind: 'sitrep', photos: 0, items: assessed.length };
      const plan = planRoute(meta, ctx());
      if (plan.decision !== 'run') {
        state.sitrep.value = { running: false, text: '', error: plan.reason, reason: plan.reason };
        return;
      }
      let lastPayload: SitrepPayload | undefined;
      const drill = !!opts.drill;
      state.sitrep.value = { running: true, text: '', reason: plan.reason, drill };
      const res = await runTask(deps.engine, {
        spec: SITREP,
        meta,
        ctx: ctx(),
        plan,
        cloudModel: state.policy.value.policy.sitrepCloudModel,
        ...(drill ? { drill: { dropAfterMs: DRILL_DROP_MS } } : {}),
        // A fallback after a failed cloud leg: say so as Gemini Nano starts, not only in the receipt.
        // Run 64: and where each attempt runs while it writes, so the hand-off shows in the card as it happens.
        onAttempt: ({ mode, onDevice, previous }) => {
          const live = mode === 'only_in_cloud' ? 'in_cloud' : mode === 'only_on_device' ? 'on_device' : undefined;
          state.sitrep.value = { ...state.sitrep.value!, live };
          if (onDevice && previous && !previous.ok && previous.mode !== 'only_on_device')
            state.sitrep.value = { ...state.sitrep.value!, takeover: { afterMs: previous.ms, staged: !!previous.staged, cause: previous.cause } };
        },
        build: (budget) => {
          lastPayload = buildSitrepPayload(incident.name, state.incidentReports.value, budget?.maxItems ?? 200, now());
          state.sitrep.value = { ...state.sitrep.value!, text: '', payload: lastPayload };
          return { text: sitrepText(lastPayload.text), images: [] };
        },
        onText: (text) => (state.sitrep.value = { ...state.sitrep.value!, text }),
      });
      if (res.receipt.attempts.length) record(res.receipt);
      if (res.status === 'done' && res.value) {
        // A report built with practice reports isn't about the real incident: show it, don't save it.
        const practice = state.practiceActive.value;
        const takeover = state.sitrep.value?.takeover;
        state.sitrep.value = { running: false, text: res.value, source: res.source, receipt: res.receipt, payload: lastPayload, reason: res.receipt.attempts.at(-1)?.reason, practice, drill, ...(takeover ? { takeover } : {}) };
        if (practice) return;
        await deps.repo.saveSitrep({
          id: newId(),
          incidentId: incident.id,
          createdAt: now(),
          markdown: res.value,
          source: res.source!,
          reportCount: lastPayload?.total ?? assessed.length,
          includedCount: lastPayload?.included ?? assessed.length,
          ms: res.receipt.totalMs,
        });
      } else {
        state.sitrep.value = { running: false, text: '', error: res.error ?? res.plan.reason, receipt: res.receipt, payload: lastPayload, drill };
      }
    },

    clearSitrep() {
      state.sitrep.value = null;
    },
  };

  /** The plan a request would get now (with `at` changed). Read during a render, it follows every input. */
  const plan = (meta: TaskMeta, at: Partial<RouteContext> = {}): RoutePlan => planRoute(meta, { ...ctx(), ...at });

  return { state, derived, actions, deps, plan };
}

/** Run 112: a read without the note's English, which is kept on the report beside the note, never in a triage. */
function plain({ noteEnglish: _e, ...t }: TriageRead): Triage {
  void _e;
  return t;
}

/** Run 112: a Spanish note's English, only from the cloud (a read the volunteer said yes to), redacted like the note. */
function englishOf(res: RunResult<TriageRead>, lang: NoteLanguage | undefined, names: readonly string[]): Pick<Report, 'noteEnglish'> {
  const e = lang === 'es' && res.source === 'in_cloud' ? res.value?.noteEnglish : undefined;
  return e ? { noteEnglish: redact(e, [...names]).text } : {};
}

/** Run 112: the words of a raw note its stored copy left out (the names its read found), in both cases, to redact a later read's English with. */
function leftOut(raw: string, stored: string): string[] {
  const kept = new Set(stored.toLowerCase().match(/\p{L}{2,}/gu) ?? []);
  const gone = new Set((raw.match(/\p{L}{2,}/gu) ?? []).filter((w) => !kept.has(w.toLowerCase())));
  return [...gone].flatMap((w) => [w, w[0].toUpperCase() + w.slice(1)]);
}

/**
 * An assessment as it is stored, with the names to leave out of its note: the model's own, plus any the
 * live extraction found while the volunteer typed. Its summary is the model's words, read from the
 * whole note on the device, so it gets the same redaction as the note (it syncs and goes into the
 * cloud's situation report).
 */
function redactedWith(t: Triage, extra: readonly string[] = []): { triage: Triage; names: string[] } {
  const names = [...new Set([...t.personalNames, ...extra].map((n) => n.trim()).filter(Boolean))];
  // Cut again after: a short name becomes the longer [person], and the rules cap a stored summary.
  return { triage: { ...t, personalNames: names, summary: redact(t.summary, names).text.slice(0, 600) }, names };
}

/** How a handed-off report is shown: waiting on its author's device to sync. */
function handoffView(r: Report & { sample?: boolean }): ReportView {
  return { ...r, sync: 'pending', handoff: true };
}
function stripView(r: ReportView): Report & { sample?: boolean } {
  const { sync: _s, handoff: _h, ...rest } = r;
  void _s;
  void _h;
  return rest;
}

/** Practice reports join the list newest first; they never replace a real report. */
function withPractice(reports: ReportView[], practice: ReportView[]): ReportView[] {
  return practice.length ? [...reports, ...practice].sort((a, b) => b.createdAt - a.createdAt) : reports;
}

/** Repo reports first; outbox reports the repo doesn't have yet are added, newest first. */
function mergeReports(remote: ReportView[], local: ReportView[]): ReportView[] {
  if (!local.length) return remote;
  const ids = new Set(remote.map((r) => r.id));
  const extra = local.filter((r) => !ids.has(r.id));
  return extra.length ? [...remote, ...extra].sort((a, b) => b.createdAt - a.createdAt) : remote;
}
