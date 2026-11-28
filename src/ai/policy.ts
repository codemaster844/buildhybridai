import type { HybridMode, PolicySource, RoutingPolicy } from './types';

/**
 * Routing policy defaults. Every value can be tuned live from Firebase Remote Config
 * using the snake_case key next to it (see remoteconfig.template.json).
 */
export const DEFAULT_POLICY: RoutingPolicy = {
  triageMode: 'prefer_on_device',
  sitrepMode: 'prefer_in_cloud',
  cloudPhotoPolicy: 'ask',
  liveExtract: true,
  runtimeFallback: true,
  secondOpinionAt: 'low',
  cloudModel: 'gemini-3.5-flash-lite',
  sitrepCloudModel: 'gemini-3.5-flash-lite',
  maxDeviceSitrepItems: 30,
  maxCloudSitrepItems: 200,
  cloudCallsPerSession: 60,
  extractDebounceMs: 700,
  deviceTimeoutS: 90,
};

/** Remote Config key for each policy field. */
export const POLICY_KEYS: Record<keyof RoutingPolicy, string> = {
  triageMode: 'triage_mode',
  sitrepMode: 'sitrep_mode',
  cloudPhotoPolicy: 'cloud_photo_policy',
  liveExtract: 'live_extract_enabled',
  runtimeFallback: 'runtime_fallback',
  secondOpinionAt: 'second_opinion_at',
  cloudModel: 'cloud_model',
  sitrepCloudModel: 'sitrep_cloud_model',
  maxDeviceSitrepItems: 'max_device_sitrep_items',
  maxCloudSitrepItems: 'max_cloud_sitrep_items',
  cloudCallsPerSession: 'cloud_calls_per_session',
  extractDebounceMs: 'extract_debounce_ms',
  deviceTimeoutS: 'device_timeout_s',
};

/** Defaults in the flat string form Remote Config expects for `remoteConfig.defaultConfig`. */
export function policyDefaultsForRemoteConfig(): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [field, key] of Object.entries(POLICY_KEYS) as [keyof RoutingPolicy, string][]) {
    out[key] = DEFAULT_POLICY[field];
  }
  return out;
}

const MODES: readonly HybridMode[] = ['prefer_on_device', 'only_on_device', 'prefer_in_cloud', 'only_in_cloud'];

export interface RawConfigValue {
  asString(): string;
  getSource(): PolicySource;
}

export interface ParsedPolicy {
  policy: RoutingPolicy;
  sources: Record<keyof RoutingPolicy, PolicySource>;
  /** Fields whose remote value was invalid and ignored. */
  rejected: (keyof RoutingPolicy)[];
}

function parseEnum<T extends string>(raw: string, allowed: readonly T[]): T | undefined {
  const v = raw.trim().toLowerCase() as T;
  return allowed.includes(v) ? v : undefined;
}

function parseBool(raw: string): boolean | undefined {
  const v = raw.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(v)) return true;
  if (['false', '0', 'no', 'off'].includes(v)) return false;
  return undefined;
}

function parseInt(raw: string, min: number, max: number): number | undefined {
  if (raw.trim() === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function parseModel(raw: string): string | undefined {
  const v = raw.trim();
  // Model ids look like "gemini-3.5-flash-lite"; reject anything that could be a path or URL.
  return /^[a-z0-9][a-z0-9.\-]{2,63}$/i.test(v) ? v : undefined;
}

/**
 * Turn Remote Config values (or any string map) into a validated policy.
 * Invalid remote values never break routing: they fall back to the default and are reported.
 */
export function parsePolicy(values: Partial<Record<string, RawConfigValue>>): ParsedPolicy {
  const policy: RoutingPolicy = { ...DEFAULT_POLICY };
  const sources = {} as Record<keyof RoutingPolicy, PolicySource>;
  const rejected: (keyof RoutingPolicy)[] = [];

  const fields = Object.keys(POLICY_KEYS) as (keyof RoutingPolicy)[];
  for (const field of fields) {
    const value = values[POLICY_KEYS[field]];
    sources[field] = 'default';
    if (!value) continue;
    const source = value.getSource();
    const raw = value.asString();
    let parsed: unknown;
    switch (field) {
      case 'triageMode':
      case 'sitrepMode':
        parsed = parseEnum(raw, MODES);
        break;
      case 'cloudPhotoPolicy':
        parsed = parseEnum(raw, ['ask', 'allow', 'never'] as const);
        break;
      case 'secondOpinionAt':
        parsed = parseEnum(raw, ['low', 'medium', 'never'] as const);
        break;
      case 'liveExtract':
      case 'runtimeFallback':
        parsed = parseBool(raw);
        break;
      case 'cloudModel':
      case 'sitrepCloudModel':
        parsed = parseModel(raw);
        break;
      case 'maxDeviceSitrepItems':
        parsed = parseInt(raw, 3, 80);
        break;
      case 'maxCloudSitrepItems':
        parsed = parseInt(raw, 5, 1000);
        break;
      case 'cloudCallsPerSession':
        parsed = parseInt(raw, 0, 1000);
        break;
      case 'extractDebounceMs':
        parsed = parseInt(raw, 200, 5000);
        break;
      case 'deviceTimeoutS':
        parsed = parseInt(raw, 10, 600);
        break;
    }
    if (parsed === undefined) {
      if (source === 'remote') rejected.push(field);
      continue;
    }
    (policy as unknown as Record<string, unknown>)[field] = parsed;
    sources[field] = source;
  }
  return { policy, sources, rejected };
}

/** Wrap a plain object as Remote Config-like values (used for tests and the dev override panel). */
export function rawValues(obj: Record<string, string | number | boolean>, source: PolicySource = 'remote'): Record<string, RawConfigValue> {
  const out: Record<string, RawConfigValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = { asString: () => String(v), getSource: () => source };
  }
  return out;
}
