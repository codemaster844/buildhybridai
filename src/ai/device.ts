import type { DeviceAvailability, NoteLanguage } from './types';

/**
 * Read-only probe of Chrome's built-in model state (Prompt API `LanguageModel.availability`).
 * This performs no inference — it only tells the UI what the hybrid router can expect.
 * Inference itself always goes through Firebase AI Logic.
 */

/** Text input languages to declare: prompts are English; Spanish notes add 'es'. */
export function textLanguages(lang: NoteLanguage = 'en'): string[] {
  return lang === 'es' ? ['en', 'es'] : ['en'];
}

/** Must match what requests declare (the SDK checks availability with the request's createOptions). */
export function deviceProbeOptions(lang: NoteLanguage = 'en') {
  return {
    expectedInputs: [{ type: 'text', languages: textLanguages(lang) }, { type: 'image' }],
    expectedOutputs: [{ type: 'text', languages: ['en'] }],
  };
}

export const DEVICE_PROBE_OPTIONS = deviceProbeOptions('en');

interface LanguageModelStatic {
  availability?: (options?: unknown) => Promise<string>;
}

export function hasPromptApi(g: unknown = globalThis): boolean {
  const lm = (g as { LanguageModel?: LanguageModelStatic }).LanguageModel;
  return !!lm && typeof lm.availability === 'function';
}

export function normalizeAvailability(raw: string | undefined): DeviceAvailability {
  switch (raw) {
    case 'available':
    case 'readily': // early Chrome builds
      return 'available';
    case 'downloadable':
    case 'after-download':
      return 'downloadable';
    case 'downloading':
      return 'downloading';
    default:
      return 'unavailable';
  }
}

export async function probeDevice(g: unknown = globalThis, lang: NoteLanguage = 'en'): Promise<DeviceAvailability> {
  const lm = (g as { LanguageModel?: LanguageModelStatic }).LanguageModel;
  if (!lm || typeof lm.availability !== 'function') return 'unsupported';
  try {
    return normalizeAvailability(await lm.availability(deviceProbeOptions(lang)));
  } catch {
    return 'unavailable';
  }
}

/** Human help text for each state, used in the Hybrid panel. */
export function deviceHelp(d: DeviceAvailability): string {
  switch (d) {
    case 'available':
      return 'Gemini Nano is ready. Triage and live extraction run on this device, even offline.';
    case 'downloading':
      return 'Chrome is downloading Gemini Nano. Until it finishes, Lantern uses the cloud (with your photo consent) or saves work for later.';
    case 'downloadable':
      return 'Gemini Nano can run on this device. Download it once (a few GB) to work offline and keep photos local.';
    case 'unavailable':
      return "This device or Chrome profile can't run Gemini Nano (hardware, storage or settings). Lantern uses the cloud instead.";
    case 'unsupported':
      // Run 60: under its title (*No built-in model in this browser*), so it doesn't say that again.
      return 'Use desktop Chrome 148 or later for on-device AI; everything else still works via the cloud.';
  }
}
