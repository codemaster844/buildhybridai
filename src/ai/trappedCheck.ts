import type { ImageInput, InferenceEngine } from './engine';
import { TRAPPED_CHECK, trappedCheckText } from './tasks';
import type { NoteLanguage, Receipt } from './types';

export type TrappedCheck = NonNullable<Receipt['trappedCheck']>;

/** Each ask normally takes 1 to 3 s on the device. */
export const TRAPPED_CHECK_TIMEOUT_MS = 20_000;

/**
 * Gemini Nano, reading photos and a note in one assessment, says "trapped" too often: Nov 28, for an
 * older woman on oxygen who spoke at her door, 3 runs in 8 (and someone trapped is always ranked
 * Critical). Asked that one question on its own, with the same photo, it was right 52 times in 52
 * (4 notes nobody was trapped in and 9 rescues, in English and Spanish, 4 runs each). So when an
 * on-device assessment says trapped, the device is asked again, twice if need be, and the tag goes
 * only when both answers say nobody is trapped. Any failure keeps it: a missed rescue is the worst
 * mistake Lantern could make, a rescue that wasn't one the least.
 */
export async function checkTrapped(
  engine: InferenceEngine,
  input: { note: string; images: ImageInput[]; cloudModel: string; inputLanguage?: NoteLanguage; signal?: AbortSignal },
  opts: { timeoutMs?: number; now?: () => number } = {},
): Promise<TrappedCheck> {
  const now = opts.now ?? (() => performance.now());
  const t0 = now();
  const done = (kept: boolean, asks: number): TrappedCheck => ({ kept, asks, ms: Math.round(now() - t0) });
  for (let asks = 1; asks <= 2; asks++) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(new Error('No answer to the trapped check')), opts.timeoutMs ?? TRAPPED_CHECK_TIMEOUT_MS);
    const cancel = () => stop.abort(input.signal?.reason);
    input.signal?.addEventListener('abort', cancel, { once: true });
    try {
      if (input.signal?.aborted) return done(true, asks);
      const answer = await Promise.race([
        engine.generate({
          task: 'triage',
          variant: 'trapped-check',
          mode: 'only_on_device',
          system: TRAPPED_CHECK.system,
          schema: TRAPPED_CHECK.schema,
          text: trappedCheckText(input.note),
          images: input.images,
          cloudModel: input.cloudModel,
          inputLanguage: input.inputLanguage,
          signal: stop.signal,
        }),
        new Promise<never>((_, reject) => stop.signal.addEventListener('abort', () => reject(stop.signal.reason), { once: true })),
      ]);
      if (answer.source !== 'on_device' || TRAPPED_CHECK.parse(answer.text)) return done(true, asks);
    } catch {
      return done(true, asks);
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', cancel);
    }
  }
  return done(false, 2);
}
