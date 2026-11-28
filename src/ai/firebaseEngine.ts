import { getGenerativeModel, type AI, type GenerativeModel, type HybridParams, type Part } from 'firebase/ai';
import { estimateCloudBytes, type EngineRequest, type EngineResult, type InferenceEngine } from './engine';
import { probeDevice, textLanguages } from './device';
import { TRIAGE } from './tasks';
import type { DeviceAvailability, InferenceSource, NoteLanguage } from './types';

const TEXT_EN = { type: 'text' as const, languages: ['en'] };

/**
 * Build Firebase AI Logic hybrid params for a request.
 *
 * Notes from reading the SDK source (firebase 13.3 / @firebase/ai 3.1):
 *  - On-device ignores `systemInstruction`; the system prompt goes in `initialPrompts`.
 *  - On-device structured output comes from `promptOptions.responseConstraint`, which is fixed per
 *    model instance — hence one cached model per (task, mode, cloud model).
 *  - The same JSON Schema drives the cloud via `responseJsonSchema`.
 */
export function hybridParamsFor(req: Pick<EngineRequest, 'task' | 'mode' | 'system' | 'schema' | 'cloud' | 'cloudModel' | 'inputLanguage'>): HybridParams {
  const usesImages = req.task === 'triage' || req.task === 'secondOpinion';
  // Must match the device probe (probeDevice): the SDK decides on-device vs cloud by calling
  // LanguageModel.availability(createOptions), so a language the device lacks means cloud.
  const textIn = { type: 'text' as const, languages: textLanguages(req.inputLanguage) };
  const cloud = req.cloud ?? req;
  return {
    mode: req.mode,
    onDeviceParams: {
      createOptions: {
        expectedInputs: usesImages ? [textIn, { type: 'image' }] : [textIn],
        expectedOutputs: [TEXT_EN],
        initialPrompts: [{ role: 'system', content: [{ type: 'text', value: req.system }] }],
      },
      promptOptions: req.schema ? { responseConstraint: req.schema } : undefined,
    },
    inCloudParams: {
      model: req.cloudModel,
      systemInstruction: cloud.system,
      // No maxOutputTokens: Gemini 3.x thinking tokens count against it and could truncate JSON.
      generationConfig: cloud.schema ? { responseMimeType: 'application/json', responseJsonSchema: cloud.schema } : {},
    },
  };
}

export function toParts(req: Pick<EngineRequest, 'text' | 'images'>): Part[] {
  const parts: Part[] = [];
  for (const img of req.images) parts.push({ type: 'inlineData', inlineData: { mimeType: img.mimeType, data: img.base64 } });
  parts.push({ type: 'text', text: req.text });
  return parts;
}

/** Waits for `before`, or rejects when the signal aborts first. */
function untilFree(before: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return before;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason ?? new DOMException('Stopped.', 'AbortError'));
    signal.addEventListener('abort', stop, { once: true });
    void before.then(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    });
  });
}

export class FirebaseEngine implements InferenceEngine {
  private models = new Map<string, GenerativeModel>();
  /**
   * One call at a time on each cached model that can run on the device. The SDK's Chrome adapter
   * keeps one session per model and destroys the one before whenever it makes a new one
   * (`ChromeAdapterImpl.createSession`, read in node_modules), and destroying a session stops a
   * prompt still running on it (an AbortError, per a web search's summary of MDN and the Prompt
   * API explainer). So a second call on the same model, such as a new Assess while a saved report
   * is assessed in the background, would stop the first. Other models (another task, mode or note
   * language) don't wait on each other, and cloud-only calls never touch the device.
   */
  private lanes = new Map<string, Promise<void>>();

  private keyOf(req: Pick<EngineRequest, 'task' | 'variant' | 'mode' | 'cloudModel' | 'inputLanguage'>): string {
    return `${req.task}${req.variant ? `:${req.variant}` : ''}|${req.mode}|${req.cloudModel}|${req.inputLanguage ?? 'en'}`;
  }

  /** Waits for the model's earlier call; resolves to this call's release. */
  private async takeLane(key: string, signal?: AbortSignal): Promise<() => void> {
    const before = this.lanes.get(key) ?? Promise.resolve();
    let free!: () => void;
    const mine = new Promise<void>((r) => (free = r));
    const tail = before.then(() => mine);
    this.lanes.set(key, tail);
    void tail.then(() => {
      if (this.lanes.get(key) === tail) this.lanes.delete(key);
    });
    let freed = false;
    const release = () => {
      if (freed) return;
      freed = true;
      signal?.removeEventListener('abort', release);
      free();
    };
    // The runner gave up (its watchdog, or the volunteer's stop): the next call may start, whether or
    // not this one ever settles (the SDK can't pass a stop to Chrome's model, so a hung run might not).
    signal?.addEventListener('abort', release, { once: true });
    if (signal?.aborted) {
      release();
      throw signal.reason ?? new DOMException('Stopped.', 'AbortError');
    }
    try {
      await untilFree(before, signal);
    } catch (e) {
      release(); // stopped while waiting: leaves without calling the model
      throw e;
    }
    return release;
  }

  constructor(
    private readonly ai: AI,
    private readonly defaultCloudModel: () => string,
  ) {}

  private model(req: Pick<EngineRequest, 'task' | 'variant' | 'mode' | 'system' | 'schema' | 'cloud' | 'cloudModel' | 'inputLanguage'>): GenerativeModel {
    const key = this.keyOf(req);
    let m = this.models.get(key);
    if (!m) {
      m = getGenerativeModel(this.ai, hybridParamsFor(req));
      this.models.set(key, m);
    }
    return m;
  }

  async generate(req: EngineRequest): Promise<EngineResult> {
    const release = req.mode === 'only_in_cloud' ? undefined : await this.takeLane(this.keyOf(req), req.signal);
    try {
      req.onStarted?.();
      return await this.run(req);
    } finally {
      release?.(); // after the whole call, a streamed reply's last piece included
    }
  }

  private async run(req: EngineRequest): Promise<EngineResult> {
    const model = this.model(req);
    const parts = toParts(req);
    // Firebase AI Logic applies these to the cloud request only; the runner watches the device leg.
    const options = req.signal || req.timeoutMs ? { ...(req.signal ? { signal: req.signal } : {}), ...(req.timeoutMs ? { timeout: req.timeoutMs } : {}) } : undefined;
    let text = '';
    let source: InferenceSource | undefined;

    if (req.onText) {
      const result = await model.generateContentStream(parts, options);
      // The stream's error is thrown below; the SDK's aggregate promise rejects with it too, and
      // nothing awaits that one if the stream breaks first.
      result.response.catch(() => {});
      for await (const chunk of result.stream) {
        source = chunk.inferenceSource ?? source;
        text += chunk.text();
        req.onText(text);
      }
      const final = await result.response;
      source = final.inferenceSource ?? source;
    } else {
      const result = await model.generateContent(parts, options);
      text = result.response.text();
      source = result.response.inferenceSource;
    }
    // The SDK always sets inferenceSource in hybrid mode; default defensively to cloud (never under-report).
    const where: InferenceSource = source ?? 'in_cloud';
    return { text, source: where, cloudBytes: where === 'in_cloud' ? estimateCloudBytes(req) : 0 };
  }

  deviceAvailability(lang: NoteLanguage = 'en'): Promise<DeviceAvailability> {
    return probeDevice(globalThis, lang);
  }

  /**
   * Downloads/initializes Gemini Nano through the SDK. Must run inside a user gesture.
   * Uses the triage model (text + image inputs) so the multimodal capability is prepared.
   */
  async initializeDevice(onProgress: (fraction: number) => void): Promise<void> {
    const model = this.model({
      task: 'triage',
      mode: 'prefer_on_device',
      system: TRIAGE.system,
      schema: TRIAGE.schema,
      cloudModel: this.defaultCloudModel(),
    });
    await model.initializeDeviceModel(onProgress);
    // Firebase AI Logic (3.1.0) loses a refusal that comes at once: it starts Chrome's create()
    // without waiting, and that promise's own .finally clears the download before
    // initializeDeviceModel awaits it, so the call resolves and the error goes unhandled (seen
    // through the real SDK with a create() that rejects in the same tick). Lantern then took the
    // download as done: a Download button that did nothing and said nothing, and a follow of
    // Chrome's own download that started again on every check. Chrome's reason can't be recovered
    // here, so a call that resolves with the model still to download is reported as a refusal to
    // start, and one that resolves while Chrome is still downloading as a refusal to follow (Chrome
    // is downloading; Lantern just can't watch it), whatever Chrome's timing. A later refusal still
    // arrives as Chrome's own.
    const after = await this.deviceAvailability();
    if (after === 'downloadable')
      throw new DOMException("Chrome didn't start the download: initializeDeviceModel resolved with the model downloadable.", 'DownloadNotStartedError');
    if (after === 'downloading')
      throw new DOMException("Chrome didn't let Lantern follow its download: initializeDeviceModel resolved with the model downloading.", 'DownloadNotFollowedError');
  }
}
