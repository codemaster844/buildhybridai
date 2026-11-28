import { estimateCloudBytes, type EngineRequest, type ImageInput, type InferenceEngine } from './engine';
import { shownMs } from './ledger';
import { effectiveConsent, planRoute } from './router';
import type { TaskSpec } from './tasks';
import { cleanDetail, CLOUD_TIMEOUT_NAME, DEVICE_TIMEOUT_NAME, diagnose, failureText, isTransient, type Diagnosis, type FailureCause, type FailureKind } from './failures';
import type { Attempt, Budget, HybridMode, InferenceSource, NoteLanguage, Receipt, RouteContext, RoutePlan, TaskMeta } from './types';

/**
 * Executes a routed request through an InferenceEngine and records a receipt.
 *
 * What the runner adds on top of Firebase AI Logic's built-in modes:
 *  - policy-checked runtime fallback (the SDK's PREFER_ON_DEVICE does not retry in the cloud
 *    when the on-device call itself throws, and our router may forbid that for photos);
 *  - graceful degradation when the on-device model rejects a too-large input (fewer photos/items);
 *  - a receipt per request: planned mode, actual source, latency, bytes that left the device.
 */

export type { FailureKind } from './failures';

/** Coarse failure class, used for fallback decisions. See failures.ts for the full diagnosis. */
export function classifyError(err: unknown, mode: HybridMode, online = true): FailureKind {
  return diagnose(err, mode, online).kind;
}

function matchesFallback(kind: FailureKind, on: 'device_error' | 'cloud_error'): boolean {
  if (on === 'device_error') return kind === 'device' || kind === 'quota' || kind === 'parse_device';
  return kind === 'network' || kind === 'cloud' || kind === 'parse_cloud';
}

/** Technical message for logs and receipts (no request URL, no SDK prefixes). */
export function describeError(err: unknown): string {
  return cleanDetail(err);
}

/**
 * A cloud request gives up after this long with no answer, and a streamed one after this long with
 * no new text (the SDK's own default is 180 s, and it stops counting once the headers arrive).
 */
export const CLOUD_TIMEOUT_MS = 60_000;

function cloudTimeoutError(ms: number): Error {
  const e = new Error(`No answer from the cloud after ${Math.round(ms / 1000)} s.`);
  e.name = CLOUD_TIMEOUT_NAME;
  return e;
}

function deviceTimeoutError(ms: number): Error {
  const e = new Error(`No answer from the on-device model after ${Math.round(ms / 1000)} s.`);
  e.name = DEVICE_TIMEOUT_NAME;
  return e;
}

function abortError(): Error {
  const e = new Error('Stopped by the user.');
  e.name = 'AbortError';
  return e;
}

/**
 * The drill's cut (run 49): the error a cloud stream that loses its connection partway throws through
 * the real SDK (tests/integration/firebaseEngine.test.ts, "breaks partway"), so the runner reads it as
 * a lost signal and falls back as it would for a real one. The attempt marks it staged in the receipt.
 */
function stagedSignalLoss(): Error {
  return new TypeError('network error');
}

export interface BuildInput {
  text: string;
  images: ImageInput[];
}

export interface RunOptions<T> {
  spec: TaskSpec<T>;
  meta: TaskMeta;
  ctx: RouteContext;
  /** Build the request text/images for a budget (fewer photos or report lines on-device). */
  build: (budget: Budget | undefined, mode: HybridMode) => BuildInput;
  cloudModel: string;
  /** Language of the volunteer's text in this request (default English). */
  inputLanguage?: NoteLanguage;
  /** Run 112: a send the volunteer said yes to, so a Spanish note's cloud side may also ask for its English. */
  translateNote?: boolean;
  onText?: (soFar: string) => void;
  /** Stops the request (the volunteer pressed "Save for later"). */
  signal?: AbortSignal;
  /** Pre-computed plan (e.g. after the user answered a consent prompt). */
  plan?: RoutePlan;
  /**
   * Called when an attempt starts, with where it is expected to run (for progress UI), and the
   * attempt before it, if any (a fallback's UI says what the first leg ran into).
   */
  onAttempt?: (info: { mode: HybridMode; onDevice: boolean; index: number; previous?: Attempt }) => void;
  /**
   * A drill (run 49): the first cloud attempt loses its signal this long after its first streamed
   * text, as a real dropped connection would, and the request falls back as policy allows. Only the
   * request is cut (the app stays online), and the receipt marks the cut as staged.
   */
  drill?: { dropAfterMs: number };
  /** Overrides CLOUD_TIMEOUT_MS (tests). */
  cloudTimeoutMs?: number;
  /**
   * Asked just before a fallback would send photos to the cloud: may they still leave, by the rules
   * as they are now? The team's policy (Remote Config updates live), the session's photo choice and
   * the route override can all change while Gemini Nano works; the plan was made before that.
   */
  photosMayStillLeave?: () => boolean;
}

export type RunStatus = 'done' | 'defer' | 'needs_consent' | 'unavailable' | 'failed';

export interface RunResult<T> {
  status: RunStatus;
  value?: T;
  source?: InferenceSource;
  plan: RoutePlan;
  receipt: Receipt;
  /** One sentence for people (interface language). */
  error?: string;
  failure?: FailureKind;
  /** Why the last attempt failed, and whether waiting can fix it. */
  cause?: FailureCause;
  transient?: boolean;
  /** Server-suggested wait before retrying (429 RetryInfo), in ms. */
  retryAfterMs?: number;
  /** Technical detail of the last failure (no URLs). */
  detail?: string;
}

let seq = 0;
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

class AttemptError extends Error {
  constructor(
    readonly diagnosis: Diagnosis,
    readonly original: unknown,
  ) {
    super(diagnosis.detail);
  }
}

export async function runTask<T>(engine: InferenceEngine, opts: RunOptions<T>): Promise<RunResult<T>> {
  const plan = opts.plan ?? planRoute(opts.meta, opts.ctx);
  const lang = opts.ctx.lang ?? 'en';
  // Run 112: on a send the volunteer said yes to, a Spanish note's cloud side also asks for the note in English; the engine gives it to the cloud only.
  const cloud = opts.inputLanguage === 'es' && opts.translateNote ? opts.spec.cloudEs : undefined;
  const receipt: Receipt = {
    id: `r${Date.now().toString(36)}${(seq++).toString(36)}`,
    task: opts.meta.kind,
    at: Date.now(),
    plan,
    attempts: [],
    totalMs: 0,
    photos: opts.meta.photos,
  };
  if (plan.decision !== 'run' || !plan.mode) {
    return { status: plan.decision === 'run' ? 'failed' : plan.decision, plan, receipt };
  }

  const online = () => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true);
  const deviceTimeoutMs = Math.max(1, opts.ctx.policy.deviceTimeoutS) * 1000;
  const cloudTimeoutMs = opts.cloudTimeoutMs ?? CLOUD_TIMEOUT_MS;
  const started = now();
  let index = 0;
  // The drill cuts one cloud attempt only: a fallback that went back to the cloud would run as asked.
  let drillUsed = false;

  const attempt = async (mode: HybridMode, budget: Budget | undefined, reason: string): Promise<{ value: T; source: InferenceSource }> => {
    if (opts.signal?.aborted) throw new AttemptError(diagnose(abortError(), mode), abortError());
    // Run 81: a leg's time is the whole attempt, its input and the parse included, and the receipt's
    // total is made from its legs (`finish`), so the summary, the badge and the leg rows agree.
    const t0 = now();
    const input = opts.build(budget, mode);
    // Where this attempt will run: ONLY_ON_DEVICE always; PREFER_ON_DEVICE when the router saw a
    // ready model (the SDK checks availability again and would otherwise go to the cloud).
    const onDevice = mode === 'only_on_device' || (mode === 'prefer_on_device' && plan.expected === 'on_device');
    opts.onAttempt?.({ mode, onDevice, index: index++, previous: receipt.attempts.at(-1) });
    const drill = !onDevice && opts.drill && !drillUsed ? opts.drill : undefined;
    if (drill) drillUsed = true;
    let dropTimer: ReturnType<typeof setTimeout> | undefined;
    let staged = false;

    // Chunks from an attempt the watchdog gave up on must not overwrite the next attempt's text.
    let live = true;
    // For the ledger (see the catch below): was the browser online as the request went out, and did
    // any text come back?
    const onlineAtStart = online();
    let heard = false;
    let rejectWatch: (e: unknown) => void = () => {};
    const watch = new Promise<never>((_, reject) => (rejectWatch = reject));
    let timer: ReturnType<typeof setTimeout> | undefined;
    // This attempt's own signal: the volunteer's stop, or a watchdog below, cancels the request
    // itself (a photo upload included), not just the wait for it.
    const cut = new AbortController();
    const giveUp = (e: Error) => {
      rejectWatch(e);
      cut.abort(e);
    };
    // A watchdog on every attempt, reset by each piece of streamed text.
    //  - On-device: the SDK does not pass an AbortSignal or a timeout to Chrome's model, so a stuck
    //    GPU would spin forever. Give up after `device_timeout_s` without output.
    //  - Cloud: the SDK's timeout stops counting once the response headers arrive, so a body or a
    //    stream that stalls after that (a connection that says online and carries nothing) would
    //    wait forever, and a background retry with it. Give up after CLOUD_TIMEOUT_MS without output.
    const arm = () => {
      clearTimeout(timer);
      timer = onDevice
        ? setTimeout(() => giveUp(deviceTimeoutError(deviceTimeoutMs)), deviceTimeoutMs)
        : setTimeout(() => giveUp(cloudTimeoutError(cloudTimeoutMs)), cloudTimeoutMs);
    };
    const onAbort = () => giveUp(abortError());
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    arm();

    const req: EngineRequest = {
      task: opts.spec.kind,
      mode,
      system: opts.spec.system,
      schema: opts.spec.schema,
      ...(cloud ? { cloud } : {}),
      text: input.text,
      images: input.images,
      cloudModel: opts.cloudModel,
      ...(opts.inputLanguage && opts.inputLanguage !== 'en' ? { inputLanguage: opts.inputLanguage } : {}),
      onText: opts.onText
        ? (soFar) => {
            if (!live) return;
            heard = true;
            arm();
            // The drill: the signal goes once the cloud's text has been on screen a moment.
            if (drill && dropTimer === undefined)
              dropTimer = setTimeout(() => {
                if (!live) return;
                staged = true;
                giveUp(stagedSignalLoss());
              }, drill.dropAfterMs);
            opts.onText!(soFar);
          }
        : undefined,
      signal: cut.signal,
      // The SDK's own timeout bounds the wait for the headers; the watchdog above covers the rest.
      timeoutMs: cloudTimeoutMs,
      // Waiting behind an earlier run on the same on-device model isn't a stuck model: the watchdog
      // counts from when this one starts.
      onStarted: () => {
        if (live) arm();
      },
    };
    let source: InferenceSource | undefined;
    try {
      const pending = engine.generate(req);
      pending.catch(() => {}); // it may settle after the watchdog or an abort; nothing awaits it then
      const res = await Promise.race([pending, watch]);
      source = res.source;
      const a = (): Attempt => ({
        mode,
        source,
        ok: true,
        ms: Math.round(now() - t0),
        cloudBytes: source === 'in_cloud' ? res.cloudBytes : 0,
        images: input.images.length,
        photosSentToCloud: source === 'in_cloud' ? input.images.length : 0,
        reason,
      });
      try {
        const value = opts.spec.parse(res.text);
        receipt.attempts.push(a());
        return { value, source };
      } catch (parseErr) {
        const d: Diagnosis = { kind: source === 'on_device' ? 'parse_device' : 'parse_cloud', cause: 'bad_output', detail: cleanDetail(parseErr) };
        receipt.attempts.push({ ...a(), ok: false, error: failureText('bad_output', lang), detail: d.detail, cause: d.cause });
        throw new AttemptError(d, parseErr);
      }
    } catch (err) {
      if (err instanceof AttemptError) throw err;
      const d = diagnose(err, mode, online());
      // The ledger counts what left the device, not what worked. A cloud error with an HTTP status
      // (429, 403, 500…), or text that came back before a stream broke, means the request, photos
      // included, reached the server. A request headed for the cloud that timed out, was stopped,
      // or lost its connection may or may not have arrived, and Lantern can't tell, so it counts
      // too: better to over-report what left than to hide it. Not counted: an attempt that started
      // while the browser was offline, a stop while Gemini Nano was working, and any only-on-device
      // run, whatever its error looks like.
      const reachedCloud =
        mode !== 'only_on_device' && (d.status !== undefined || d.cause === 'cloud_timeout' || (!onDevice && (heard || onlineAtStart)));
      receipt.attempts.push({
        mode,
        source,
        ok: false,
        ms: Math.round(now() - t0),
        cloudBytes: reachedCloud ? estimateCloudBytes(req) : 0,
        images: input.images.length,
        photosSentToCloud: reachedCloud ? input.images.length : 0,
        error: staged ? (lang === 'es' ? 'Señal cortada a propósito (simulacro).' : 'Signal cut on purpose (drill).') : failureText(d.cause, lang),
        detail: d.detail,
        cause: d.cause,
        reason,
        ...(staged ? { staged: true as const } : {}),
      });
      throw new AttemptError(d, err);
    } finally {
      live = false;
      clearTimeout(timer);
      clearTimeout(dropTimer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  };

  const finish = (r: Omit<RunResult<T>, 'plan' | 'receipt'>): RunResult<T> => {
    // The legs added up as their rows show them (nothing between them takes time), so a reader adding the
    // rows gets the summary's figure: 836 ms and 2.1 s make 2.9 s. Off the clock by under 50 ms a leg.
    receipt.totalMs = receipt.attempts.length ? receipt.attempts.reduce((n, a) => n + shownMs(a.ms), 0) : Math.round(now() - started);
    receipt.source = r.source;
    if (r.status === 'done' && r.source) {
      const notTaken = routeNotTaken(r.source);
      if (notTaken) receipt.notTaken = notTaken;
    }
    return { ...r, plan, receipt };
  };
  /**
   * The route a photo assessment didn't take (types.ts `RouteNotTaken`), only where it ran on one side
   * alone: no cloud attempt that may have arrived after an on-device answer, no failed on-device
   * attempt before a cloud one (its receipt tells that story).
   */
  const routeNotTaken = (source: InferenceSource): Receipt['notTaken'] => {
    if (opts.meta.kind !== 'triage') return undefined;
    if (source === 'on_device') {
      if (receipt.attempts.some((a) => a.cloudBytes > 0)) return undefined;
      const consent = effectiveConsent(opts.ctx, opts.meta.photos);
      if (consent === 'denied') return undefined;
      // The cloud's own input (the redacted note; for an assessment, the device's photo limit), with a Spanish
      // note's English rule where the cloud would take a photo and the volunteer's yes, as the consent's size counts it.
      const input = opts.build(plan.fallback?.budget ?? plan.budget, 'only_in_cloud');
      const bytes = estimateCloudBytes({ system: opts.spec.system, schema: opts.spec.schema, cloud: opts.inputLanguage === 'es' && opts.meta.photos > 0 && opts.ctx.policy.cloudPhotoPolicy === 'ask' ? opts.spec.cloudEs : undefined, text: input.text, images: input.images });
      return { route: 'in_cloud', bytes, photos: input.images.length, offline: !opts.ctx.online, needsYes: consent === 'unknown' };
    }
    if (opts.ctx.device === 'available' || receipt.attempts.some((a) => a.source === 'on_device' || a.mode === 'only_on_device')) return undefined;
    return { route: 'on_device', device: opts.ctx.device };
  };
  const failed = (status: 'defer' | 'failed', d: Diagnosis) =>
    finish({
      status,
      error: failureText(d.cause, lang),
      failure: d.kind,
      cause: d.cause,
      transient: isTransient(d.cause),
      ...(d.retryAfterMs !== undefined ? { retryAfterMs: d.retryAfterMs } : {}),
      detail: d.detail,
    });
  const diagnosisOf = (e: unknown, mode: HybridMode): Diagnosis => (e instanceof AttemptError ? e.diagnosis : diagnose(e, mode, online()));

  try {
    const { value, source } = await attempt(plan.mode, plan.budget, plan.reason);
    return finish({ status: 'done', value, source });
  } catch (firstErr) {
    let d = diagnosisOf(firstErr, plan.mode);
    if (d.kind === 'abort') return failed('failed', d);

    // 1) On-device input too large: retry once with less input, same mode.
    if (d.kind === 'quota') {
      const smaller = shrink(plan.budget, opts.meta);
      if (smaller) {
        try {
          const { value, source } = await attempt(plan.mode, smaller, 'Input too large for the on-device model; retried with less input.');
          return finish({ status: 'done', value, source });
        } catch (e2) {
          d = diagnosisOf(e2, plan.mode);
          if (d.kind === 'abort') return failed('failed', d);
        }
      }
    }

    // 2) Policy-checked fallback to the other location. One that would carry photos to the cloud is
    // checked again against the rules as they are now: a no since the plan keeps them here.
    const fallbackBlocked = !!plan.fallback && plan.fallback.mode !== 'only_on_device' && opts.meta.photos > 0 && opts.photosMayStillLeave?.() === false;
    if (plan.fallback && !fallbackBlocked && opts.ctx.policy.runtimeFallback && matchesFallback(d.kind, plan.fallback.on)) {
      try {
        const { value, source } = await attempt(plan.fallback.mode, plan.fallback.budget, plan.fallback.reason);
        return finish({ status: 'done', value, source });
      } catch (e3) {
        d = diagnosisOf(e3, plan.fallback.mode);
        if (d.kind === 'abort') return failed('failed', d);
      }
    }

    // 3) A saved report can wait when the cloud leg failed, or when waiting may fix the device.
    if (opts.meta.kind === 'triage' && (d.kind === 'network' || d.kind === 'cloud' || isTransient(d.cause))) return failed('defer', d);
    return failed('failed', d);
  }
}

function shrink(budget: Budget | undefined, meta: TaskMeta): Budget | undefined {
  if (meta.photos > 1 && (budget?.maxImages ?? meta.photos) > 1) return { ...budget, maxImages: 1 };
  if (meta.items !== undefined) {
    const current = budget?.maxItems ?? meta.items;
    if (current > 5) return { ...budget, maxItems: Math.max(5, Math.floor(current / 2)) };
  }
  return undefined;
}
