/**
 * Core types for Lantern's hybrid inference layer.
 *
 * Mode strings mirror Firebase AI Logic's `InferenceMode` values exactly, so a
 * plan can be passed straight to `getGenerativeModel(ai, { mode })`.
 */

export type HybridMode = 'prefer_on_device' | 'only_on_device' | 'prefer_in_cloud' | 'only_in_cloud';

/** Where a request actually ran, as reported by the SDK's `response.inferenceSource`. */
export type InferenceSource = 'on_device' | 'in_cloud';

/**
 * State of Chrome's built-in model (Gemini Nano via the Prompt API).
 * `unsupported` means this browser has no `LanguageModel` API at all.
 */
export type DeviceAvailability = 'unsupported' | 'unavailable' | 'downloadable' | 'downloading' | 'available';

/**
 * Language volunteers write field notes in. Outputs stay English (one language for the coordinator).
 * Gemini Nano's Prompt API takes English and Spanish input in current Chrome; the device probe and
 * every request declare it, so the router knows before a photo could leave the device.
 */
export type NoteLanguage = 'en' | 'es';

export type TaskKind = 'triage' | 'extract' | 'sitrep' | 'secondOpinion';

export type Consent = 'granted' | 'denied' | 'unknown';

export type RouteOverride = 'auto' | 'device' | 'cloud';

export interface RoutingPolicy {
  /** How photo triage prefers to run. */
  triageMode: HybridMode;
  /** How situation reports prefer to run. */
  sitrepMode: HybridMode;
  /** Whether photos may ever go to the cloud: ask the user, always allow, or never. */
  cloudPhotoPolicy: 'ask' | 'allow' | 'never';
  /** Live on-device extraction while the volunteer types. */
  liveExtract: boolean;
  /** Retry in the other location when the first location fails at runtime. */
  runtimeFallback: boolean;
  /** Offer a cloud second opinion when on-device confidence is at or below this level. */
  secondOpinionAt: 'low' | 'medium' | 'never';
  cloudModel: string;
  sitrepCloudModel: string;
  /** Max report lines to include when the situation report may run on-device (small context). */
  maxDeviceSitrepItems: number;
  /** Max report lines to include when the situation report runs in the cloud. */
  maxCloudSitrepItems: number;
  /** Client-side cap on cloud calls per browser session (cost + abuse guard; App Check is the real gate). */
  cloudCallsPerSession: number;
  /** Debounce for live extraction, in ms. */
  extractDebounceMs: number;
  /** Give up on an on-device request after this many seconds without output (then fall back or save). */
  deviceTimeoutS: number;
}

export type PolicySource = 'remote' | 'default' | 'static';

export interface TaskMeta {
  kind: TaskKind;
  /** Number of photos in the request. Photos are the most sensitive payload. */
  photos: number;
  /** For list-style inputs (situation report), how many items are available. */
  items?: number;
}

export interface RouteContext {
  online: boolean;
  device: DeviceAvailability;
  policy: RoutingPolicy;
  /** The user's photo decision for this request (combined with policy.cloudPhotoPolicy by the router). */
  photoConsent: Consent;
  override: RouteOverride;
  cloudCallsUsed: number;
  /** Language of the plan's reason text (the interface language). Default English. */
  lang?: 'en' | 'es';
}

export interface Budget {
  maxImages?: number;
  maxItems?: number;
}

export interface FallbackPlan {
  mode: HybridMode;
  /** Which failure triggers the fallback. */
  on: 'device_error' | 'cloud_error';
  reason: string;
  budget?: Budget;
}

export type PlanDecision =
  /** Run now with `mode`. */
  | 'run'
  /** Save the work; run automatically later (when online or when the model is ready). */
  | 'defer'
  /** Ask the user before photos may leave the device. */
  | 'needs_consent'
  /** Cannot run now and is not worth queueing (interactive tasks). */
  | 'unavailable';

export interface RoutePlan {
  decision: PlanDecision;
  mode?: HybridMode;
  /** Where we expect the request to run, given current state. */
  expected?: InferenceSource | 'either';
  /** One-line human explanation shown in the route receipt. */
  reason: string;
  /** needs_consent only: why the cloud is needed (the reason without its question). */
  lead?: string;
  fallback?: FallbackPlan;
  budget?: Budget;
  /** True if the cloud path of this plan would include photos. */
  photosMayLeaveDevice: boolean;
}

/** One attempt to run a request, as recorded in the route receipt and privacy ledger. */
export interface Attempt {
  mode: HybridMode;
  source?: InferenceSource;
  ok: boolean;
  ms: number;
  /** Approximate request payload bytes that left the device (0 when on-device). */
  cloudBytes: number;
  /** Photos included in this attempt's input. */
  images: number;
  photosSentToCloud: number;
  /** What went wrong, in one sentence for people (interface language). */
  error?: string;
  /** Technical detail of the failure (no URLs), for whoever deployed Lantern. */
  detail?: string;
  /** Machine-readable cause of the failure (see failures.ts). */
  cause?: import('./failures').FailureCause;
  reason: string;
  /** Run 49: the signal was cut on purpose (the SITREP card's drill), not lost. */
  staged?: true;
}

export interface Receipt {
  id: string;
  task: TaskKind;
  at: number;
  plan: RoutePlan;
  attempts: Attempt[];
  /** Final location the answer came from, if any attempt succeeded. */
  source?: InferenceSource;
  totalMs: number;
  photos: number;
  /** Run 55: the route a photo assessment didn't take, as it stood (see `RouteNotTaken`). */
  notTaken?: RouteNotTaken;
  /** Gemini Nano said someone is trapped, and was asked again on the device (trappedCheck.ts). Its time is in totalMs. */
  trappedCheck?: { kept: boolean; asks: number; ms: number };
}

/**
 * The other way, for a photo assessment that ran on one side only (the result card shows it under
 * where it ran). Never a time: that route didn't run.
 *  - It ran on this device: the cloud request it would have sent, sized like any cloud attempt
 *    (`estimateCloudBytes` on the cloud's own input: the redacted note, the same photos), and what
 *    stood in the way (no signal, a yes not given yet). Not set when the photos may not go at all.
 *  - It ran in the cloud: on this device it would have sent 0 B; `device` is why it couldn't.
 */
export type RouteNotTaken =
  | { route: 'in_cloud'; bytes: number; photos: number; offline: boolean; needsYes: boolean }
  | { route: 'on_device'; device: DeviceAvailability };
