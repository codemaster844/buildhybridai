import { useEffect, useRef, useState } from 'preact/hooks';
import type { TeamAssess, TeamFileOpen } from '../app/controller';
import { teamAssessChunk } from '../app/lazyChunk';
import { HANDOFF_MAX_BYTES } from '../data/handoff';
import { imageSize } from '../data/imageSize';
import { blobToBase64, preparePhoto } from '../data/photos';
import type { ReportView } from '../data/repoCore';
import type { TeamRequest } from '../data/teamAssess';
import { L, count, label, uiLang } from '../i18n';
import { useController } from './context';
import { canShareFile, download, isEmbedded, shareFile } from './frame';
import { Icon } from './icons';
import { useKeepFocus } from './keepFocus';
import { SeverityChip, Spinner, TagList } from './parts';
import { Sheet } from './Sheet';

// Run 92: the demo's laptop reads with scripted AI, so its time is scripted too, and says so.
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s${import.meta.env.VITE_DEMO === 'true' ? L(' (scripted)', ' (guionizado)') : ''}`;

/**
 * Assess on a team laptop (loaded on demand). A phone with no built-in AI hands one saved report to
 * a teammate's laptop with Gemini Nano, by file; the laptop assesses it on its own device, never in
 * the cloud, and hands back a result file. Two sheets: the phone's (make the file, open the result)
 * and the laptop's (a teammate's report: assess it here, send the result back).
 */

const JSON_TYPE = 'application/json';

async function sendFile(text: string, name: string): Promise<'shared' | 'saved' | 'cancelled'> {
  if (canShareFile(name, JSON_TYPE)) {
    const r = await shareFile(text, name, JSON_TYPE);
    if (r !== 'failed') return r;
  }
  download(text, name, JSON_TYPE);
  return 'saved';
}

type SentFile = { text: string; name: string };

/** What a team-laptop request file holds, for an AI agent's "Needs a person". */
const makesFile = () => L('Makes a file with the photos and the note as typed, names included', 'Hace un archivo con las fotos y la nota tal como se escribió, con nombres');

/**
 * The sheet's last lines (the save link, the status) come into view when they change: on a short
 * phone they sit below the fold, and a share sheet closing changes nothing else on screen.
 */
function useInView(key: string) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (key) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [key]);
  return ref;
}

/**
 * After a share sheet, sent or cancelled: the same file saved to Downloads instead. For a cable or a
 * USB stick, or a share sheet with no way to the other device (a desktop browser's has no Save).
 * `confirm`: the file holds what an AI agent may not hand out alone (as *Make the file*).
 */
function SaveInstead({ file, confirm, onSaved }: { file: SentFile; confirm?: string; onSaved: (name: string) => void }) {
  const link = (
    <button
      type="button"
      class="link-btn"
      onClick={() => {
        download(file.text, file.name, JSON_TYPE);
        onSaved(file.name);
      }}
    >
      {L('Save it as a file instead', 'Guardarlo como archivo')}
    </button>
  );
  return (
    <p class="muted team-save">
      {confirm ? <ui-button data-agent-confirm={confirm}>{link}</ui-button> : link}
      {L(', for a cable or a USB stick.', ', para un cable o una memoria USB.')}
    </p>
  );
}

/** What opening a team-laptop file did, in a sentence for a toast. */
export function teamOpenMessage(res: TeamFileOpen): {
  kind: 'success' | 'info' | 'warn';
  text: string;
} {
  if (res.ok) {
    if (res.kind === 'request') return { kind: 'info', text: '' };
    return res.already
      ? {
          kind: 'info',
          text: L('That result is already on your report.', 'Ese resultado ya está en su informe.'),
        }
      : {
          kind: 'success',
          text: L(
            `Assessed on a team laptop: ${label(res.level)}. Your note was redacted here, and the report syncs as usual.`,
            `Evaluado en una laptop del equipo: ${label(res.level)}. Su nota se ocultó aquí y el informe se sincroniza como siempre.`,
          ),
        };
  }
  switch (res.error) {
    case 'newer_version':
      return {
        kind: 'warn',
        text: L('That file is from a newer Lantern. Update this one, then open it again.', 'Ese archivo es de una versión más reciente de Lantern. Actualice esta y vuelva a abrirlo.'),
      };
    case 'no_incident':
      return {
        kind: 'warn',
        text: L(
          'That result is for a report in another incident. Open that incident, then open the file again.',
          'Ese resultado es de un informe de otro incidente. Abra ese incidente y vuelva a abrir el archivo.',
        ),
      };
    case 'no_report':
      return {
        kind: 'warn',
        text: L('That result is for a report that is not yours on this device.', 'Ese resultado es de un informe que no es suyo en este dispositivo.'),
      };
    case 'not_waiting':
      return {
        kind: 'info',
        text: L('That report already has its assessment.', 'Ese informe ya tiene su evaluación.'),
      };
    default:
      return {
        kind: 'warn',
        text: L("That isn't a Lantern team-laptop file, or it is damaged.", 'Ese no es un archivo de laptop del equipo de Lantern, o está dañado.'),
      };
  }
}

/**
 * Command → Hand off → "Try a sample request": a request file's text, made from the first bundled
 * sample (its drawing, note and hint), in the interface language. Throws if the sample won't load.
 */
export async function sampleRequestText(): Promise<string> {
  const res = await fetch('samples/manifest.json');
  if (!res.ok) throw new Error(String(res.status));
  const sample = ((await res.json()) as { samples?: { file: string; note: string; note_es?: string; hint?: string }[] }).samples?.[0];
  if (!sample) throw new Error('no sample');
  const img = await fetch(`samples/${sample.file}`);
  if (!img.ok) throw new Error(String(img.status));
  const blob = await img.blob();
  const size = imageSize(new Uint8Array(await blob.arrayBuffer()));
  if (!size) throw new Error('not an image');
  const photo = { base64: await blobToBase64(blob), width: size.width, height: size.height };
  const { sampleTeamRequest } = await teamAssessChunk.load();
  return JSON.stringify(sampleTeamRequest(sample, photo, uiLang.value === 'es' ? 'es' : 'en'));
}

/** Phone side: one saved report with no assessment yet. */
export function TeamRequestSheet({ report, demo, onClose }: { report: ReportView; demo: boolean; onClose: () => void }) {
  const { actions } = useController();
  void uiLang.value;
  const embedded = isEmbedded();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [steps, setSteps] = useState<string[]>([]);
  const [shared, setShared] = useState<SentFile | null>(null);
  const savedAs = (name: string) =>
    L(`Saved as ${name}. Send it to the laptop; when the result comes back, open it here.`, `Guardado como ${name}. Envíelo a la laptop; cuando vuelva el resultado, ábralo aquí.`);
  const outRef = useInView(status || shared ? `${status}|${shared ? 'save' : ''}` : '');
  // One run at a time: a second press arrives before the re-render that marks the button busy.
  const running = useRef(false);
  const progressRef = useRef<HTMLUListElement>(null);
  // Play the laptop's part goes once its first step shows: focus moves to the steps, in the sheet.
  useKeepFocus('team-play', () => [progressRef.current]);

  const make = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const f = await actions.teamRequestFile(report.id);
      if (!f) {
        setStatus(L('The photos for this report are not on this device any more.', 'Las fotos de este informe ya no están en este dispositivo.'));
        return;
      }
      const how = await sendFile(f.text, f.name);
      setShared(how === 'saved' ? null : f);
      if (how !== 'cancelled')
        setStatus(how === 'shared' ? L('Sent. When the laptop sends the result back, open it here.', 'Enviado. Cuando la laptop devuelva el resultado, ábralo aquí.') : savedAs(f.name));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const openResult = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > HANDOFF_MAX_BYTES) return setStatus(L('That file is too large.', 'Ese archivo es demasiado grande.'));
    const res = await actions.openTeamFile(await file.text());
    if (res.ok && res.kind === 'request')
      return setStatus(L('That is the request file. Open it on the laptop; open the result file here.', 'Ese es el archivo de solicitud. Ábralo en la laptop; aquí abra el archivo de resultado.'));
    const m = teamOpenMessage(res);
    if (res.ok) {
      actions.toast(m.kind, m.text, 6500);
      onClose();
    } else setStatus(m.text);
  };

  /** The phone demo plays both parts on one device: the laptop's own simulated Gemini Nano, offline. */
  const play = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setSteps([]);
    try {
      const f = await actions.teamRequestFile(report.id);
      const opened = f ? await actions.openTeamFile(f.text) : null;
      if (!f || !opened?.ok || opened.kind !== 'request') {
        setStatus(L('The photos for this report are not on this device any more.', 'Las fotos de este informe ya no están en este dispositivo.'));
        return;
      }
      const n = opened.request.photos.length;
      const kb = Math.max(1, Math.round(f.text.length / 1024));
      setSteps([
        L(
          `1. This phone made the file: ${count(n, ['photo', 'photos'], ['foto', 'fotos'])} and the note, ${kb} KB.`,
          `1. Este teléfono hizo el archivo: ${count(n, ['photo', 'photos'], ['foto', 'fotos'])} y la nota, ${kb} KB.`,
        ),
      ]);
      const done: TeamAssess = await actions.assessTeamRequest(opened.request, opened.request.photos, true);
      if (!done.ok) {
        setStatus(done.message);
        return;
      }
      setSteps((s) => [
        ...s,
        // Run 91: the demo's laptop reads with scripted AI, named as such.
        import.meta.env.VITE_DEMO === 'true'
          ? L(
              `2. The team laptop's scripted AI, in place of Gemini Nano, assessed it: ${label(done.triage.damageLevel)}, ${secs(done.ms)}, 0 B to the cloud.`,
              `2. La IA guionizada de la laptop del equipo, en lugar de Gemini Nano, lo evaluó: ${label(done.triage.damageLevel)}, ${secs(done.ms)}, 0 B a la nube.`,
            )
          : L(
              `2. The team laptop's Gemini Nano (simulated) assessed it: ${label(done.triage.damageLevel)}, ${(done.ms / 1000).toFixed(1)} s, 0 B to the cloud.`,
              `2. Gemini Nano de la laptop del equipo (simulado) lo evaluó: ${label(done.triage.damageLevel)}, ${(done.ms / 1000).toFixed(1)} s, 0 B a la nube.`,
            ),
      ]);
      const applied = await actions.openTeamFile(done.text);
      const m = teamOpenMessage(applied);
      setSteps((s) => [
        ...s,
        L(
          '3. The result came back: your report has its assessment, your note was redacted here, and it syncs.',
          '3. Volvió el resultado: su informe tiene su evaluación, su nota se ocultó aquí y se sincroniza.',
        ),
      ]);
      if (!applied.ok) setStatus(m.text);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <Sheet
      id="team-sheet"
      title={L('Assess on a team laptop', 'Evaluar en una laptop del equipo')}
      onClose={onClose}
      // Once the result is in, Use a team laptop has gone with the waiting card: land on the assessment.
      fallbackFocus={() => document.getElementById('result-title')}
      actions={
        steps.length === 3 ? (
          <button type="button" class="btn btn--primary" onClick={onClose}>
            {L('Done', 'Listo')}
          </button>
        ) : (
          <>
            {/* The file holds the photos and the note as typed: an AI agent may not make it alone. */}
            <ui-button data-agent-confirm={makesFile()}>
              {/* Busy: aria-disabled, not disabled, which Chrome blurs (focus would leave the sheet). */}
              <button
                type="button"
                class="btn btn--primary"
                disabled={embedded}
                aria-disabled={busy ? 'true' : undefined}
                aria-busy={busy ? 'true' : undefined}
                onClick={() => void make()}
              >
                <Icon name="share" size={16} /> {L('Make the file', 'Crear archivo')}
              </button>
            </ui-button>
            <button type="button" class="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
              <Icon name="upload" size={16} /> {L('Open the result', 'Abrir resultado')}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              class="sr-only"
              tabIndex={-1}
              aria-label={L('Result file from the team laptop', 'Archivo de resultado de la laptop del equipo')}
              onChange={(e) => {
                const input = e.target as HTMLInputElement;
                void openResult(input.files?.[0]).finally(() => (input.value = ''));
              }}
            />
          </>
        )
      }
    >
      <p>
        {L(
          "This device has no built-in AI. A teammate's laptop with Gemini Nano can assess this report on its own device, with nothing sent to the cloud.",
          'Este dispositivo no tiene IA integrada. La laptop de alguien del equipo con Gemini Nano puede evaluar este informe en su propio dispositivo, sin enviar nada a la nube.',
        )}
      </p>
      {/* First in the demo: inside an in-app browser it is the one path that works, and a short screen shows it. */}
      {demo && steps.length === 0 && (
        <p class="team-demo">
          <button type="button" class="link-btn" aria-disabled={busy ? 'true' : undefined} data-focus-group="team-play" onClick={() => void play()}>
            {L("Play the laptop's part (demo)", 'Hacer de laptop (demo)')}
          </button>
          {import.meta.env.VITE_DEMO === 'true'
            ? L(
                ': one device does both ends, offline, with scripted AI in place of the laptop’s Gemini Nano.',
                ': un solo dispositivo hace las dos partes, sin conexión, con IA guionizada en lugar del Gemini Nano de la laptop.',
              )
            : L(
                ': one device does both ends, with the laptop’s own simulated Gemini Nano, offline.',
                ': un solo dispositivo hace las dos partes, con el Gemini Nano simulado de la laptop, sin conexión.',
              )}
        </p>
      )}
      {steps.length === 0 && (
        <>
          <ol class="team-steps">
            <li>{L('Make the file and send it to the laptop: Quick Share, AirDrop, Bluetooth or a cable.', 'Cree el archivo y envíelo a la laptop: Quick Share, AirDrop, Bluetooth o un cable.')}</li>
            <li>
              {L(
                'On the laptop, in Lantern: Command → Hand off → Import a file → Assess on this device. It makes a result file.',
                'En la laptop, en Lantern: Coordinación → Entregar → Importar un archivo → Evaluar en este dispositivo. Hace un archivo de resultado.',
              )}
            </li>
            <li>{L('Send the result back and open it here. Your report gets the assessment and syncs.', 'Devuelva el resultado y ábralo aquí. Su informe recibe la evaluación y se sincroniza.')}</li>
          </ol>
          <p class="team-warn">
            <Icon name="lock" size={15} />{' '}
            {L(
              'The file holds the photos and your note as typed, names included. Send it only to your team.',
              'El archivo contiene las fotos y su nota tal como la escribió, con nombres. Envíelo solo a su equipo.',
            )}
          </p>
          {embedded && (
            <p class="muted">{L("This page can't save files. Open Lantern in its own tab to make one.", 'Esta página no puede guardar archivos. Abra Lantern en su propia pestaña para hacer uno.')}</p>
          )}
        </>
      )}
      {steps.length > 0 && (
        <ul class="team-progress" ref={progressRef} tabIndex={-1} aria-label={L('Team laptop, step by step', 'Laptop del equipo, paso a paso')}>
          {steps.map((s) => (
            <li key={s}>
              <Icon name="check" size={15} /> {s}
            </li>
          ))}
        </ul>
      )}
      {busy && <Spinner label={L('Working…', 'Trabajando…')} />}
      <div ref={outRef}>
        {shared && steps.length === 0 && (
          <SaveInstead
            file={shared}
            confirm={makesFile()}
            onSaved={(name) => {
              setShared(null);
              setStatus(savedAs(name));
            }}
          />
        )}
        <p class="team-status" role="status">
          {status}
        </p>
      </div>
    </Sheet>
  );
}

/** What the result file carries: the assessment and the names to hide, never photos or the note. */
function resultFileText(names: number): string {
  if (names === 0)
    return L(
      'The result file holds this assessment, and no names: none were found in the note. No photos, no note text.',
      'El archivo de resultado contiene esta evaluación y ningún nombre: no se hallaron en la nota. Sin fotos ni el texto de la nota.',
    );
  return names === 1
    ? L(
        'The result file holds this assessment and the name found in the note, so the phone can hide it: no photos, no note text.',
        'El archivo de resultado contiene esta evaluación y el nombre hallado en la nota, para que el teléfono lo oculte: sin fotos ni el texto de la nota.',
      )
    : L(
        `The result file holds this assessment and the ${names} names found in the note, so the phone can hide them: no photos, no note text.`,
        `El archivo de resultado contiene esta evaluación y los ${names} nombres hallados en la nota, para que el teléfono los oculte: sin fotos ni el texto de la nota.`,
      );
}

function base64Blob(b64: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/jpeg' });
}

/**
 * Laptop side: a teammate's report to assess on this device's Gemini Nano. Nothing is kept.
 * `sample`: Command → Hand off → Try a sample request. No one is waiting, so there is nothing to send back.
 */
export function TeamAssessSheet({ request, sample = false, demo = false, onClose }: { request: TeamRequest; sample?: boolean; demo?: boolean; onClose: () => void }) {
  const { actions } = useController();
  void uiLang.value;
  const embedded = isEmbedded();
  const [state, setState] = useState<{ step: 'ready' | 'running' } | { step: 'done'; res: Extract<TeamAssess, { ok: true }> } | { step: 'failed'; message: string }>({ step: 'ready' });
  const [sent, setSent] = useState('');
  const [shared, setShared] = useState<SentFile | null>(null);
  const savedAs = (name: string) => L(`Saved as ${name}. Send it to your teammate's phone.`, `Guardado como ${name}. Envíelo al teléfono de su compañero.`);
  const outRef = useInView(sent || shared ? `${sent}|${shared ? 'save' : ''}` : '');
  const n = request.photos.length;
  const running = useRef(false);
  const resultRef = useRef<HTMLDivElement>(null);
  // Assess on this device goes once the result shows: focus moves to the result, in the sheet.
  useKeepFocus('team-assess', () => [resultRef.current]);

  const assess = async () => {
    if (running.current) return;
    running.current = true;
    try {
      await assessOnce();
    } finally {
      running.current = false;
    }
  };
  const assessOnce = async () => {
    setState({ step: 'running' });
    let photos: { base64: string; hint?: string }[];
    try {
      // Photos from another device are untrusted: decoded and re-encoded here, as a camera photo is.
      photos = [];
      for (const p of request.photos) {
        const out = await preparePhoto(base64Blob(p.base64));
        photos.push({
          base64: out.base64,
          ...(p.hint ? { hint: p.hint } : {}),
        });
      }
    } catch {
      setState({
        step: 'failed',
        message: L("A photo in this file can't be read.", 'No se puede leer una foto de este archivo.'),
      });
      return;
    }
    const res = await actions.assessTeamRequest(request, photos);
    setState(res.ok ? { step: 'done', res } : { step: 'failed', message: res.message });
  };

  const sendBack = async () => {
    if (state.step !== 'done') return;
    const file = { text: state.res.text, name: state.res.name };
    const how = await sendFile(file.text, file.name);
    setShared(how === 'saved' ? null : file);
    if (how !== 'cancelled')
      setSent(how === 'shared' ? L('Sent. Your teammate opens it in the same place on their phone.', 'Enviado. Su compañero lo abre en el mismo lugar de su teléfono.') : savedAs(file.name));
  };

  return (
    <Sheet
      id="team-assess"
      title={L("A teammate's report to assess", 'Un informe del equipo para evaluar')}
      onClose={onClose}
      actions={
        state.step === 'done' && sample ? (
          <button type="button" class="btn btn--primary" onClick={onClose}>
            {L('Done', 'Listo')}
          </button>
        ) : state.step === 'done' ? (
          <>
            <button type="button" class="btn btn--primary" disabled={embedded} onClick={() => void sendBack()}>
              <Icon name="share" size={16} /> {L('Send the result back', 'Devolver el resultado')}
            </button>
            <button type="button" class="btn" onClick={onClose}>
              {L('Done', 'Listo')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              class="btn btn--primary"
              aria-disabled={state.step === 'running' ? 'true' : undefined}
              aria-busy={state.step === 'running' ? 'true' : undefined}
              data-focus-group="team-assess"
              onClick={() => void assess()}
            >
              {state.step === 'running' ? <Spinner /> : <Icon name="chip" size={16} />} {L('Assess on this device', 'Evaluar en este dispositivo')}
            </button>
            <button type="button" class="btn" onClick={onClose}>
              {L('Cancel', 'Cancelar')}
            </button>
          </>
        )
      }
    >
      <p>
        {import.meta.env.VITE_DEMO === 'true'
          ? L(
              `${request.incident.name}: ${request.area || 'no street given'}, ${count(n, ['photo', 'photos'], ['foto', 'fotos'])} and the note. Scripted AI assesses it on this device, in place of Gemini Nano; nothing goes to the cloud, and Lantern keeps nothing here once you close this.`,
              `${request.incident.name}: ${request.area || 'sin calle'}, ${count(n, ['photo', 'photos'], ['foto', 'fotos'])} y la nota. La IA guionizada lo evalúa en este dispositivo, en lugar de Gemini Nano; nada va a la nube y Lantern no guarda nada aquí al cerrar esto.`,
            )
          : L(
              `${request.incident.name}: ${request.area || 'no street given'}, ${count(n, ['photo', 'photos'], ['foto', 'fotos'])} and the note. Gemini Nano assesses it on this device; nothing goes to the cloud, and Lantern keeps nothing here once you close this.`,
              `${request.incident.name}: ${request.area || 'sin calle'}, ${count(n, ['photo', 'photos'], ['foto', 'fotos'])} y la nota. Gemini Nano lo evalúa en este dispositivo; nada va a la nube y Lantern no guarda nada aquí al cerrar esto.`,
            )}
      </p>
      {sample && (
        <p class="team-demo">
          {demo
            ? L(
                "Practice: a fictional teammate's report, made from a bundled drawing and its note. This demo's Gemini Nano is simulated.",
                'Práctica: el informe de alguien ficticio del equipo, hecho con un dibujo incluido y su nota. El Gemini Nano de esta demo es simulado.',
              )
            : L("Practice: a fictional teammate's report, made from a bundled drawing and its note.", 'Práctica: el informe de alguien ficticio del equipo, hecho con un dibujo incluido y su nota.')}
        </p>
      )}
      {n > 0 && (
        <div class="team-thumbs">
          {request.photos.map((p, i) => (
            <img key={i} src={`data:image/jpeg;base64,${p.base64}`} alt={L(`Teammate's photo ${i + 1}`, `Foto ${i + 1} del equipo`)} width={96} height={72} />
          ))}
        </div>
      )}
      {state.step === 'done' && (
        <div class="team-result" ref={resultRef} tabIndex={-1}>
          <div class="result__top">
            <SeverityChip level={state.res.triage.damageLevel} large />
            <span class="muted">{label(state.res.triage.structureType)}</span>
            <span class="route-badge is-device">
              <Icon name="chip" size={14} />
              <span>{L('On-device', 'Dispositivo')}</span>
              <span class="route-badge__ms">
                · {secs(state.res.ms)} · {L('0 B to the cloud', '0 B a la nube')}
              </span>
            </span>
          </div>
          <TagList needs={state.res.triage.needs} hazards={state.res.triage.hazards} />
          <p class="muted">
            {resultFileText(state.res.triage.personalNames.length)}
            {sample &&
              L(
                ' This one is practice, so there is nothing to send back: with a real request, Send the result back hands the file to your teammate’s phone.',
                ' Esta es de práctica, así que no hay nada que devolver: con una solicitud real, Devolver el resultado entrega el archivo al teléfono de su compañero.',
              )}
          </p>
        </div>
      )}
      {state.step === 'failed' && <p class="error">{state.message}</p>}
      {embedded && state.step === 'done' && (
        <p class="muted">
          {L("This page can't save files. Open Lantern in its own tab to send the result.", 'Esta página no puede guardar archivos. Abra Lantern en su propia pestaña para devolver el resultado.')}
        </p>
      )}
      <div ref={outRef}>
        {shared && (
          <SaveInstead
            file={shared}
            onSaved={(name) => {
              setShared(null);
              setSent(savedAs(name));
            }}
          />
        )}
        <p class="team-status" role="status">
          {sent}
        </p>
      </div>
    </Sheet>
  );
}
