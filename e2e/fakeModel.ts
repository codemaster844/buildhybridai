/**
 * Scripted stand-in for model output in the e2e harness (both the simulated on-device model and the
 * intercepted cloud endpoint). It is the same deterministic model the static demo build uses
 * (src/demo/scripted.ts), so screenshots are reproducible. Real Gemini Nano / Gemini output will
 * differ. Kept free of Node/Playwright imports so unit tests can check it against the app's parsers.
 */
import { SAMPLE_NOTES, scriptedRespond } from '../src/demo/scripted';

/** Scripted model: same function powers the fake on-device model and the fake cloud endpoint. */
export const fakeRespond = scriptedRespond;

export const NOTES = SAMPLE_NOTES;

/** An off-script answer from the simulated Gemini Nano, for prompts whose system prompt contains `when`. */
export interface FakeReply {
  when: string;
  text?: string;
  fail?: string;
}

/**
 * Ways the video recorder's harness takes can make the simulated Gemini Nano go off script, to check
 * that each filmed scene degrades (the take notes it and goes on) instead of stopping. The `when`
 * strings are the starts of the app's system prompts (src/ai/tasks.ts); a unit test checks them, and
 * that each answer fails or parses the way its name says, against the app's own parsers.
 */
export const OFF_SCRIPT = {
  /** The live extraction answers in prose: no JSON, so no chips and no redaction count. */
  'extract-fail': [{ when: 'Extract facts from', text: "I'm sorry, I can't help with extracting personal information." }],
  /** Every damage assessment (this device's and the team laptop's) answers in prose. */
  'triage-invalid': [{ when: 'You are Lantern, a damage assessment assistant', text: "Sorry, I can't assess this structure from the information given." }],
  /** Every damage assessment call fails: the model rejects, as Chrome's does when it crashes. */
  'triage-error': [{ when: 'You are Lantern, a damage assessment assistant', fail: 'Other generic failures occurred.' }],
  /** A valid answer, but a different level than the script's, with low confidence. */
  'triage-low': [
    {
      when: 'You are Lantern, a damage assessment assistant',
      text: JSON.stringify({
        damageLevel: 'minor',
        structureType: 'single_family',
        hazards: [],
        needs: [],
        waterLineInches: 0,
        occupants: -1,
        summary: 'Some damage visible; hard to judge from this.',
        confidence: 'low',
        personalNames: [],
      }),
    },
  ],
} satisfies Record<string, FakeReply[]>;

export type OffScript = keyof typeof OFF_SCRIPT;

/**
 * Simulated Chrome Prompt API (`window.LanguageModel`, i.e. Gemini Nano). Serialized into the page
 * by Playwright's addInitScript, so it must be self-contained (no closures over module scope).
 */
export function installFakePromptApi({ device, latency, respondSrc, refuseFirstCreate }: { device: string; latency: number; respondSrc: string; refuseFirstCreate?: string }): void {
  const respond = new Function(`return (${respondSrc})`)() as (s: string, u: string) => string;
  // `latency` and `replies` can be changed from the page while it runs (the video recorder's tests of
  // a slow or off-script model). The first reply whose `when` is in the system prompt answers instead
  // of the script: `text` as the model's output, or `fail` as an error the model call rejects with.
  // `refuseNextCreate`: the next create() rejects at once with this message (a NotAllowedError), as
  // Chromium's does without user activation. Tests can't click without it: Playwright's evaluate runs
  // with a user gesture, so the activation check below never refuses once a test has evaluated.
  // `creates`: how many times create() was called (refused ones included).
  const state: { availability: string; latency?: number; replies?: FakeReply[]; refuseNextCreate?: string; creates: number } = { availability: device, refuseNextCreate: refuseFirstCreate, creates: 0 };
  (window as unknown as Record<string, unknown>).__lanternE2E = state;
  if (device === 'unsupported') {
    // A browser with no built-in AI: newer Chromium builds (1255 on macOS) ship the real Prompt API, so take it away.
    try {
      delete (window as unknown as Record<string, unknown>).LanguageModel;
    } catch {
      /* not configurable: shadowed below */
    }
    if ('LanguageModel' in window) Object.defineProperty(window, 'LanguageModel', { value: undefined, configurable: true, writable: true });
    return;
  }
  const textOf = (msgs: unknown): string => {
    const out: string[] = [];
    for (const m of (msgs as { content: { type: string; value: unknown }[] }[]) ?? [])
      for (const c of m.content ?? []) if (c.type === 'text') out.push(String(c.value));
    return out.join('\n');
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  (window as unknown as Record<string, unknown>).LanguageModel = {
    async availability() {
      return state.availability;
    },
    async params() {
      return { defaultTopK: 3, maxTopK: 8, defaultTemperature: 1, maxTemperature: 2 };
    },
    async create(options: { initialPrompts?: unknown; monitor?: (m: unknown) => void } = {}) {
      // Like Chrome (Chromium language_model_create_client.cc): starting a download needs user
      // activation while the model is "downloadable"; following one that is "downloading" doesn't.
      state.creates++;
      if (state.refuseNextCreate !== undefined) {
        const e = new Error(state.refuseNextCreate);
        e.name = 'NotAllowedError';
        state.refuseNextCreate = undefined;
        throw e;
      }
      const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
      if (state.availability === 'downloadable' && activation && !activation.hasBeenActive) {
        const e = new Error('Requires a user gesture when availability is "downloading" or "downloadable".');
        e.name = 'NotAllowedError';
        throw e;
      }
      if (state.availability !== 'available') {
        const listeners: ((e: { loaded: number }) => void)[] = [];
        options.monitor?.({ addEventListener: (_: string, l: (e: { loaded: number }) => void) => listeners.push(l), removeEventListener() {} });
        const resumed = state.availability === 'downloading';
        state.availability = 'downloading';
        for (const p of resumed ? [0.4, 0.55, 0.7, 0.85, 1] : [0, 0.15, 0.35, 0.6, 0.85, 1]) {
          listeners.forEach((l) => l({ loaded: p }));
          await wait(resumed ? 700 : 250);
        }
        state.availability = 'available';
      }
      const system = textOf(options.initialPrompts);
      const answer = (input: unknown) => {
        const r = state.replies?.find((x) => system.includes(x.when));
        if (r?.fail !== undefined) throw new DOMException(r.fail, 'UnknownError');
        return r?.text ?? respond(system, textOf(input));
      };
      // destroy() rejects a prompt still running and errors a stream still going, with an
      // AbortError: what MDN and the Prompt API explainer say Chrome does (a web search's summary of
      // them; the pages can't be read from the build box). The SDK destroys a model's previous
      // session each time it makes a new one.
      let destroyed = false;
      const stops = new Set<(e: unknown) => void>();
      const destroyedError = () => new DOMException('The model execution session has been destroyed.', 'AbortError');
      const live = <T,>(work: Promise<T>): Promise<T> =>
        destroyed
          ? Promise.reject(destroyedError())
          : new Promise<T>((resolve, reject) => {
              stops.add(reject);
              work.then(resolve, reject).finally(() => stops.delete(reject));
            });
      return {
        prompt(input: unknown) {
          return live(wait(state.latency ?? latency).then(() => answer(input)));
        },
        promptStreaming(input: unknown) {
          let stop: ((e: unknown) => void) | undefined;
          return new ReadableStream<string>({
            async start(controller) {
              const gone = new Promise<never>((_, reject) => {
                stop = reject;
                stops.add(reject);
              });
              gone.catch((e) => {
                try {
                  controller.error(e);
                } catch {
                  /* already closed */
                }
              });
              if (destroyed) return controller.error(destroyedError());
              // A latency set from the page slows the stream's start too (the default one doesn't).
              if (state.latency) await wait(state.latency);
              let text: string;
              try {
                text = answer(input);
              } catch (e) {
                controller.error(e);
                return;
              }
              for (const c of text.match(/[\s\S]{1,24}/g) ?? ['']) {
                await wait(40);
                if (destroyed) return;
                controller.enqueue(c);
              }
              if (stop) stops.delete(stop);
              controller.close();
            },
          });
        },
        destroy() {
          destroyed = true;
          for (const stop of [...stops]) stop(destroyedError());
          stops.clear();
        },
      };
    },
  };
}
