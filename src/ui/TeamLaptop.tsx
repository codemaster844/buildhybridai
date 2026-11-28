import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { TeamAssess, TeamFileOpen } from '../app/controller';
import { teamAssessChunk } from '../app/lazyChunk';
import { HANDOFF_MAX_BYTES } from '../data/handoff';
import { imageSize } from '../data/imageSize';
import { blobToBase64, preparePhoto } from '../data/photos';
import type { ReportView } from '../data/repoCore';
import type { TeamBatch, TeamMaps, TeamRequest, TeamResult } from '../data/teamAssess';
import { buildMapPack, importMapsFrom, MAP_PACK_IN_TEAM_FILE, missingFrom } from '../map/pack';
import { mapAreas, type SavedArea } from '../map/store';
import { sizeText } from '../map/tiles';
import { DAMAGE_LEVELS, type DamageLevel } from '../data/model';
import { L, count, label, uiLang } from '../i18n';
import { useController } from './context';
import { download, isEmbedded } from './frame';
import { Icon } from './icons';
import { useKeepFocus } from './keepFocus';
import { SeverityChip, Spinner, TagList } from './parts';
import { JSON_TYPE, sendFile } from './sendFile';
import { Sheet } from './Sheet';

// Run 92: the demo's laptop reads with scripted AI, so its time is scripted too, and says so.
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s${import.meta.env.VITE_DEMO === 'true' ? L(' (scripted)', ' (guionizado)') : ''}`;

/**
 * Assess on a team laptop (loaded on demand). A phone with no built-in AI hands one saved report to
 * a teammate's laptop with Gemini Nano, by file; the laptop assesses it on its own device, never in
 * the cloud, and hands back a result file. Two sheets: the phone's (make the file, open the result)
 * and the laptop's (a teammate's report: assess it here, send the result back).
 */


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
    if (res.kind === 'request' || res.kind === 'batch') return { kind: 'info', text: '' };
    if (res.kind === 'batch_result') return batchResultMessage(res);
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

/** A laptop's results for a whole shift, applied: how many, which levels, and what was left out. */
function batchResultMessage(res: Extract<TeamFileOpen, { kind: 'batch_result' }>): { kind: 'success' | 'info' | 'warn'; text: string } {
  if (!res.applied)
    return res.already
      ? { kind: 'info', text: L('Those results are already on your reports.', 'Esos resultados ya están en sus informes.') }
      : { kind: 'warn', text: L('None of those results are for your waiting reports in this incident.', 'Ninguno de esos resultados es de sus informes en espera de este incidente.') };
  const levels = DAMAGE_LEVELS.map((l) => [l, res.levels.filter((x) => x === l).length] as const)
    .filter(([, n]) => n)
    .map(([l, n]) => `${n} ${label(l)}`)
    .join(', ');
  const more = [
    res.already ? L(`${res.already} already had it.`, `${res.already} ya lo tenían.`) : '',
    res.other ? L(`${res.other} weren't your waiting reports here.`, `${res.other} no eran sus informes en espera aquí.`) : '',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    kind: 'success',
    text: L(
      `Assessed on a team laptop: ${count(res.applied, ['report', 'reports'], ['informe', 'informes'])} (${levels}). Your notes were redacted here, and they sync as usual.${more ? ` ${more}` : ''}`,
      `Evaluados en una laptop del equipo: ${count(res.applied, ['report', 'reports'], ['informe', 'informes'])} (${levels}). Sus notas se ocultaron aquí y se sincronizan como siempre.${more ? ` ${more}` : ''}`,
    ),
  };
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

// ---------- a whole shift at once (run on the Mac, Nov 26) ----------

type Actions = ReturnType<typeof useController>['actions'];

/** One teammate's request through this device's Gemini Nano: its photos decoded and re-encoded here first. */
async function runRequest(actions: Actions, request: TeamRequest, demoLaptop = false): Promise<TeamAssess> {
  const photos: { base64: string; hint?: string }[] = [];
  try {
    for (const p of request.photos) {
      const out = await preparePhoto(base64Blob(p.base64));
      photos.push({ base64: out.base64, ...(p.hint ? { hint: p.hint } : {}) });
    }
  } catch {
    return { ok: false, reason: 'failed', message: L("A photo in this file can't be read.", 'No se puede leer una foto de este archivo.') };
  }
  return actions.assessTeamRequest(request, photos, demoLaptop);
}

interface Row {
  id: string;
  area: string;
  photos: number;
  state: 'waiting' | 'running' | 'done' | 'failed';
  level?: DamageLevel;
  ms?: number;
  message?: string;
}

/**
 * The queue, one report after another on this device's Gemini Nano (never the cloud). Stops at once when this
 * device can't run Gemini Nano (every other report would fail the same way), or when `stop` says so.
 */
async function runBatch(
  actions: Actions,
  requests: TeamRequest[],
  o: { onRow?: (id: string, row: Partial<Row>) => void; stop?: () => boolean; demoLaptop?: boolean } = {},
): Promise<{ results: TeamResult[]; noDevice?: string }> {
  const results: TeamResult[] = [];
  for (const req of requests) {
    if (o.stop?.()) break;
    o.onRow?.(req.reportId, { state: 'running', message: undefined });
    const res = await runRequest(actions, req, o.demoLaptop);
    if (res.ok) {
      results.push(JSON.parse(res.text) as TeamResult);
      o.onRow?.(req.reportId, { state: 'done', level: res.triage.damageLevel, ms: res.ms });
    } else {
      o.onRow?.(req.reportId, { state: 'failed', message: res.message });
      if (res.reason === 'no_device') return { results, noDevice: res.message };
    }
  }
  return { results };
}

/** A file's size: its text is base64 and JSON, one byte a character. */
const fileSize = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
/** A team-laptop file with a shift's photos and saved maps (src/data/teamAssess.ts, TEAM_BATCH_MAX_BYTES). */
const TEAM_FILE_MAX = 100 * 1024 * 1024;
const areaCount = (n: number) => count(n, ['map area', 'map areas'], ['área de mapa', 'áreas de mapa']);
const areaBytes = (list: SavedArea[]) => list.reduce((a, x) => a + x.bytes, 0);

/** What came of the saved maps in a team-laptop file, in a sentence; empty when it had none. */
export function mapsMessage(r: Awaited<ReturnType<typeof importMapsFrom>>, from: 'phone' | 'laptop'): string {
  if (!r) return '';
  const who = from === 'phone' ? L('the phone', 'el teléfono') : L('the laptop', 'la laptop');
  if ('error' in r)
    return r.error === 'full'
      ? L(`The saved maps from ${who} didn't fit: this device is out of space.`, `Los mapas guardados de ${who} no cupieron: este dispositivo no tiene espacio.`)
      : r.error === 'newer_version'
        ? L(`The saved maps from ${who} need a newer Lantern: reload it once online.`, `Los mapas guardados de ${who} necesitan un Lantern más nuevo: recárguelo con conexión.`)
        : L(`The saved maps from ${who} couldn't be read.`, `No se pudieron leer los mapas guardados de ${who}.`);
  if (r.added)
    return L(
      `Saved ${areaCount(r.added)} from ${who} (${sizeText(r.bytes)}): the street map works there with no signal.`,
      `Se guardaron ${areaCount(r.added)} de ${who} (${sizeText(r.bytes)}): el mapa de calles funciona ahí sin señal.`,
    );
  return r.already ? L(`The saved maps from ${who} were already here.`, `Los mapas guardados de ${who} ya estaban aquí.`) : '';
}

/** A results file opened anywhere (this sheet, Command → Hand off): its saved maps kept, and what came of them. */
export async function mapsFromResult(res: TeamFileOpen): Promise<string> {
  return res.ok && res.kind === 'batch_result' ? mapsMessage(await importMapsFrom(res.maps), 'laptop') : '';
}

/** The maps part of a phone's batch: its saved maps (those that fit) and the areas it has, to get the laptop's others back. */
async function phoneMaps(areas: SavedArea[]): Promise<{ maps: TeamMaps; sent: number; left: number }> {
  const built = areas.length ? await buildMapPack(areas, MAP_PACK_IN_TEAM_FILE).catch(() => null) : null;
  return { maps: { have: areas.map((a) => a.bbox), ...(built ? { pack: built.pack } : {}) }, sent: built?.areas.length ?? 0, left: built?.left.length ?? (areas.length ? areas.length : 0) };
}

/** The laptop's saved maps a phone asked for: the areas it has that the phone doesn't. */
async function laptopMaps(have: TeamMaps['have']): Promise<{ pack?: unknown; sent: number }> {
  if (!have) return { sent: 0 };
  const missing = missingFrom(mapAreas.value, have);
  const built = missing.length ? await buildMapPack(missing, MAP_PACK_IN_TEAM_FILE).catch(() => null) : null;
  return built ? { pack: built.pack, sent: built.areas.length } : { sent: 0 };
}

const mins = (ms: number) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/**
 * Phone side, end of a shift: every report still waiting for an assessment, in one file for a team laptop.
 * The laptop's Gemini Nano works through them offline and sends back one file of results.
 */
export function TeamBatchRequestSheet({ demo, onClose }: { demo: boolean; onClose: () => void }) {
  const { actions, derived } = useController();
  void uiLang.value;
  const embedded = isEmbedded();
  const waiting = derived.teamWaiting.value;
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [shared, setShared] = useState<SentFile | null>(null);
  const [steps, setSteps] = useState<string[]>([]);
  const running = useRef(false);
  const progressRef = useRef<HTMLUListElement>(null);
  // Play the laptop's part goes once its first step shows: focus moves to the steps, in the sheet.
  useKeepFocus('team-batch-play', () => [progressRef.current]);
  const outRef = useInView(status || shared ? `${status}|${shared ? 'save' : ''}` : '');
  // Street maps go both ways with the reports (src/map/pack.ts): on unless the volunteer turns it off.
  const areas = mapAreas.value;
  const [swap, setSwap] = useState(true);
  const withMaps = async () => (swap ? phoneMaps(areas) : { maps: undefined, sent: 0, left: 0 });
  const made = (f: { count: number; left: number; text: string }, m: { sent: number; left: number }) =>
    `${count(f.count, ['report', 'reports'], ['informe', 'informes'])}${m.sent ? L(` and ${areaCount(m.sent)}`, ` y ${areaCount(m.sent)}`) : ''}, ${fileSize(f.text.length)}.${
      m.left ? L(` ${m.left} more saved map area${m.left === 1 ? '' : 's'} didn't fit: send them from Ready for the field.`, ` ${m.left} área(s) de mapa más no cupieron: envíelas desde Listo para salir.`) : ''
    }${f.left ? L(` ${f.left} more wait for the next file.`, ` ${f.left} más esperan al siguiente archivo.`) : ''}`;

  const make = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const m = await withMaps();
      const f = await actions.teamBatchFile(m.maps);
      if (!f) return setStatus(L('No waiting report here has its photos and note on this device any more.', 'Ningún informe en espera tiene ya sus fotos y nota en este dispositivo.'));
      const how = await sendFile(f.text, f.name);
      setShared(how === 'saved' ? null : f);
      if (how === 'shared') setStatus(`${L('Sent:', 'Enviado:')} ${made(f, m)} ${L('When the laptop sends the results back, open them here.', 'Cuando la laptop devuelva los resultados, ábralos aquí.')}`);
      else if (how === 'saved') setStatus(`${L(`Saved as ${f.name}:`, `Guardado como ${f.name}:`)} ${made(f, m)} ${L('Send it to the laptop; open the results here.', 'Envíelo a la laptop; abra aquí los resultados.')}`);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const openResults = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > TEAM_FILE_MAX) return setStatus(L('That file is too large to be a results file.', 'Ese archivo es demasiado grande para ser de resultados.'));
    const res = await actions.openTeamFile(await file.text());
    if (res.ok && (res.kind === 'request' || res.kind === 'batch'))
      return setStatus(L('That is the file of reports. Open it on the laptop; open the results file here.', 'Ese es el archivo de informes. Ábralo en la laptop; aquí abra el de resultados.'));
    const m = teamOpenMessage(res);
    if (res.ok) {
      const maps = await mapsFromResult(res);
      actions.toast(m.kind, maps ? `${m.text} ${maps}` : m.text, 10000);
      onClose();
    } else setStatus(m.text);
  };

  /** The phone demo plays both parts: the laptop's own simulated Gemini Nano works through the queue, offline. */
  const play = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setSteps([]);
    try {
      const mp = await withMaps();
      const f = await actions.teamBatchFile(mp.maps);
      const opened = f ? await actions.openTeamFile(f.text) : null;
      if (!f || !opened?.ok || opened.kind !== 'batch') return setStatus(L('No waiting report here has its photos and note on this device any more.', 'Ningún informe en espera tiene ya sus fotos y nota en este dispositivo.'));
      setSteps([L(`1. This phone made one file: ${made(f, mp)}`, `1. Este teléfono hizo un archivo: ${made(f, mp)}`)]);
      const t0 = performance.now();
      const { results, noDevice } = await runBatch(actions, opened.batch.requests, { demoLaptop: true });
      if (noDevice || !results.length) return setStatus(noDevice ?? L('The laptop could not assess them.', 'La laptop no pudo evaluarlos.'));
      setSteps((s) => [
        ...s,
        L(
          `2. The team laptop's ${import.meta.env.VITE_DEMO === 'true' ? 'scripted AI, in place of Gemini Nano,' : 'Gemini Nano (simulated)'} assessed ${results.length} of ${opened.batch.requests.length}, one after another, in ${mins(performance.now() - t0)}: 0 B to the cloud.`,
          `2. ${import.meta.env.VITE_DEMO === 'true' ? 'La IA guionizada de la laptop, en lugar de Gemini Nano,' : 'Gemini Nano de la laptop (simulado)'} evaluó ${results.length} de ${opened.batch.requests.length}, uno tras otro, en ${mins(performance.now() - t0)}: 0 B a la nube.`,
        ),
      ]);
      const { buildTeamBatchResult } = await teamAssessChunk.load();
      const applied = await actions.openTeamFile(JSON.stringify(buildTeamBatchResult(opened.batch.incident.id, results)));
      const m = teamOpenMessage(applied);
      setSteps((s) => [...s, L(`3. The results came back in one file. ${m.text}`, `3. Los resultados volvieron en un archivo. ${m.text}`)]);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <Sheet
      id="team-batch-sheet"
      title={L('Send the waiting reports to a team laptop', 'Enviar los informes en espera a una laptop')}
      onClose={onClose}
      fallbackFocus={() => document.getElementById('my-reports-title')}
      actions={
        steps.length === 3 ? (
          <button type="button" class="btn btn--primary" onClick={onClose}>
            {L('Done', 'Listo')}
          </button>
        ) : (
          <>
            <ui-button data-agent-confirm={makesFile()}>
              <button
                type="button"
                class="btn btn--primary"
                disabled={embedded || waiting === 0}
                aria-disabled={busy ? 'true' : undefined}
                aria-busy={busy ? 'true' : undefined}
                onClick={() => void make()}
              >
                <Icon name="share" size={16} /> {L(`Make one file (${waiting})`, `Crear un archivo (${waiting})`)}
              </button>
            </ui-button>
            <button type="button" class="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
              <Icon name="upload" size={16} /> {L('Open the results', 'Abrir resultados')}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              class="sr-only"
              tabIndex={-1}
              aria-label={L('Results file from the team laptop', 'Archivo de resultados de la laptop del equipo')}
              onChange={(e) => {
                const input = e.target as HTMLInputElement;
                void openResults(input.files?.[0]).finally(() => (input.value = ''));
              }}
            />
          </>
        )
      }
    >
      <p>
        {L(
          `${count(waiting, ['report', 'reports'], ['informe', 'informes'])} on this phone ${waiting === 1 ? 'is' : 'are'} waiting for an assessment. A teammate's laptop with Gemini Nano can assess them all on its own device, with no signal and nothing sent to the cloud: take photos all day, assess them at base.`,
          `${count(waiting, ['report', 'reports'], ['informe', 'informes'])} en este teléfono ${waiting === 1 ? 'espera' : 'esperan'} una evaluación. La laptop de alguien del equipo con Gemini Nano puede evaluarlos todos en su propio dispositivo, sin señal y sin enviar nada a la nube: tome fotos todo el día y evalúe en la base.`,
        )}
      </p>
      {demo && steps.length === 0 && waiting > 0 && (
        <p class="team-demo">
          <button type="button" class="link-btn" aria-disabled={busy ? 'true' : undefined} data-focus-group="team-batch-play" onClick={() => void play()}>
            {L("Play the laptop's part (demo)", 'Hacer de laptop (demo)')}
          </button>
          {L(': one device does both ends, offline.', ': un solo dispositivo hace las dos partes, sin conexión.')}
        </p>
      )}
      {steps.length === 0 ? (
        <>
          <ol class="team-steps">
            <li>{L('Make one file and send it to the laptop: AirDrop, Quick Share, Bluetooth or a cable.', 'Cree un archivo y envíelo a la laptop: AirDrop, Quick Share, Bluetooth o un cable.')}</li>
            <li>
              {L(
                'On the laptop, in Lantern: Command → Hand off → Import a file → Assess all. A laptop watching its Downloads folder starts on its own.',
                'En la laptop, en Lantern: Coordinación → Entregar → Importar un archivo → Evaluar todos. Una laptop que vigila su carpeta de descargas empieza sola.',
              )}
            </li>
            <li>{L('Send the results file back and open it here. Each report gets its assessment and syncs.', 'Devuelva el archivo de resultados y ábralo aquí. Cada informe recibe su evaluación y se sincroniza.')}</li>
          </ol>
          <label class="team-maps">
            <input type="checkbox" checked={swap} onChange={(e) => setSwap((e.target as HTMLInputElement).checked)} />
            <span>
              <strong>{areas.length ? L('Swap saved street maps', 'Intercambiar mapas guardados') : L("Get the laptop's saved street maps", 'Recibir los mapas guardados de la laptop')}</strong>
              <span class="muted">
                {areas.length
                  ? L(
                      `This phone's ${areaCount(areas.length)} (${sizeText(areaBytes(areas))}) ${areas.length === 1 ? 'goes' : 'go'} with the reports; the laptop's that this phone lacks come back with the results.`,
                      `${areaCount(areas.length)} de este teléfono (${sizeText(areaBytes(areas))}) ${areas.length === 1 ? 'va' : 'van'} con los informes; las de la laptop que faltan aquí vuelven con los resultados.`,
                    )
                  : L('Any area the laptop has saved comes back with the results, so the street map here works with no signal.', 'Las áreas que la laptop tenga guardadas vuelven con los resultados, para que el mapa de aquí funcione sin señal.')}
              </span>
            </span>
          </label>
          <p class="team-warn">
            <Icon name="lock" size={15} />{' '}
            {L('The file holds the photos and your notes as typed, names included. Send it only to your team.', 'El archivo contiene las fotos y sus notas tal como las escribió, con nombres. Envíelo solo a su equipo.')}
          </p>
        </>
      ) : (
        <ul class="team-progress" ref={progressRef} tabIndex={-1} aria-label={L('Team laptop, step by step', 'Laptop del equipo, paso a paso')}>
          {steps.map((x) => (
            <li key={x}>
              <Icon name="check" size={15} /> {x}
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
              setStatus(L(`Saved as ${name}. Send it to the laptop; open the results here.`, `Guardado como ${name}. Envíelo a la laptop; abra aquí los resultados.`));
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

/**
 * Laptop side: a teammate's whole shift, assessed one report after another on this device's Gemini Nano,
 * offline, never the cloud. Nothing is kept; one file of results goes back.
 */
export function TeamBatchAssessSheet({ batch, skipped, onClose }: { batch: TeamBatch; skipped: number; onClose: () => void }) {
  const { actions } = useController();
  void uiLang.value;
  const embedded = isEmbedded();
  const [rows, setRows] = useState<Row[]>(() => batch.requests.map((r) => ({ id: r.reportId, area: r.area, photos: r.photos.length, state: 'waiting' })));
  const [phase, setPhase] = useState<'ready' | 'running' | 'done'>('ready');
  const [took, setTook] = useState(0);
  const [note, setNote] = useState('');
  const [sent, setSent] = useState('');
  const [shared, setShared] = useState<SentFile | null>(null);
  const results = useRef(new Map<string, TeamResult>());
  const stop = useRef(false);
  const running = useRef(false);
  const outRef = useInView(sent || shared ? `${sent}|${shared ? 'save' : ''}` : '');
  useEffect(() => () => void (stop.current = true), []);
  // The phone's saved street maps came with its reports: kept here at once, so this laptop's map works offline too.
  const [mapsIn, setMapsIn] = useState(batch.maps?.pack ? L('Saving the phone’s street maps here…', 'Guardando aquí los mapas del teléfono…') : '');
  useEffect(() => {
    if (!batch.maps?.pack) return;
    let live = true;
    void importMapsFrom(batch.maps.pack).then((r) => live && setMapsIn(mapsMessage(r, 'phone')));
    return () => void (live = false);
  }, []);
  // And the phone asked for this laptop's: the saved areas it doesn't have go back with the results.
  const missing = batch.maps?.have ? missingFrom(mapAreas.value, batch.maps.have) : [];
  const [mapsBack, setMapsBack] = useState(true);
  // Run and Stop swap places as a run starts and ends: keyboard focus goes to whichever is there.
  const runRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  useKeepFocus('batch-actions', () => [stopRef.current, sendRef.current, runRef.current]);
  const done = rows.filter((r) => r.state === 'done').length;
  const failed = rows.filter((r) => r.state === 'failed').length;
  const photos = rows.reduce((a, r) => a + r.photos, 0);

  const run = async () => {
    if (running.current) return;
    running.current = true;
    stop.current = false;
    setPhase('running');
    setNote('');
    const t0 = performance.now();
    const todo = batch.requests.filter((r) => !results.current.has(r.reportId));
    const out = await runBatch(actions, todo, {
      stop: () => stop.current,
      onRow: (id, patch) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r))),
    });
    for (const r of out.results) results.current.set(r.reportId, r);
    setTook((t) => t + (performance.now() - t0));
    if (out.noDevice) setNote(out.noDevice);
    running.current = false;
    setPhase(results.current.size ? 'done' : 'ready');
  };

  const sendBack = async () => {
    const { buildTeamBatchResult, teamBatchFileName } = await teamAssessChunk.load();
    const list = [...results.current.values()];
    const maps = mapsBack ? await laptopMaps(batch.maps?.have) : { sent: 0 };
    const file = { text: JSON.stringify(buildTeamBatchResult(batch.incident.id, list, new Date(), maps.pack)), name: teamBatchFileName('result', list.length) };
    const how = await sendFile(file.text, file.name);
    setShared(how === 'saved' ? null : file);
    const withMaps = maps.sent ? L(` With it: ${areaCount(maps.sent)}.`, ` Con él: ${areaCount(maps.sent)}.`) : '';
    if (how !== 'cancelled')
      setSent(
        (how === 'shared'
          ? L('Sent. Your teammate opens it from the same sheet on their phone.', 'Enviado. Su compañero lo abre desde la misma hoja en su teléfono.')
          : L(`Saved as ${file.name}. Send it to your teammate's phone.`, `Guardado como ${file.name}. Envíelo al teléfono de su compañero.`)) + withMaps,
      );
  };

  return (
    <Sheet
      id="team-batch-assess"
      title={L("A teammate's reports to assess", 'Informes del equipo para evaluar')}
      onClose={onClose}
      actions={
        phase === 'running' ? (
          <button type="button" class="btn" ref={stopRef} data-focus-group="batch-actions" onClick={() => (stop.current = true)}>
            {L('Stop after this one', 'Parar tras este')}
          </button>
        ) : (
          <>
            {done > 0 && (
              <button type="button" class="btn btn--primary" ref={sendRef} data-focus-group="batch-actions" disabled={embedded} onClick={() => void sendBack()}>
                <Icon name="share" size={16} /> {L(`Send ${done} result${done === 1 ? '' : 's'} back`, `Devolver ${done} resultado${done === 1 ? '' : 's'}`)}
              </button>
            )}
            {done + failed < rows.length || failed > 0 ? (
              <button type="button" class={`btn${done ? '' : ' btn--primary'}`} ref={runRef} data-focus-group="batch-actions" onClick={() => void run()}>
                <Icon name="chip" size={16} /> {done + failed === 0 ? L('Assess all on this device', 'Evaluar todos aquí') : L('Assess the rest', 'Evaluar el resto')}
              </button>
            ) : (
              <button type="button" class="btn" onClick={onClose}>
                {L('Done', 'Listo')}
              </button>
            )}
          </>
        )
      }
    >
      <p>
        {L(
          `${batch.incident.name}: ${count(rows.length, ['report', 'reports'], ['informe', 'informes'])}, ${count(photos, ['photo', 'photos'], ['foto', 'fotos'])}. ${import.meta.env.VITE_DEMO === 'true' ? 'Scripted AI, in place of Gemini Nano,' : 'Gemini Nano'} assesses them one after another on this device, with no signal needed; nothing goes to the cloud, and Lantern keeps nothing here once you close this.`,
          `${batch.incident.name}: ${count(rows.length, ['report', 'reports'], ['informe', 'informes'])}, ${count(photos, ['photo', 'photos'], ['foto', 'fotos'])}. ${import.meta.env.VITE_DEMO === 'true' ? 'La IA guionizada, en lugar de Gemini Nano,' : 'Gemini Nano'} los evalúa uno tras otro en este dispositivo, sin señal; nada va a la nube y Lantern no guarda nada aquí al cerrar esto.`,
        )}
        {skipped ? L(` ${skipped} in the file weren't valid and were left out.`, ` ${skipped} del archivo no eran válidos y se omitieron.`) : ''}
      </p>
      <div class="batch-progress">
        <progress max={rows.length} value={done + failed} aria-label={L('Reports assessed', 'Informes evaluados')} />
        <span class="muted" role="status">
          {L(`${done} of ${rows.length} assessed`, `${done} de ${rows.length} evaluados`)}
          {failed ? L(` · ${failed} failed`, ` · ${failed} fallaron`) : ''}
          {took ? ` · ${mins(took)} · ${L('0 B to the cloud', '0 B a la nube')}` : ''}
        </span>
      </div>
      <ol class="batch-list">
        {rows.map((r, i) => (
          <li key={r.id} class={`batch-row is-${r.state}`}>
            <span class="batch-row__n">{i + 1}</span>
            <span class="batch-row__what">
              {r.area || L('No street given', 'Sin calle')}
              <span class="muted"> · {count(r.photos, ['photo', 'photos'], ['foto', 'fotos'])}</span>
              {r.message && <span class="batch-row__err">{r.message}</span>}
            </span>
            <span class="batch-row__state">
              {r.state === 'done' && r.level ? (
                <>
                  <SeverityChip level={r.level} />
                  <span class="muted">{secs(r.ms ?? 0)}</span>
                </>
              ) : r.state === 'running' ? (
                <Spinner label={L('Assessing', 'Evaluando')} />
              ) : r.state === 'failed' ? (
                <span class="error">{L('Failed', 'Falló')}</span>
              ) : (
                <span class="muted">{L('Waiting', 'En espera')}</span>
              )}
            </span>
          </li>
        ))}
      </ol>
      {note && <p class="error">{note}</p>}
      {mapsIn && (
        <p class="team-maps-in muted" role="status">
          <Icon name="layers" size={15} /> {mapsIn}
        </p>
      )}
      {phase !== 'running' && done > 0 && missing.length > 0 && (
        <label class="team-maps">
          <input type="checkbox" checked={mapsBack} onChange={(e) => setMapsBack((e.target as HTMLInputElement).checked)} />
          <span>
            <strong>{L("Send this laptop's saved street maps too", 'Enviar también los mapas guardados de esta laptop')}</strong>
            <span class="muted">
              {L(`${areaCount(missing.length)} the phone doesn't have, ${sizeText(areaBytes(missing))}: its map then works there with no signal.`, `${areaCount(missing.length)} que el teléfono no tiene, ${sizeText(areaBytes(missing))}: así su mapa funciona sin señal.`)}
            </span>
          </span>
        </label>
      )}
      {phase !== 'running' && done > 0 && (
        <p class="muted">
          {L(
            'The results file holds each assessment and the names found in each note, so the phone can hide them: no photos, no note text.',
            'El archivo de resultados contiene cada evaluación y los nombres hallados en cada nota, para que el teléfono los oculte: sin fotos ni el texto de las notas.',
          )}
        </p>
      )}
      <div ref={outRef}>
        {shared && (
          <SaveInstead
            file={shared}
            onSaved={(name) => {
              setShared(null);
              setSent(L(`Saved as ${name}. Send it to your teammate's phone.`, `Guardado como ${name}. Envíelo al teléfono de su compañero.`));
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

// ---------- a watched folder: the laptop picks up teammates' files by itself ----------

/**
 * Laptop side, hands-free: Lantern watches a folder this person picks (Downloads, where AirDrop and Quick Share
 * put files) for team-laptop request files. Each new one is assessed on this device's Gemini Nano, offline, and
 * its results file is written beside it (lantern-assess-… → lantern-result-…), ready to send back. A request
 * with a results file beside it is done, so nothing is assessed twice. Watching lasts while Lantern is open.
 */
export interface Inbox {
  folder: string;
  files: number;
  assessed: number;
  failed: number;
  /** What it is doing now, in words; empty while it waits. */
  now: string;
  /** The last results file written. */
  last?: string;
  /** Saved map areas that came with phones' files and are now kept here. */
  maps: number;
  /** Why it is held (no Gemini Nano yet, lost access). */
  problem?: string;
}
export const inbox = signal<Inbox | null>(null);
let watched: FileSystemDirectoryHandle | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const handled = new Set<string>();
const REQUEST_FILE = /^lantern-assess-.+\.json$/i;

type DirPicker = { showDirectoryPicker(o: { id?: string; mode?: 'read' | 'readwrite' }): Promise<FileSystemDirectoryHandle> };
type DirEntries = { entries(): AsyncIterable<[string, FileSystemHandle]> };

/** A desktop browser that lets a page read and write a folder the person picks (Chrome and Edge). */
export const canWatchFolder = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window && !isEmbedded();

const setInbox = (patch: Partial<Inbox>) => inbox.value && (inbox.value = { ...inbox.value, ...patch });

export async function watchFolder(actions: Actions): Promise<'started' | 'cancelled' | 'failed'> {
  let dir: FileSystemDirectoryHandle;
  try {
    dir = await (window as unknown as DirPicker).showDirectoryPicker({ id: 'lantern-team-inbox', mode: 'readwrite' });
  } catch (e) {
    return e instanceof DOMException && e.name === 'AbortError' ? 'cancelled' : 'failed';
  }
  stopWatching();
  watched = dir;
  inbox.value = { folder: dir.name, files: 0, assessed: 0, failed: 0, maps: 0, now: '' };
  const tick = async () => {
    if (watched !== dir) return;
    try {
      await scan(dir, actions);
    } catch {
      setInbox({ problem: L('Lantern lost access to the folder. Choose it again.', 'Lantern perdió el acceso a la carpeta. Elíjala de nuevo.'), now: '' });
      watched = null;
      return;
    }
    if (watched === dir) timer = setTimeout(() => void tick(), 4000);
  };
  void tick();
  return 'started';
}

export function stopWatching() {
  watched = null;
  clearTimeout(timer);
  inbox.value = null;
}

async function writeFile(dir: FileSystemDirectoryHandle, name: string, text: string) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(text);
  await w.close();
}

async function scan(dir: FileSystemDirectoryHandle, actions: Actions) {
  const names = new Set<string>();
  const todo: [string, FileSystemFileHandle][] = [];
  for await (const [name, h] of (dir as unknown as DirEntries).entries()) {
    names.add(name);
    if (h.kind === 'file' && REQUEST_FILE.test(name)) todo.push([name, h as FileSystemFileHandle]);
  }
  for (const [name, h] of todo.sort((a, b) => a[0].localeCompare(b[0]))) {
    if (watched !== dir) return;
    const out = name.replace(/^lantern-assess-/i, 'lantern-result-');
    if (names.has(out)) continue;
    const f = await h.getFile();
    const key = `${name}|${f.lastModified}|${f.size}`;
    if (handled.has(key)) continue;
    handled.add(key);
    if (f.size > TEAM_FILE_MAX) continue;
    const opened = await actions.openTeamFile(await f.text());
    if (!opened.ok || (opened.kind !== 'request' && opened.kind !== 'batch')) continue;
    const requests = opened.kind === 'request' ? [opened.request] : opened.batch.requests;
    const maps = opened.kind === 'batch' ? opened.batch.maps : undefined;
    setInbox({ problem: undefined });
    let n = 0;
    const res = await runBatch(actions, requests, {
      stop: () => watched !== dir,
      onRow: (_id, row) => {
        if (row.state === 'running') setInbox({ now: L(`Assessing ${name}: ${++n} of ${requests.length}`, `Evaluando ${name}: ${++n} de ${requests.length}`) });
      },
    });
    if (res.noDevice) {
      // Gemini Nano isn't ready: try this file again on a later look, once it is.
      handled.delete(key);
      setInbox({ now: '', problem: res.noDevice });
      return;
    }
    const failed = requests.length - res.results.length;
    // The phone's saved maps are kept here; this laptop's that the phone lacks go back with the results.
    const got = maps?.pack ? await importMapsFrom(maps.pack) : null;
    if (res.results.length) {
      const { buildTeamBatchResult } = await teamAssessChunk.load();
      const back = opened.kind === 'batch' ? await laptopMaps(maps?.have) : { sent: 0 };
      const text =
        opened.kind === 'request'
          ? JSON.stringify(res.results[0])
          : JSON.stringify(buildTeamBatchResult(opened.batch.incident.id, res.results, new Date(), back.pack));
      await writeFile(dir, out, text);
      setInbox({ last: out });
    }
    const ib = inbox.value;
    setInbox({
      now: '',
      files: (ib?.files ?? 0) + 1,
      assessed: (ib?.assessed ?? 0) + res.results.length,
      failed: (ib?.failed ?? 0) + failed,
      maps: (ib?.maps ?? 0) + (got && 'added' in got ? got.added : 0),
    });
  }
}

/** Command → Hand off, on a laptop: the watched folder's state, in a line or two. */
export function InboxStatus() {
  void uiLang.value;
  const ib = inbox.value;
  if (!ib) return null;
  return (
    <div class="inbox" role="status">
      <p>
        <Icon name="radio" size={15} /> <strong>{L(`Watching “${ib.folder}”`, `Vigilando «${ib.folder}»`)}</strong>
        {' · '}
        {ib.now ||
          L(
            `${count(ib.assessed, ['report', 'reports'], ['informe', 'informes'])} assessed from ${count(ib.files, ['file', 'files'], ['archivo', 'archivos'])}`,
            `${count(ib.assessed, ['report', 'reports'], ['informe', 'informes'])} evaluados de ${count(ib.files, ['file', 'files'], ['archivo', 'archivos'])}`,
          )}
        {ib.failed ? L(` · ${ib.failed} failed (open its file here to try again)`, ` · ${ib.failed} fallaron (abra su archivo aquí para reintentar)`) : ''}
        {ib.maps ? L(` · ${areaCount(ib.maps)} saved here from phones`, ` · ${areaCount(ib.maps)} guardadas aquí desde teléfonos`) : ''}
      </p>
      {ib.last && <p class="muted">{L(`Wrote ${ib.last}: send it back to the phone.`, `Se escribió ${ib.last}: envíelo de vuelta al teléfono.`)}</p>}
      {ib.problem && <p class="error">{ib.problem}</p>}
    </div>
  );
}
