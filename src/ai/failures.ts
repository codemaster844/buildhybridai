import type { HybridMode } from './types';

/**
 * What went wrong with an AI request, in words a volunteer (or the person who deployed Lantern)
 * can act on.
 *
 * Firebase AI Logic reports cloud failures as `AIError`s whose message starts with the full request
 * URL ("Error fetching from https://firebasevertexai.googleapis.com/v1beta/projects/…: [429 …] …"),
 * and Chrome reports on-device failures as DOMExceptions with fixed messages (read from Chromium's
 * blink/renderer/modules/ai/exception_helpers.cc, Nov 2026). Shown raw, a rate limit reads like a
 * crash and the useful part is cut off. `diagnose` turns either into a cause with a short sentence,
 * whether waiting will help, and the technical detail without the URL.
 */

/** Coarse class used for fallback decisions (runner.ts). */
export type FailureKind = 'network' | 'cloud' | 'device' | 'quota' | 'parse_device' | 'parse_cloud' | 'abort' | 'unknown';

export type FailureCause =
  | 'offline'
  | 'cloud_rate_limit'
  | 'cloud_app_check'
  | 'cloud_not_enabled'
  | 'cloud_config'
  | 'cloud_model'
  | 'cloud_region'
  | 'cloud_server'
  | 'cloud_timeout'
  | 'cloud_blocked'
  | 'device_gesture'
  | 'device_not_started'
  | 'device_not_followed'
  | 'device_blocked'
  | 'device_unavailable'
  | 'device_filtered'
  | 'device_too_large'
  | 'device_busy'
  | 'device_timeout'
  | 'bad_output'
  | 'cancelled'
  | 'unknown';

export interface Diagnosis {
  kind: FailureKind;
  cause: FailureCause;
  /** HTTP status of a cloud failure, when there was one. */
  status?: number;
  /** When the server said how long to wait (429 RetryInfo), in ms. */
  retryAfterMs?: number;
  /** Technical message without the request URL or SDK prefixes (for receipts and bug reports). */
  detail: string;
}

/** Waiting (and retrying automatically) can fix these. The rest need a person to change something. */
export const TRANSIENT: ReadonlySet<FailureCause> = new Set<FailureCause>([
  'offline',
  'cloud_rate_limit',
  'cloud_server',
  'cloud_timeout',
  'device_busy',
  'device_timeout',
]);

export function isTransient(cause: FailureCause | undefined): boolean {
  return !!cause && TRANSIENT.has(cause);
}

/** The SDK's own fetch timeout aborts with this DOMException message (@firebase/ai 3.x). */
const SDK_TIMEOUT = /timeout has expired/i;
/** Our on-device watchdog (runner.ts) names its error this. */
export const DEVICE_TIMEOUT_NAME = 'LanternDeviceTimeout';
/** Our cloud watchdog (runner.ts: no answer, or a stream that stopped) names its error this. */
export const CLOUD_TIMEOUT_NAME = 'LanternCloudTimeout';

interface ErrorLike {
  name?: string;
  message?: string;
  code?: string;
  customErrorData?: { status?: number; errorDetails?: unknown[] };
}

/** "Error fetching from https://…: [429 Too Many Requests] Quota…" → "[429 Too Many Requests] Quota…" */
export function cleanDetail(err: unknown): string {
  const e = (err ?? {}) as ErrorLike;
  let msg = e.message ?? String(err);
  msg = msg.replace(/^AI: /, '').replace(/\s*\(AI\/[a-z-]+\)\s*$/, '');
  msg = msg.replace(/^Error fetching from \S+?:\s+/, '');
  // The SDK appends the error details as JSON (RetryInfo, ErrorInfo…): the cause already uses them.
  msg = msg.replace(/\s*\[\{"@type"[\s\S]*\}\]\s*$/, '');
  msg = msg.replace(/https?:\/\/\S+/g, (u) => u.replace(/^(https?:\/\/[^/]+).*$/, '$1/…'));
  const name = e.name && e.name !== 'Error' && e.name !== 'FirebaseError' ? `${e.name}: ` : '';
  const out = `${name}${msg}`.trim();
  return out.length > 220 ? `${out.slice(0, 217)}…` : out;
}

/** Parse google.rpc.RetryInfo ("17s", "1.5s") from the error details of a 429. */
export function retryAfterFrom(details: unknown): number | undefined {
  if (!Array.isArray(details)) return undefined;
  for (const d of details) {
    const delay = (d as { retryDelay?: unknown })?.retryDelay;
    if (typeof delay === 'string') {
      const m = /^(\d+(?:\.\d+)?)s$/.exec(delay.trim());
      if (m) return Math.round(Number(m[1]) * 1000);
    }
  }
  return undefined;
}

function statusFromMessage(msg: string): number | undefined {
  const m = /\[(\d{3})\b/.exec(msg);
  return m ? Number(m[1]) : undefined;
}

function cloudCause(status: number | undefined, msg: string): FailureCause {
  if (/app.?check|attestation/i.test(msg) || status === 401) return 'cloud_app_check';
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) return 'cloud_rate_limit';
  if (/location is not supported|not available in your (country|region)/i.test(msg)) return 'cloud_region';
  if (status === 404 || /model.*not found|is not found for API version/i.test(msg)) return 'cloud_model';
  if (status === 400 || status === 403) return 'cloud_config';
  if (status !== undefined && status >= 500) return 'cloud_server';
  return 'unknown';
}

/**
 * Classify a failed request. `mode` is the mode the attempt ran with; `online` is the browser's
 * connectivity when it failed.
 */
export function diagnose(err: unknown, mode: HybridMode, online = true): Diagnosis {
  const e = (err ?? {}) as ErrorLike;
  const name = e.name ?? '';
  const msg = e.message ?? String(err);
  const detail = cleanDetail(err);
  const out = (kind: FailureKind, cause: FailureCause, extra: Partial<Diagnosis> = {}): Diagnosis => ({ kind, cause, detail, ...extra });

  if (name === DEVICE_TIMEOUT_NAME) return out('device', 'device_timeout');
  if (name === CLOUD_TIMEOUT_NAME) return out('network', 'cloud_timeout');
  if (name === 'AbortError') {
    if (SDK_TIMEOUT.test(msg)) return out('network', 'cloud_timeout');
    // Chrome uses AbortError for "The response was disabled." (its own output filter).
    if (/response was disabled/i.test(msg)) return out('device', 'device_filtered');
    return out('abort', 'cancelled');
  }
  if (name === 'QuotaExceededError' || /input is too large|exceeds the input quota|too many tokens/i.test(msg)) return out('quota', 'device_too_large');

  if (typeof e.code === 'string') {
    // Firebase AIError
    const status = e.customErrorData?.status ?? statusFromMessage(msg);
    switch (e.code) {
      case 'fetch-error': {
        const cause = cloudCause(status, msg);
        return out('cloud', cause === 'unknown' ? 'cloud_server' : cause, {
          status,
          ...(cause === 'cloud_rate_limit' ? { retryAfterMs: retryAfterFrom(e.customErrorData?.errorDetails) } : {}),
        });
      }
      case 'api-not-enabled':
        return /LanguageModel/i.test(msg) ? out('device', 'device_unavailable') : out('cloud', 'cloud_not_enabled', { status });
      case 'unsupported':
        return out('device', 'device_unavailable');
      case 'error':
        if (/fetch|network|load failed|offline|internet/i.test(msg)) return out('network', 'offline');
        break;
      case 'response-error':
        if (/blocked|SAFETY|PROHIBITED|RECITATION|BLOCKLIST|SPII/i.test(msg)) return out('cloud', 'cloud_blocked');
        return mode === 'only_on_device' ? out('device', 'bad_output') : out('cloud', 'bad_output');
      case 'request-error':
      case 'invalid-content':
        return mode === 'only_on_device' ? out('device', 'device_unavailable') : out('cloud', 'cloud_config');
    }
  }

  if (name === 'TypeError' && /fetch|network|load failed/i.test(msg)) return out('network', 'offline');
  switch (name) {
    case 'DownloadNotStartedError': // FirebaseEngine.initializeDevice: Chrome's refusal was lost on the way
      return out('device', 'device_not_started');
    case 'DownloadNotFollowedError': // the same, while Chrome is downloading the model itself
      return out('device', 'device_not_followed');
    case 'NotAllowedError':
      return out('device', /gesture|activation/i.test(msg) ? 'device_gesture' : 'device_blocked');
    case 'NotSupportedError':
      return out('device', /untested language|low quality/i.test(msg) ? 'device_filtered' : 'device_unavailable');
    case 'NotReadableError':
      return out('device', 'device_filtered');
    case 'InvalidStateError':
      return out('device', /unable to create a session/i.test(msg) ? 'device_unavailable' : 'device_busy');
    case 'UnknownError':
    case 'OperationError':
      return out('device', 'device_busy');
  }
  if (!online) return out('network', 'offline');
  if (mode === 'only_on_device') return out('device', 'device_busy');
  if (mode === 'only_in_cloud') return out('cloud', 'cloud_server');
  return out('unknown', 'unknown');
}

type Lang = 'en' | 'es';

/** One short sentence per cause, for receipts, report cards and toasts. */
const TEXT: Record<FailureCause, Record<Lang, string>> = {
  offline: { en: 'No connection to the cloud.', es: 'Sin conexión con la nube.' },
  cloud_rate_limit: { en: 'The cloud AI is busy (too many requests right now).', es: 'La IA en la nube está ocupada (demasiadas solicitudes ahora).' },
  cloud_app_check: { en: 'The cloud refused this copy of Lantern (App Check).', es: 'La nube rechazó esta copia de Lantern (App Check).' },
  cloud_not_enabled: { en: 'Firebase AI Logic is not turned on for this project yet.', es: 'Firebase AI Logic aún no está activado en este proyecto.' },
  cloud_config: { en: "The cloud rejected this app's Firebase settings.", es: 'La nube rechazó la configuración de Firebase de esta app.' },
  cloud_model: { en: 'The cloud model named in the routing policy is not available.', es: 'El modelo en la nube de la política de ruta no está disponible.' },
  cloud_region: { en: 'The Gemini API is not offered in this region.', es: 'La API de Gemini no se ofrece en esta región.' },
  cloud_server: { en: 'The cloud AI had a temporary problem.', es: 'La IA en la nube tuvo un problema temporal.' },
  cloud_timeout: { en: 'The cloud AI took too long to answer.', es: 'La IA en la nube tardó demasiado en responder.' },
  cloud_blocked: { en: "The cloud model's safety filter declined to answer.", es: 'El filtro de seguridad del modelo en la nube no quiso responder.' },
  device_gesture: { en: 'Chrome needs a click to start the Gemini Nano download.', es: 'Chrome necesita un clic para empezar a descargar Gemini Nano.' },
  device_not_started: { en: "Chrome didn't start the Gemini Nano download.", es: 'Chrome no empezó a descargar Gemini Nano.' },
  device_not_followed: {
    en: "Chrome is downloading Gemini Nano, but didn't let Lantern follow the download.",
    es: 'Chrome está descargando Gemini Nano, pero no dejó que Lantern siguiera la descarga.',
  },
  device_blocked: { en: "Chrome's built-in AI is turned off here (a setting or policy).", es: 'La IA integrada de Chrome está desactivada aquí (un ajuste o una política).' },
  device_unavailable: { en: "Gemini Nano can't run this request on this device.", es: 'Gemini Nano no puede ejecutar esta solicitud en este dispositivo.' },
  device_filtered: { en: "Gemini Nano's safety filter stopped the answer.", es: 'El filtro de seguridad de Gemini Nano detuvo la respuesta.' },
  device_too_large: { en: 'Too much input for Gemini Nano.', es: 'Demasiada información para Gemini Nano.' },
  device_busy: { en: 'Gemini Nano hit a temporary error.', es: 'Gemini Nano tuvo un error temporal.' },
  device_timeout: { en: 'Gemini Nano took too long.', es: 'Gemini Nano tardó demasiado.' },
  bad_output: { en: "The model's answer was not a usable report.", es: 'La respuesta del modelo no sirvió como informe.' },
  cancelled: { en: 'Stopped.', es: 'Detenido.' },
  unknown: { en: 'Something went wrong.', es: 'Algo salió mal.' },
};

/** What the person who deployed Lantern can do about it (shown in Hybrid AI → Cloud status). */
const FIX: Partial<Record<FailureCause, Record<Lang, string>>> = {
  cloud_app_check: {
    en: 'Owner: register this browser\'s App Check debug token (Firebase console → App Check → Manage debug tokens), or check the Fraud Defense (reCAPTCHA Enterprise) site key and its domains.',
    es: 'Responsable: registre el token de depuración de App Check de este navegador (consola de Firebase → App Check → Manage debug tokens) o revise la clave de Fraud Defense (reCAPTCHA Enterprise) y sus dominios.',
  },
  cloud_not_enabled: {
    en: 'Owner: Firebase console → AI Logic → Get started → Gemini Developer API. It can take a few minutes to apply.',
    es: 'Responsable: consola de Firebase → AI Logic → Get started → Gemini Developer API. Puede tardar unos minutos.',
  },
  cloud_config: {
    en: 'Owner: check the Firebase web config (.env.local or Hosting) and any API key restrictions.',
    es: 'Responsable: revise la configuración web de Firebase (.env.local o Hosting) y las restricciones de la clave de API.',
  },
  cloud_model: {
    en: 'Owner: set cloud_model / sitrep_cloud_model in Remote Config to a current Gemini model.',
    es: 'Responsable: ponga en cloud_model / sitrep_cloud_model de Remote Config un modelo de Gemini vigente.',
  },
  cloud_rate_limit: {
    en: 'Owner: a busy free tier can be raised in the Gemini API quota settings.',
    es: 'Responsable: la cuota gratuita se puede ampliar en la configuración de la API de Gemini.',
  },
  device_not_started: {
    en: "Try again. If it still doesn't start, chrome://on-device-internals shows why.",
    es: 'Inténtelo de nuevo. Si sigue sin empezar, chrome://on-device-internals muestra el motivo.',
  },
  device_not_followed: {
    en: 'Lantern checks every few seconds and switches to it once it is ready; chrome://on-device-internals shows the download.',
    es: 'Lantern lo revisa cada pocos segundos y lo usa en cuanto esté listo; chrome://on-device-internals muestra la descarga.',
  },
  device_blocked: {
    en: 'Check chrome://on-device-internals and any Chrome policy that turns off built-in AI (GenAILocalFoundationalModelSettings).',
    es: 'Revise chrome://on-device-internals y cualquier política de Chrome que desactive la IA integrada (GenAILocalFoundationalModelSettings).',
  },
  device_unavailable: {
    en: 'chrome://on-device-internals shows why. Gemini Nano needs about 20 GB of free disk, and a GPU with more than 4 GB of memory or 16 GB of RAM.',
    es: 'chrome://on-device-internals indica el motivo. Gemini Nano necesita unos 20 GB libres y una GPU con más de 4 GB de memoria o 16 GB de RAM.',
  },
};

export function failureText(cause: FailureCause, lang: Lang = 'en'): string {
  return TEXT[cause][lang];
}

export function failureFix(cause: FailureCause, lang: Lang = 'en'): string | undefined {
  return FIX[cause]?.[lang];
}

/** Every cause has both languages (the compiler checks TEXT; this lets tests walk the list). */
export const ALL_CAUSES = Object.keys(TEXT) as FailureCause[];

/** Exponential backoff for automatic retries: 30 s, 1 min, 2 min, 4 min, then every 5 min. */
export function backoffMs(streak: number, serverHintMs?: number): number {
  const base = Math.min(30_000 * 2 ** Math.max(0, streak), 300_000);
  return Math.max(base, Math.min(serverHintMs ?? 0, 600_000));
}
