import { estimateCloudBytes, type EngineRequest, type EngineResult, type InferenceEngine } from '../ai/engine';
import type { DeviceAvailability, InferenceSource } from '../ai/types';
import { scriptedRespond } from './scripted';

/**
 * Demo-mode InferenceEngine: no keys, no network, deterministic.
 *
 * It follows the same location rules as Firebase AI Logic's four `InferenceMode`s, against a
 * simulated Gemini Nano (whose state the viewer can switch) and the app's connectivity:
 *   only_on_device   device, or throws a device error
 *   prefer_on_device device if ready, else cloud
 *   prefer_in_cloud  cloud if online, else device (the SDK's network-error fallback)
 *   only_in_cloud    cloud, or throws a network error
 * Everything above it (router, runner, consent, redaction, receipts, ledger) is the real app code.
 */

export interface DemoEngineOptions {
  /** Effective connectivity (real navigator state AND NOT "simulate offline"). */
  isOnline: () => boolean;
  device?: DeviceAvailability;
  /** Multiplier for simulated latency (tests use 0). */
  speed?: number;
  /** Called when the simulated device state changes (e.g. after the fake download). */
  onDeviceChange?: (d: DeviceAvailability) => void;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (ms <= 0) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });

/** Small deterministic jitter so latencies look measured, not constant. */
function jitter(seed: string, spread: number): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000 * spread;
}

function deviceError(message: string): Error {
  const e = new Error(message);
  e.name = 'NotSupportedError';
  return e;
}

/** Trouble the demo can stage for the next request, to show how Lantern handles real hardware. */
export type DemoTrouble = 'busy-cloud' | 'slow-device';

/** Seconds a staged "slow first run" takes (past the run panel's hint and Save-for-later offer). */
export const SLOW_DEVICE_MS = 20_000;

/** The error Firebase AI Logic throws for a 429 from the Gemini Developer API (same shape and text). */
export function rateLimitError(): Error {
  const e = new Error(
    'AI: Error fetching from https://firebasevertexai.googleapis.com/v1beta/projects/demo/models/gemini-3.5-flash-lite:generateContent: [429 Too Many Requests] Resource has been exhausted (e.g. check quota). (AI/fetch-error)',
  ) as Error & { code: string; customErrorData: unknown };
  e.name = 'FirebaseError';
  e.code = 'fetch-error';
  e.customErrorData = { status: 429, statusText: 'Too Many Requests', errorDetails: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '20s' }] };
  return e;
}

export class DemoEngine implements InferenceEngine {
  private device: DeviceAvailability;
  private readonly speed: number;
  private trouble = new Set<DemoTrouble>();

  /** Demo control: the next cloud request gets a 429, or the next on-device photo run is slow. */
  stage(t: DemoTrouble) {
    this.trouble.add(t);
  }
  staged(t: DemoTrouble): boolean {
    return this.trouble.has(t);
  }

  constructor(private readonly opts: DemoEngineOptions) {
    this.device = opts.device ?? 'available';
    this.speed = opts.speed ?? 1;
  }

  /** Demo control: pretend this browser has Gemini Nano ready, downloadable, or no built-in model. */
  setDevice(d: DeviceAvailability) {
    this.device = d;
    this.opts.onDeviceChange?.(d);
  }

  getDevice(): DeviceAvailability {
    return this.device;
  }

  private where(mode: EngineRequest['mode']): InferenceSource {
    const deviceReady = this.device === 'available';
    const online = this.opts.isOnline();
    switch (mode) {
      case 'only_on_device':
        if (!deviceReady) throw deviceError('On-device model is not available (simulated).');
        return 'on_device';
      case 'prefer_on_device':
        if (deviceReady) return 'on_device';
        if (!online) throw new TypeError('Failed to fetch');
        return 'in_cloud';
      case 'prefer_in_cloud':
        if (online) return 'in_cloud';
        if (deviceReady) return 'on_device';
        throw new TypeError('Failed to fetch');
      case 'only_in_cloud':
        if (!online) throw new TypeError('Failed to fetch');
        return 'in_cloud';
    }
  }

  async generate(req: EngineRequest): Promise<EngineResult> {
    let source = this.where(req.mode);
    if (source === 'in_cloud' && this.trouble.delete('busy-cloud')) {
      await sleep(500 * this.speed, req.signal);
      // Like the SDK: PREFER_IN_CLOUD falls back to the device on a fetch error when the model is ready.
      if (req.mode === 'prefer_in_cloud' && this.device === 'available') source = 'on_device';
      else throw rateLimitError();
    }
    // The scripted model can't see pixels; bundled sample photos carry a short description instead.
    const photoLines = req.images.map((img, i) => (img.hint ? `Photo ${i + 1} shows: ${img.hint}` : '')).filter(Boolean);
    const prompt = [req.text, ...photoLines].join('\n');
    // Run 112: the cloud side's own prompt (a Spanish note's English); the simulated device never gets it.
    const text = scriptedRespond(source === 'in_cloud' && req.cloud ? req.cloud.system : req.system, prompt);

    const onDevice = source === 'on_device';
    const base = req.task === 'extract' ? 260 : req.task === 'sitrep' ? 500 : onDevice ? 850 + 180 * req.images.length : 1150 + 120 * req.images.length;
    const slow = onDevice && req.task !== 'extract' && this.trouble.delete('slow-device');
    const latency = slow ? (this.speed === 0 ? 0 : SLOW_DEVICE_MS) : (base + jitter(req.text, onDevice ? 260 : 520)) * this.speed;

    if (req.onText) {
      await sleep(latency * 0.4, req.signal);
      const size = onDevice ? 18 : 42;
      const chunks = text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [''];
      let soFar = '';
      for (const c of chunks) {
        await sleep((onDevice ? 34 : 46) * this.speed, req.signal);
        soFar += c;
        req.onText(soFar);
      }
    } else {
      await sleep(latency, req.signal);
    }
    return { text, source, cloudBytes: onDevice ? 0 : estimateCloudBytes(req) };
  }

  async deviceAvailability(): Promise<DeviceAvailability> {
    return this.device;
  }

  /** Simulates Chrome downloading Gemini Nano after the click. */
  async initializeDevice(onProgress: (fraction: number) => void): Promise<void> {
    if (this.device === 'available') return onProgress(1);
    if (this.device !== 'downloadable' && this.device !== 'downloading') throw deviceError('This browser has no built-in model (simulated).');
    this.setDevice('downloading');
    for (const p of [0, 0.08, 0.21, 0.37, 0.52, 0.68, 0.81, 0.93, 1]) {
      onProgress(p);
      await sleep(320 * this.speed);
    }
    this.setDevice('available');
  }
}
