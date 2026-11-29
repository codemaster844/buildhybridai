import { signal } from '@preact/signals';
import type { NoteLanguage } from '../ai/types';

/**
 * Voice notes: Chrome's on-device speech recognition (Web Speech API with `processLocally`) turns
 * speech into note text with no signal, and Gemini Nano reads the note as it would a typed one.
 * Only the on-device recognizer is used, never the browser's cloud one: where Chrome can't
 * recognize a language on the device, there is no Speak button for it.
 */
export type VoicePack = 'unsupported' | 'unavailable' | 'downloadable' | 'downloading' | 'available';

export type VoiceError = 'blocked' | 'no-mic' | 'nothing-heard' | 'failed';

const LOCALE: Record<NoteLanguage, string> = { en: 'en-US', es: 'es-US' };

interface Alternative {
  transcript: string;
}
interface Result {
  readonly isFinal: boolean;
  readonly length: number;
  [i: number]: Alternative;
}
interface ResultEvent extends Event {
  readonly resultIndex: number;
  readonly results: { readonly length: number; [i: number]: Result };
}
interface ErrorEvent extends Event {
  readonly error: string;
}
interface Recognizer extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally: boolean;
  start(track?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
}
interface RecognizerClass {
  new (): Recognizer;
  available(o: { langs: string[]; processLocally: boolean }): Promise<string>;
  install(o: { langs: string[]; processLocally: boolean }): Promise<boolean>;
}

/** The unprefixed constructor only: `webkitSpeechRecognition` has no on-device mode and sends audio to a server. */
function api(g: unknown = globalThis): RecognizerClass | undefined {
  // Plain Chromium 159 crashes the tab on `SpeechRecognition.available({ processLocally: true })`; Google Chrome
  // ships the on-device recognizer and answers. So only Google Chrome is asked.
  const brands = (g as { navigator?: { userAgentData?: { brands?: { brand: string }[] } } }).navigator?.userAgentData?.brands ?? [];
  if (!brands.some((b) => b.brand === 'Google Chrome')) return undefined;
  const SR = (g as { SpeechRecognition?: RecognizerClass }).SpeechRecognition;
  return SR && typeof SR.available === 'function' && typeof SR.install === 'function' && 'processLocally' in SR.prototype ? SR : undefined;
}

export const voicePacks = signal<Partial<Record<NoteLanguage, VoicePack>>>({});

const setPack = (lang: NoteLanguage, pack: VoicePack) => (voicePacks.value = { ...voicePacks.value, [lang]: pack });

async function probe(lang: NoteLanguage): Promise<VoicePack> {
  const SR = api();
  if (!SR) return 'unsupported';
  try {
    const a = await SR.available({ langs: [LOCALE[lang]], processLocally: true });
    return a === 'available' || a === 'downloadable' || a === 'downloading' ? a : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

const installing = new Set<NoteLanguage>();

export async function checkVoice(lang: NoteLanguage): Promise<VoicePack> {
  const pack = await probe(lang);
  if (!installing.has(lang)) setPack(lang, pack);
  return pack;
}

/** Downloads Chrome's speech pack for each language, once, while there is signal. True when every one is in. */
export async function getVoicePacks(langs: NoteLanguage[]): Promise<boolean> {
  const SR = api();
  if (!SR) return false;
  for (const l of langs) installing.add(l), setPack(l, 'downloading');
  let ok = false;
  try {
    ok = await SR.install({ langs: langs.map((l) => LOCALE[l]), processLocally: true });
  } catch {
    ok = false;
  }
  for (const l of langs) installing.delete(l);
  const packs = await Promise.all(langs.map(checkVoice));
  return ok && packs.every((p) => p === 'available');
}

export interface Listening {
  /** Stops listening; the words heard so far still arrive as final text before `onEnd`. */
  stop(): void;
  /** Stops at once and drops anything not yet final (leaving the Field view). */
  abort(): void;
}

export function listen(
  lang: NoteLanguage,
  on: { onFinal: (text: string) => void; onInterim: (text: string) => void; onEnd: (error?: VoiceError) => void },
): Listening | undefined {
  const SR = api();
  if (!SR) return undefined;
  const r = new SR();
  r.lang = LOCALE[lang];
  r.processLocally = true;
  r.continuous = true;
  r.interimResults = true;
  let error: VoiceError | undefined;
  let stream: MediaStream | undefined;
  let phase: 'opening' | 'started' | 'over' = 'opening';
  const release = () => stream?.getTracks().forEach((t) => t.stop());
  const finish = (e?: VoiceError) => {
    if (phase === 'over') return;
    phase = 'over';
    release();
    on.onInterim('');
    on.onEnd(e);
  };
  r.addEventListener('result', (e) => {
    const { resultIndex, results } = e as ResultEvent;
    let interim = '';
    for (let i = resultIndex; i < results.length; i++) {
      const text = results[i][0]?.transcript.trim() ?? '';
      if (!text) continue;
      if (results[i].isFinal) on.onFinal(text);
      else interim += (interim ? ' ' : '') + text;
    }
    on.onInterim(interim);
  });
  r.addEventListener('error', (e) => {
    const code = (e as ErrorEvent).error;
    if (code === 'aborted') return;
    error =
      code === 'not-allowed' || code === 'service-not-allowed'
        ? 'blocked'
        : code === 'audio-capture'
          ? 'no-mic'
          : code === 'no-speech'
            ? 'nothing-heard'
            : 'failed';
    if (code === 'language-not-supported') void checkVoice(lang);
  });
  r.addEventListener('end', () => finish(error));
  // The microphone comes from getUserMedia and its track goes to the recognizer (Chrome 135+): the site's
  // usual permission prompt, and the mic released the moment listening ends. Chrome's own capture failed
  // with audio-capture where getUserMedia worked (Chrome 158, macOS).
  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      return finish(e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'blocked' : 'no-mic');
    }
    // Stopped while the permission prompt was up: nothing to hear, so the mic goes straight back.
    if (phase !== 'opening') return void stream.getTracks().forEach((t) => t.stop());
    try {
      r.start(stream.getAudioTracks()[0]);
      phase = 'started';
    } catch {
      finish('failed');
    }
  })();
  const end = (how: 'stop' | 'abort') => {
    if (phase === 'started') r[how]();
    else finish();
  };
  return { stop: () => end('stop'), abort: () => end('abort') };
}

/** Spoken text added after what the volunteer has already written: a space between, a capital to start a sentence. */
export function appendSpoken(note: string, spoken: string): string {
  const text = spoken.trim();
  if (!text) return note;
  const before = note.replace(/\s+$/, '');
  const sentence = !before || /[.!?]$/.test(before);
  const words = sentence ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  return before ? `${before} ${words}` : words;
}
