import { normalizeAvailability } from './device';
import type { Receipt, RoutingPolicy, DeviceAvailability } from './types';

/**
 * A plain-text report for whoever is testing Lantern on real hardware (the person who deployed it,
 * or a judge whose run went wrong): browser, Gemini Nano availability per capability, download
 * state, cloud status, policy, and the last few routes. It never includes notes, names, photos,
 * places or report text, so it can be pasted into an issue or a chat.
 *
 * Each capability is probed separately because Chrome decides them separately: image input depends
 * on the device's performance class and can be off where text works (Chromium
 * PerformanceClassifier::SupportsImageInput), and each language is checked on its own.
 */

export interface CapabilityProbe {
  label: string;
  options: Record<string, unknown>;
}

export const CAPABILITY_PROBES: readonly CapabilityProbe[] = [
  { label: 'text (en)', options: { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] } },
  {
    label: 'text (en+es)',
    options: { expectedInputs: [{ type: 'text', languages: ['en', 'es'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] },
  },
  {
    label: 'text+image (en)',
    options: { expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }], expectedOutputs: [{ type: 'text', languages: ['en'] }] },
  },
];

interface LanguageModelLike {
  availability?: (options?: unknown) => Promise<string>;
}

/** Read-only: asks Chrome what it could run. No model is created and nothing is downloaded. */
export async function probeCapabilities(g: unknown = globalThis): Promise<Record<string, DeviceAvailability | string>> {
  const lm = (g as { LanguageModel?: LanguageModelLike }).LanguageModel;
  const out: Record<string, DeviceAvailability | string> = {};
  for (const p of CAPABILITY_PROBES) {
    if (!lm || typeof lm.availability !== 'function') {
      out[p.label] = 'unsupported';
      continue;
    }
    try {
      const raw = await lm.availability(p.options);
      out[p.label] = normalizeAvailability(raw);
    } catch (e) {
      out[p.label] = `error: ${(e as Error)?.name ?? 'Error'}`;
    }
  }
  return out;
}

/** "Chrome 148.0.7778.12" from the UA string (userAgentData gives the same when available). */
export function browserFrom(userAgent: string, fullVersion?: string): string {
  if (fullVersion) return `Chrome ${fullVersion}`;
  const edge = /Edg\/([\d.]+)/.exec(userAgent);
  if (edge) return `Edge ${edge[1]}`;
  const chrome = /Chrome\/([\d.]+)/.exec(userAgent);
  if (chrome) return `Chrome ${chrome[1]}`;
  const firefox = /Firefox\/([\d.]+)/.exec(userAgent);
  if (firefox) return `Firefox ${firefox[1]}`;
  const safari = /Version\/([\d.]+).*Safari/.exec(userAgent);
  if (safari) return `Safari ${safari[1]}`;
  return 'unknown browser';
}

export interface DiagnosticsInput {
  version: string;
  build: 'production' | 'demo';
  browser: string;
  platform: string;
  online: boolean;
  promptApi: boolean;
  /** The availability the router uses (a note is added in the demo, where it is simulated). */
  device: string;
  capabilities: Record<string, string>;
  download: { progress: number | null; stalled: boolean; error: string | null };
  appCheck: string;
  cloudProblem: { cause: string; detail?: string; at: number } | null;
  cloudCalls: { used: number; cap: number };
  policy: RoutingPolicy;
  policySources: Partial<Record<keyof RoutingPolicy, string>>;
  receipts: Receipt[];
  /** Lines from the on-device check (selfcheck.ts), when it has run this session. */
  selfCheck?: string[];
  now: number;
}

const ago = (ms: number) => (ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))} s ago` : `${Math.round(ms / 60_000)} min ago`);

export function buildDiagnostics(d: DiagnosticsInput): string {
  const lines: string[] = [];
  lines.push(`Lantern ${d.version} (${d.build}) · ${new Date(d.now).toISOString()}`);
  lines.push(`Browser: ${d.browser} · ${d.platform} · ${d.online ? 'online' : 'offline'}`);
  lines.push(`Prompt API (window.LanguageModel): ${d.promptApi ? 'present' : 'absent'}`);
  lines.push(`Gemini Nano, as Lantern routes it: ${d.device}`);
  for (const [label, value] of Object.entries(d.capabilities)) lines.push(`  ${label.padEnd(16)} ${value}`);
  const dl = d.download;
  lines.push(
    `Download: ${dl.error ? `failed (${dl.error})` : dl.progress === null ? 'not running' : `${Math.round(dl.progress * 100)}%${dl.stalled ? ', no progress for a while' : ''}`}`,
  );
  lines.push(`App Check: ${d.appCheck}`);
  lines.push(`Cloud calls this session: ${d.cloudCalls.used} / ${d.cloudCalls.cap}`);
  lines.push(
    d.cloudProblem
      ? `Last cloud problem: ${d.cloudProblem.cause}${d.cloudProblem.detail ? ` · ${d.cloudProblem.detail}` : ''} · ${ago(d.now - d.cloudProblem.at)}`
      : 'Last cloud problem: none',
  );
  const p = d.policy;
  const src = (k: keyof RoutingPolicy) => (d.policySources[k] && d.policySources[k] !== 'default' ? ` (${d.policySources[k]})` : '');
  lines.push(
    `Policy: triage ${p.triageMode}${src('triageMode')} · sitrep ${p.sitrepMode}${src('sitrepMode')} · photos ${p.cloudPhotoPolicy}${src('cloudPhotoPolicy')} · fallback ${p.runtimeFallback} · cloud ${p.cloudModel}${src('cloudModel')} · device timeout ${p.deviceTimeoutS} s${src('deviceTimeoutS')}`,
  );
  // 16: enough for Rick's smoke test up to his copy, note readings included. The list is
  // this page load's only (nothing about requests is kept), and the header says so: a reload starts it again
  // (so does the privacy ledger's Reset, which Rick's path doesn't press).
  const recent = d.receipts.slice(0, 16);
  // Listed as each finished, so each age is from when it finished: a request that waited for Gemini Nano (one call
  // at a time) started before the one under it but finished after it, and the ages still read in order.
  lines.push(recent.length ? `Last ${recent.length} AI requests since this page opened (newest first, by when each finished):` : 'AI requests since this page opened: none');
  for (const r of recent) {
    const steps = r.attempts
      // The photos each attempt carried: a retry with fewer (input too large for Gemini Nano) shows as such.
      .map((a) => {
        const photos = a.images ? `, ${a.images} photo${a.images === 1 ? '' : 's'}` : '';
        // A drill's cut (run 49) is no fault to chase: it says so.
        const fail = a.staged ? 'CUT on purpose (drill)' : `FAIL ${a.cause ?? ''}${a.detail ? ` (${a.detail})` : ''}`;
        return `${a.mode}→${a.source ?? '-'} ${a.ms} ms${photos} ${a.ok ? 'ok' : fail}`.trim();
      })
      .join(' ; ');
    lines.push(`  ${ago(d.now - (r.at + r.totalMs)).padEnd(10)} ${r.task.padEnd(13)} ${r.plan.decision}${steps ? ` · ${steps}` : ''}`);
  }
  if (d.selfCheck?.length) lines.push(...d.selfCheck);
  lines.push(
    d.selfCheck?.some((l) => l.startsWith('    output:'))
      ? "No notes, names, photos or places from reports are included; the only model output quoted is a fictional sample's."
      : 'No notes, names, photos, places or report text are included.',
  );
  return lines.join('\n');
}
