import type { DeviceAvailability, HybridMode, InferenceSource, NoteLanguage, TaskKind } from './types';

export interface ImageInput {
  mimeType: 'image/jpeg' | 'image/png';
  /** Base64 without the data: prefix. */
  base64: string;
  /**
   * What a bundled sample photo shows. Read only by the scripted demo engine (which cannot see
   * pixels); FirebaseEngine never sends it.
   */
  hint?: string;
}

/** A single inference request, independent of where it runs. */
export interface EngineRequest {
  task: TaskKind;
  /** A second prompt for the same task (the trapped check): its own model, and its own session on the device. */
  variant?: string;
  mode: HybridMode;
  /** System prompt. Sent as `systemInstruction` in the cloud and as an initial system prompt on-device. */
  system: string;
  /** JSON Schema for structured output, or undefined for free text. */
  schema?: Record<string, unknown>;
  /** Run 112: the cloud side's own system and schema (a Spanish note's English); the device side never gets it. */
  cloud?: { system: string; schema?: Record<string, unknown> };
  text: string;
  images: ImageInput[];
  cloudModel: string;
  /** Language of the volunteer's text ('es' adds Spanish to the on-device expected inputs). */
  inputLanguage?: NoteLanguage;
  /** When set, the engine streams and calls this with the accumulated text. */
  onText?: (soFar: string) => void;
  signal?: AbortSignal;
  /** Cloud only: give up waiting for the server after this long (Firebase AI Logic `timeout`). */
  timeoutMs?: number;
  /** Called when the call starts, after waiting for an earlier call on the same on-device model. */
  onStarted?: () => void;
}

export interface EngineResult {
  text: string;
  /** Where the SDK says the request actually ran. */
  source: InferenceSource;
  /** Approximate bytes of request payload that left the device (0 if on-device). */
  cloudBytes: number;
}

/**
 * The only boundary between Lantern and an inference backend.
 * Production: FirebaseEngine (Firebase AI Logic hybrid). Tests: scripted fakes.
 */
export interface InferenceEngine {
  generate(req: EngineRequest): Promise<EngineResult>;
  /** On-device availability for requests whose text is in `lang` (default English). */
  deviceAvailability(lang?: NoteLanguage): Promise<DeviceAvailability>;
  /** Must be called from a user gesture (click). Resolves when the model is ready. */
  initializeDevice(onProgress: (fraction: number) => void): Promise<void>;
}

/*
 * The JSON body Firebase AI Logic (firebase 13.3.0) sends to Gemini, read from the real SDK's
 * request in tests/integration/firebaseEngine.test.ts:
 *   {"generationConfig":{…},"safetySettings":[],"systemInstruction":{"role":"system","parts":[{"text":…}]},
 *    "contents":[{"role":"user","parts":[{"inlineData":{"mimeType":…,"data":…}},…,{"text":…}]}]}
 * These are its fixed parts; the instructions, the text and the schema are counted as serialized.
 */
const BODY_BYTES = 150;
/** `"responseMimeType":"application/json","responseJsonSchema":` before the schema itself. */
const SCHEMA_BYTES = 59;
/** `{"inlineData":{"mimeType":"","data":""}},` around each photo's type and base64. */
const PHOTO_BYTES = 41;

/**
 * Bytes of the cloud request body for this request (for the privacy ledger and the SITREP
 * preview): the instructions, the text, the photos and the output schema, as the SDK serializes
 * them, with the JSON around them. The body only, not HTTP headers or the App Check token. The
 * integration test holds it to the byte against the body the real SDK sends, for every task, with
 * and without photos, streamed or not; an SDK update that changes the body fails that test.
 */
export function estimateCloudBytes(req: Pick<EngineRequest, 'system' | 'text' | 'images' | 'schema' | 'cloud'>): number {
  const enc = new TextEncoder();
  const json = (v: unknown) => enc.encode(JSON.stringify(v)).length;
  const side = req.cloud ?? req;
  let n = BODY_BYTES + json(side.system) + json(req.text);
  if (side.schema) n += SCHEMA_BYTES + json(side.schema);
  for (const img of req.images) n += PHOTO_BYTES + img.mimeType.length + img.base64.length;
  return n;
}
