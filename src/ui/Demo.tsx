import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import type { DeviceAvailability } from '../ai/types';
import { queueAt, rankedTriage, urgencyFactors } from '../data/stats';
import type { Handheld } from '../demo/handheld';
import { L, label, nth } from '../i18n';
import { useController } from './context';
import type { Tab } from './frame';
import { Icon } from './icons';
import type { NoteReader } from './NoteMarks';
import { Segmented } from './parts';
import { Sheet } from './Sheet';
import { spotlight } from './spotlight';

/** Controls the static demo build passes to the UI (absent in the Firebase build). */
export interface DemoControls {
  setDevice(d: DeviceAvailability): void;
  reset(): void | Promise<void>;
  /** Stage trouble for the next request (a 429 from the cloud, or a slow first on-device run). */
  stage(t: 'busy-cloud' | 'slow-device'): void;
  /** The demo's own UI, handed in by the demo boot, so the Firebase build never loads this file. */
  ui: { Banner: typeof DemoBanner; About: typeof AboutDemo; DevicePicker: typeof SimulatedDevicePicker; Switch: typeof HandheldSwitch; Scripted: typeof Scripted; Arrival: typeof Arrival; read: NoteReader };
  /** Opened on a phone or tablet (run 59): the demo starts as that device, with no built-in AI. */
  handheld: Handheld | null;
}

type SimDevice = 'available' | 'downloadable' | 'unsupported';

export function SimulatedDevicePicker({ demo }: { demo: DemoControls }) {
  const { state } = useController();
  const d = state.device.value;
  const value: SimDevice = d === 'downloading' ? 'downloadable' : d === 'unavailable' ? 'unsupported' : d;
  return (
    <Segmented<SimDevice>
      label={L('Simulated device', 'Dispositivo simulado')}
      value={value}
      onChange={(v) => demo.setDevice(v)}
      options={[
        { value: 'available', label: L('Nano ready', 'Nano listo'), icon: 'chip' },
        { value: 'downloadable', label: L('Not downloaded', 'Sin descargar'), icon: 'download' },
        { value: 'unsupported', label: L('No built-in AI', 'Sin IA integrada'), icon: 'cloud' },
      ]}
    />
  );
}

/**
 * Run 59 (Rick): on a phone or tablet the demo starts as that device, with no built-in AI, as Chrome
 * there is today. One switch, under the header on every view, shows the same app on a laptop with
 * Gemini Nano in one tap, and brings it back. The header's chip says which one is on.
 */
export function HandheldSwitch({ demo }: { demo: DemoControls }) {
  const { state } = useController();
  const kind = demo.handheld;
  if (!kind) return null;
  const d = state.device.value;
  const inHand = d === 'unsupported' || d === 'unavailable';
  return (
    <div class="handheld">
      <button type="button" class="btn btn--sm handheld__btn" onClick={() => demo.setDevice(inHand ? 'available' : 'unsupported')}>
        <Icon name={inHand ? 'laptop' : 'phone'} size={16} />
        {inHand
          ? L('See it on a laptop with Gemini Nano', 'Verlo en una laptop con Gemini Nano')
          : kind === 'phone'
            ? L('Back to this phone, no built-in AI', 'Volver a este teléfono, sin IA integrada')
            : L('Back to this tablet, no built-in AI', 'Volver a esta tableta, sin IA integrada')}
      </button>
    </div>
  );
}

export function DemoBanner({ onAbout }: { onAbout: () => void }) {
  return (
    <div class="demo-banner" role="note" aria-label={L('Demo mode', 'Modo demo')}>
      <span class="demo-banner__tag">
        <span class="demo-banner__dot" aria-hidden="true" />
        {L('Demo mode', 'Modo demo')}
      </span>
      <span class="demo-banner__text">
        <span class="demo-banner__long">{L('Scripted AI and simulated sync. No account, no keys, no backend.', 'IA guionizada y sincronización simulada. Sin cuenta, sin claves, sin servidor.')}</span>
        <span class="demo-banner__short">{L('Scripted AI, no backend', 'IA guionizada, sin servidor')}</span>
      </span>
      <button type="button" class="demo-banner__btn" onClick={onAbout} aria-haspopup="dialog" aria-label={L('About this demo', 'Acerca de esta demo')}>
        <span class="demo-banner__long">{L('About this demo', 'Acerca de esta demo')}</span>
        <span class="demo-banner__short">{L('About', 'Info')}</span>
        <Icon name="eye" size={14} />
      </button>
    </div>
  );
}

/** Run 113: the teammate's report that just arrived (set by the demo boot), until the visitor opens it, closes the notice or picks another view. */
export const arrived = signal<string | null>(null);

/**
 * Run 113: a teammate's report arriving is the first 30 seconds' only unprompted beat, and a toast that left after 6 s led
 * nowhere. This stays until it is opened, closed or left for another view: where Lantern's ranking put it and why (the card's own why line), that
 * the ranking is code, and one button to its row in Command, where its Spanish note and English sit side by side.
 */
export function Arrival({ go, view }: { go: (t: Tab) => void; view: Tab }) {
  const { state } = useController();
  // Another view closes it: on a phone it would sit over that view's lower buttons (Hybrid AI's Create report).
  useEffect(() => () => void (arrived.value = null), [view]);
  const reports = state.incidentReports.value;
  const r = arrived.value ? reports.find((x) => x.id === arrived.value) : undefined;
  const at = r && queueAt(reports, r.id);
  const t = r && rankedTriage(r);
  const open = () => {
    arrived.value = null;
    go('command');
    // The queue renders with the view; its rows are in the ranking's order, so R-number n is the nth row.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const i = r && queueAt(state.incidentReports.value, r.id)?.[0];
        const row = i ? document.querySelectorAll<HTMLElement>('#priority .prio__item')[i - 1] : undefined;
        if (!row) return;
        row.tabIndex = -1;
        spotlight(row, { focus: true });
      }),
    );
  };
  return (
    <div class="arrival-live" aria-live="polite">
      {r && at && t && (
        <aside class="arrival" aria-label={L('New report from another team', 'Nuevo informe de otro equipo')}>
          <Icon name="sparkle" size={18} />
          <div class="arrival__body">
            <p class="arrival__lead">
              <strong>{r.noteLang === 'es' ? L('Just in from another team, in Spanish:', 'Recién llegado de otro equipo, en español:') : L('Just in from another team:', 'Recién llegado de otro equipo:')}</strong>{' '}
              {r.area}
            </p>
            <p>
              <strong>{L(`Lantern ranks it ${nth(at[0])} of ${at[1]}:`, `Lantern lo pone ${at[0]}.º de ${at[1]}:`)}</strong>{' '}
              {urgencyFactors(t)
                .map((k) => (k === 'major' || k === 'minor' ? L(`${label(k)} damage`, label(k)) : label(k)))
                .join(' + ')}
            </p>
            <p class="arrival__how">
              {r.noteEnglish
                ? L(
                    'Ranked in code, not by an AI. Its English came from the cloud after the volunteer’s yes (scripted here).',
                    'Ordenado en código, no por una IA. Su inglés vino de la nube tras el sí del voluntario (aquí guionizado).',
                  )
                : L('Ranked in code, not by an AI.', 'Ordenado en código, no por una IA.')}
            </p>
            <button type="button" class="btn arrival__open" onClick={open}>
              <Icon name="layers" size={15} /> {L('See it in the queue', 'Verlo en la cola')}
            </button>
          </div>
          <button type="button" class="icon-btn arrival__close" aria-label={L('Close', 'Cerrar')} onClick={() => (arrived.value = null)}>
            <Icon name="x" size={16} />
          </button>
        </aside>
      )}
    </div>
  );
}

/** Run 87: the demo's words behind each chip come from its scripted rules, and its marks say so (src/ui/NoteMarks.tsx). */
export const SCRIPTED_READ: NoteReader = {
  lead: () => L('Scripted AI read', 'La IA guionizada leyó'),
  title: (w, chip) => L(`Scripted AI read “${w}” as ${chip}`, `La IA guionizada leyó «${w}» como ${chip}`),
};

/**
 * Run 83: said where the answer is, since on a phone the banner has scrolled away by then. On the result
 * card: in the band that says where it ran, what stood in for the model (run 89; it was a header tag), and
 * under the card what answers with a Firebase project. In the photo question: a yes sends nothing.
 */
export function Scripted({ ask, route }: { ask?: boolean; route?: 'on_device' | 'in_cloud' }) {
  if (route)
    return (
      <>
        <span class="demo-banner__tag scripted-tag">
          <span class="demo-banner__dot" aria-hidden="true" />
          {L('Scripted AI', 'IA guionizada')}
        </span>
        {/* Both labels name Firebase AI Logic, which never splits. The device's takes the band to a second row at 1440;
            run 103 took the 2 px back from .result__top and .result .tags so the card stays above the fold. */}
        {route === 'on_device'
          ? L(', in place of Gemini Nano via Firebase\u00a0AI\u00a0Logic', ', en lugar de Gemini Nano con Firebase\u00a0AI\u00a0Logic')
          : L(', in place of Gemini via Firebase\u00a0AI\u00a0Logic', ', en lugar de Gemini con Firebase\u00a0AI\u00a0Logic')}
      </>
    );
  return (
    <p class="scripted">
      <span class="demo-banner__tag">
        <span class="demo-banner__dot" aria-hidden="true" />
        {L('Demo mode', 'Modo demo')}
      </span>{' '}
      {ask
        ? L('Nothing leaves this page: a yes runs the scripted cloud answer.', 'Nada sale de esta página: un sí ejecuta la respuesta guionizada de la nube.')
        : L(
            'Scripted AI, not live. With Firebase set up: Gemini Nano in desktop Chrome, or Gemini via Firebase AI Logic.',
            'IA guionizada, no real. Con Firebase configurado: Gemini Nano en Chrome de escritorio, o Gemini mediante Firebase AI Logic.',
          )}
    </p>
  );
}

export function AboutDemo({ demo, close, startTour }: { demo: DemoControls; close: () => void; startTour: () => void }) {
  const goto = (hash: string) => {
    close();
    try {
      location.hash = hash; // a same-document fragment change: allowed in sandboxed frames too
    } catch {
      /* ignore */
    }
  };
  return (
    <Sheet
      id="about-demo"
      title={L('About this demo', 'Acerca de esta demo')}
      onClose={close}
      tag={
        <span class="demo-banner__tag">
          <span class="demo-banner__dot" aria-hidden="true" />
          {L('Demo mode', 'Modo demo')}
        </span>
      }
      actions={
        <>
          <button
            type="button"
            class="btn"
            onClick={() => {
              void demo.reset();
              close();
            }}
          >
            <Icon name="refresh" size={16} /> {L('Reset demo', 'Reiniciar la demo')}
          </button>
          <button type="button" class="btn btn--primary" onClick={close}>
            {L('Start exploring', 'Empezar')}
          </button>
        </>
      }
    >
      {L(<AboutEn goto={goto} inHand={demo.handheld} />, <AboutEs goto={goto} inHand={demo.handheld} />)}
      <p class="sheet__tour">
        <button
          type="button"
          class="btn btn--sm"
          onClick={() => {
            close();
            startTour();
          }}
        >
          <Icon name="route" size={15} /> {L('Take the 4-step tour', 'Hacer el recorrido de 4 pasos')}
        </button>
        <span class="muted">{L('It points at each step and checks it off as you go.', 'Le señala cada paso y lo marca al completarlo.')}</span>
      </p>
      <div class="sheet__control">
        <span class="field__label">{L('Simulated device', 'Dispositivo simulado')}</span>
        <SimulatedDevicePicker demo={demo} />
      </div>

      <p class="muted sheet__foot">
        {L(
          'The full version runs on Firebase AI Logic hybrid inference, with Gemini Nano on-device in desktop Chrome and Gemini in the cloud. Setup is in the README.',
          'La versión completa usa la inferencia híbrida de Firebase AI Logic, con Gemini Nano en el dispositivo en Chrome de escritorio y Gemini en la nube. La instalación está en el README.',
        )}
      </p>
    </Sheet>
  );
}

/** inHand: opened on a phone or tablet, where the demo starts with no built-in AI (run 59). */
function AboutEn({ goto, inHand }: { goto: (hash: string) => void; inHand: Handheld | null }) {
  return (
    <>
      <p class="sheet__lead">
        This is the real Lantern app running in <strong>demo mode</strong>: the same screens, hybrid router, redaction, route receipts and privacy ledger as the
        Firebase build. Only the AI models and the database are stand-ins, so it runs on any phone without an account.
      </p>

      <div class="truth">
        <section class="truth__col truth__col--sim" aria-labelledby="sim-title">
          <h3 id="sim-title">
            <Icon name="sparkle" size={15} /> Simulated
          </h3>
          <ul>
            <li>
              <strong>Gemini Nano (on-device) and Gemini (cloud).</strong> A scripted model answers from keywords in your note and the sample drawings. It can't
              see your own photos. On a real phone, Chrome has no on-device model yet, so on a phone or tablet this demo starts without one;{' '}
              {inHand ? (
                <>
                  <strong>See it on a laptop with Gemini Nano</strong> plays
                </>
              ) : (
                'on a computer it plays'
              )}{' '}
              the Gemini Nano of a laptop or Windows tablet, which is where the real app runs it.
            </li>
            <li>
              <strong>Firestore sync.</strong> Reports stay in this browser; "synced" is simulated. Other teams' reports are fictional sample data.
            </li>
            <li>
              <strong>App Check, Auth, Remote Config.</strong> Not connected; routing uses the built-in policy.
            </li>
          </ul>
        </section>
        <section class="truth__col truth__col--real" aria-labelledby="real-title">
          <h3 id="real-title">
            <Icon name="checkCircle" size={15} /> Real app code
          </h3>
          <ul>
            <li>Where every request runs, and why: per-task policy, photo consent, offline and fallback rules.</li>
            <li>Redaction of names, phone numbers and house numbers before anything is stored or sent.</li>
            <li>Route receipts and the privacy ledger, with byte counts from the actual request payloads.</li>
            <li>Photos re-encoded on your phone (location metadata removed), and offline queueing. Once loaded, try airplane mode.</li>
            <li>Priority queue, de-identified SITREP payload, CSV export and the printable briefing.</li>
          </ul>
        </section>
      </div>

      <h3 class="sheet__h3">Try this</h3>
      <ol class="try-list">
        <li>
          <button type="button" class="link-btn" onClick={() => goto('field')}>
            Field
          </button>
          : tap a sample photo (its note fills in), watch the chips appear, then <strong>Assess damage</strong>.{' '}
          {inHand ? (
            <>
              On this {inHand}, Lantern asks before the photo goes to the cloud; after <strong>See it on a laptop with Gemini Nano</strong>, it runs on-device: 0
              B sent.
            </>
          ) : (
            'It runs on-device: 0 B sent.'
          )}
        </li>
        <li>
          <button type="button" class="link-btn" onClick={() => goto('hybrid')}>
            Hybrid AI
          </button>
          : turn on <strong>Simulate offline</strong> (or airplane mode) and assess again. It still works and waits to sync.
        </li>
        <li>
          <button type="button" class="link-btn" onClick={() => goto('command')}>
            Command
          </button>
          : <strong>Generate</strong> a situation report. It streams from the cloud; <strong>Preview</strong> shows exactly what is sent. Then try the{' '}
          <strong>Drill</strong>: the cloud loses its signal while it writes, and scripted AI on the device takes over, in place of Gemini Nano.
        </li>
        <li>
          Switch the field note to <strong>Español</strong>: the sample note turns Spanish, scripted AI still reads it on the device, in place of Gemini Nano, and the report comes out in
          English with the name redacted. <strong>Español</strong> at the top switches the whole interface. In Command, Mill Street’s note is in Spanish with its
          English beside it: machine translated in the cloud after the volunteer’s yes (scripted here, in place of Gemini). The queue never reads it.
        </li>
        {!inHand && (
          <li>
            Set the simulated device below to <strong>No built-in AI</strong> (what a phone gets today), then assess with a photo. Lantern asks before a photo
            leaves the device.
          </li>
        )}
        <li>
          <button type="button" class="link-btn" onClick={() => goto('hybrid')}>
            Hybrid AI
          </button>
          → <strong>Simulate trouble</strong>: a busy cloud (429) or a slow first Gemini Nano run, as on real hardware. Lantern says what happened in plain
          words and keeps the report: it retries by itself (after a one-time yes, <strong>Try now</strong> asks again), or lets you{' '}
          <strong>Save for later</strong>.
        </li>
      </ol>
    </>
  );
}

function AboutEs({ goto, inHand }: { goto: (hash: string) => void; inHand: Handheld | null }) {
  return (
    <>
      <p class="sheet__lead">
        Esta es la app Lantern real en <strong>modo demo</strong>: las mismas pantallas, el mismo enrutador híbrido, la ocultación de datos, los recibos de ruta
        y el registro de privacidad que la versión con Firebase. Solo los modelos de IA y la base de datos son simulados, así que funciona en cualquier teléfono
        sin cuenta.
      </p>

      <div class="truth">
        <section class="truth__col truth__col--sim" aria-labelledby="sim-title">
          <h3 id="sim-title">
            <Icon name="sparkle" size={15} /> Simulado
          </h3>
          <ul>
            <li>
              <strong>Gemini Nano (en el dispositivo) y Gemini (en la nube).</strong> Un modelo guionizado responde según palabras clave de su nota y los dibujos
              de ejemplo. No puede ver sus propias fotos. En un teléfono real, Chrome aún no tiene modelo en el dispositivo, así que en un teléfono o una tableta
              esta demo empieza sin él;{' '}
              {inHand ? (
                <>
                  <strong>Verlo en una laptop con Gemini Nano</strong> imita
                </>
              ) : (
                'en una computadora, imita'
              )}{' '}
              el Gemini Nano de una laptop o tableta Windows, que es donde lo usa la app real.
            </li>
            <li>
              <strong>Sincronización con Firestore.</strong> Los informes se quedan en este navegador; "sincronizado" es simulado. Los informes de otros equipos son
              datos de ejemplo ficticios.
            </li>
            <li>
              <strong>App Check, Auth, Remote Config.</strong> No están conectados; la ruta usa la política integrada.
            </li>
          </ul>
        </section>
        <section class="truth__col truth__col--real" aria-labelledby="real-title">
          <h3 id="real-title">
            <Icon name="checkCircle" size={15} /> Código real de la app
          </h3>
          <ul>
            <li>Dónde corre cada solicitud y por qué: política por tarea, permiso para fotos, reglas sin conexión y de respaldo.</li>
            <li>Ocultación de nombres, teléfonos y números de casa antes de guardar o enviar nada.</li>
            <li>Recibos de ruta y registro de privacidad, con los bytes de las solicitudes reales.</li>
            <li>Fotos procesadas en su teléfono (sin datos de ubicación) y cola sin conexión. Una vez cargada, pruebe el modo avión.</li>
            <li>Cola de prioridad, datos del informe sin datos personales, exportación CSV y el resumen para imprimir.</li>
          </ul>
        </section>
      </div>

      <h3 class="sheet__h3">Pruebe esto</h3>
      <ol class="try-list">
        <li>
          <button type="button" class="link-btn" onClick={() => goto('field')}>
            Campo
          </button>
          : toque una foto de ejemplo (se completa su nota), vea aparecer las etiquetas y luego <strong>Evaluar daños</strong>.{' '}
          {inHand ? (
            <>
              En {inHand === 'phone' ? 'este teléfono' : 'esta tableta'}, Lantern pregunta antes de enviar la foto a la nube; tras <strong>Verlo en una laptop con Gemini Nano</strong>, corre en el
              dispositivo: 0 B enviados.
            </>
          ) : (
            'Corre en el dispositivo: 0 B enviados.'
          )}
        </li>
        <li>
          <button type="button" class="link-btn" onClick={() => goto('hybrid')}>
            IA híbrida
          </button>
          : active <strong>Simular sin conexión</strong> (o el modo avión) y evalúe otra vez. Sigue funcionando y espera para sincronizar.
        </li>
        <li>
          <button type="button" class="link-btn" onClick={() => goto('command')}>
            Coordinación
          </button>
          : <strong>Generar</strong> un informe de situación. Llega desde la nube; <strong>Ver</strong> muestra exactamente lo que se envía. Luego pruebe el{' '}
          <strong>Simulacro</strong>: la nube pierde la señal mientras redacta, y la IA guionizada del dispositivo toma el relevo, en lugar de Gemini Nano.
        </li>
        <li>
          Las notas pueden ser en español: la IA guionizada las lee en el dispositivo, en lugar de Gemini Nano, y el informe sale en inglés para la coordinación, con el nombre oculto.{' '}
          <strong>English</strong> arriba cambia la interfaz a inglés. En Coordinación, la nota de Mill Street está en español con su inglés al lado: traducción
          automática en la nube tras el sí del voluntario (aquí guionizada, en lugar de Gemini). La cola nunca la lee.
        </li>
        {!inHand && (
          <li>
            Elija abajo <strong>Sin IA integrada</strong> como dispositivo simulado (lo que hoy tiene un teléfono) y evalúe con una foto. Lantern pregunta antes
            de que una foto salga del dispositivo.
          </li>
        )}
        <li>
          <button type="button" class="link-btn" onClick={() => goto('hybrid')}>
            IA híbrida
          </button>
          → <strong>Simular problemas</strong>: una nube ocupada (429) o una primera ejecución lenta de Gemini Nano, como en equipos reales. Lantern explica lo
          que pasó con palabras sencillas y guarda el informe: reintenta solo (tras un sí de una vez, <strong>Intentar ahora</strong> vuelve a
          preguntar), o le deja <strong>Guardar para después</strong>.
        </li>
      </ol>
    </>
  );
}
