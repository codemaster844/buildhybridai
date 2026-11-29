import { useEffect, useRef, useState } from 'preact/hooks';
import type { NoteLanguage } from '../ai/types';
import { L } from '../i18n';
import { Icon } from './icons';
import { Spinner } from './parts';
import { isDefined } from './sdk/load';
import { checkVoice, getVoicePacks, listen, voicePacks, type Listening, type VoiceError, type VoicePack } from './voice';

export interface VoiceNote {
  pack: VoicePack | undefined;
  listening: boolean;
  interim: string;
  error: VoiceError | 'download' | null;
  start: () => void;
  stop: () => void;
  get: () => Promise<void>;
}

/** Speech for the field note: final words go to `onFinal`; leaving the Field view or switching language ends it. */
export function useVoiceNote(lang: NoteLanguage, onFinal: (text: string) => void): VoiceNote {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<VoiceNote['error']>(null);
  const session = useRef<Listening>();
  const final = useRef(onFinal);
  final.current = onFinal;

  useEffect(() => {
    void checkVoice(lang);
    return () => session.current?.abort();
  }, [lang]);

  const start = () => {
    if (session.current) return;
    setError(null);
    const s = listen(lang, {
      onFinal: (text) => final.current(text),
      onInterim: setInterim,
      onEnd: (e) => {
        session.current = undefined;
        setListening(false);
        if (e) setError(e);
      },
    });
    if (!s) return setError('failed');
    session.current = s;
    setListening(true);
  };
  const stop = () => session.current?.stop();
  const get = async () => {
    setError(null);
    if (!(await getVoicePacks([lang]))) setError('download');
  };
  return { pack: voicePacks.value[lang], listening, interim, error, start, stop, get };
}

const ERRORS: Record<NonNullable<VoiceNote['error']>, () => string> = {
  blocked: () => L('The microphone is blocked for this site. Allow it in Chrome’s site settings, or type the note.', 'El micrófono está bloqueado para este sitio. Permítalo en la configuración de Chrome, o escriba la nota.'),
  'no-mic': () => L('No microphone found. Type the note instead.', 'No se encontró un micrófono. Escriba la nota.'),
  'nothing-heard': () => L('Didn’t catch anything. Press Speak and try again.', 'No se oyó nada. Pulse Hablar e inténtelo de nuevo.'),
  failed: () => L('Voice notes stopped. Press Speak to try again, or type the note.', 'La nota de voz se detuvo. Pulse Hablar para reintentar, o escriba la nota.'),
  download: () => L('The speech pack didn’t download. Try again where there’s signal.', 'El paquete de voz no se descargó. Inténtelo de nuevo donde haya señal.'),
};

/** Speak, beside the note language: a toggle that stays pressed while Chrome listens on this device. */
export function SpeakButton({ voice, busy }: { voice: VoiceNote; busy: boolean }) {
  if (voice.pack === 'downloadable' || voice.pack === 'downloading')
    return (
      <ui-button disabled={voice.pack === 'downloading'}>
        <button type="button" class="chip-btn speak" disabled={voice.pack === 'downloading'} onClick={() => void voice.get()} aria-describedby="speak-hint">
          {voice.pack === 'downloading' ? <Spinner /> : <Icon name="mic" size={15} />}
          {voice.pack === 'downloading' ? L('Getting voice notes…', 'Descargando voz…') : L('Get voice notes', 'Activar voz')}
        </button>
      </ui-button>
    );
  if (voice.pack !== 'available') return null;
  const toggle = () => (voice.listening ? voice.stop() : voice.start());
  return (
    <ui-toggle
      pressed={voice.listening}
      disabled={busy}
      data-agent-confirm={L('Turns on this device’s microphone', 'Enciende el micrófono de este dispositivo')}
      onpressedchange={(e) => {
        e.preventDefault();
        toggle();
      }}
    >
      <button type="button" class="chip-btn speak" aria-describedby="speak-hint" disabled={busy} onClick={() => !isDefined('ui-toggle') && toggle()} aria-pressed={isDefined('ui-toggle') ? undefined : voice.listening}>
        <Icon name="mic" size={15} />
        {L('Speak', 'Hablar')}
      </button>
    </ui-toggle>
  );
}

/** Under the note: what Chrome is hearing, that it stays on the device, and what went wrong. */
export function VoiceLine({ voice }: { voice: VoiceNote }) {
  return (
    <>
      <p id="speak-hint" class={`field__hint muted voice-line${voice.listening ? ' is-on' : ''}`} hidden={!voice.listening && voice.pack !== 'downloadable' && voice.pack !== 'downloading'}>
        {voice.listening ? (
          <>
            <span class="voice-line__dot" aria-hidden="true" />
            <span>
              {L('Listening on this device: no audio is sent or saved.', 'Escuchando en este dispositivo: no se envía ni se guarda audio.')}
              {voice.interim && <span class="voice-line__heard"> {voice.interim}</span>}
            </span>
          </>
        ) : voice.pack === 'available' ? (
          L('Chrome turns speech into text on this device, with or without signal. No audio is sent or saved.', 'Chrome convierte la voz en texto en este dispositivo, con o sin señal. No se envía ni se guarda audio.')
        ) : (
          L('Speak notes with no signal: Chrome downloads its speech pack once, then turns speech into text on this device.', 'Dicte notas sin señal: Chrome descarga su paquete de voz una vez y luego convierte la voz en texto en este dispositivo.')
        )}
      </p>
      {voice.error && (
        <p class="error" role="alert">
          {ERRORS[voice.error]()}
        </p>
      )}
    </>
  );
}
