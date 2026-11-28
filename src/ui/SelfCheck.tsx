import { useEffect, useRef, useState } from 'preact/hooks';
import { useKeepFocus } from './keepFocus';
import { namesFound, selfCheckCases, selfCheckLines, summarize, triageQuality, type SampleEntry, type SelfCheckCase, type SelfCheckRow } from '../ai/selfcheck';
import { blobToBase64 } from '../data/photos';
import { L, label as levelLabel } from '../i18n';
import { useController } from './context';
import { Icon } from './icons';
import { Spinner } from './parts';

/**
 * Diagnostics' on-device check (loaded on demand): Lantern's bundled samples through the triage
 * prompt on this device's Gemini Nano only, one at a time, with a Stop button. The rows show here;
 * the lines go into the Diagnostics report for pasting. See ai/selfcheck.ts.
 */

async function loadSamples(): Promise<{ cases: SelfCheckCase[]; photos: Map<string, string> }> {
  const res = await fetch('samples/manifest.json');
  if (!res.ok) throw new Error(String(res.status));
  const samples = ((await res.json()) as { samples?: SampleEntry[] }).samples ?? [];
  const cases = selfCheckCases(samples);
  if (!cases.length) throw new Error('no samples');
  const photos = new Map<string, string>();
  for (const s of samples) {
    const img = await fetch(`samples/${s.file}`);
    if (!img.ok) throw new Error(String(img.status));
    photos.set(s.file, await blobToBase64(await img.blob()));
  }
  return { cases, photos };
}

// Run 92: in the demo the check runs scripted AI, so its times are scripted, and say so.
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s${import.meta.env.VITE_DEMO === 'true' ? L(' (scripted)', ' (guionizado)') : ''}`;

function RowView({ row, running }: { row: SelfCheckRow; running: boolean }) {
  const c = row.case;
  const name = `${L(c.label, c.label_es ?? c.label)}${c.lang === 'es' ? ` · ${L('Spanish note', 'nota en español')}` : ''}`;
  const run = row.run;
  if (!run)
    return (
      <li class="selfcheck__row">
        {running ? <Spinner label={L('Checking', 'Comprobando')} /> : <span class="selfcheck__dot" aria-hidden="true" />}
        <span>
          <strong>{name}</strong> <span class="muted">{running ? L('on this device…', 'en este dispositivo…') : L('not run', 'sin ejecutar')}</span>
        </span>
      </li>
    );
  if (!run.ok || !run.triage)
    return (
      <li class="selfcheck__row is-bad">
        <Icon name="alert" size={15} />
        <span>
          <strong>{name}</strong> <span class="muted">{secs(run.ms)}</span> · {L('failed', 'falló')}
          {run.raw !== null && triageQuality(run.raw).quality === 'invalid' ? ` · ${L('no usable JSON', 'sin JSON utilizable')}` : run.cause ? ` · ${run.cause}` : ''}
        </span>
      </li>
    );
  const t = run.triage;
  const q = run.raw !== null ? triageQuality(run.raw).quality : 'clean';
  const same = !c.reference || t.damageLevel === c.reference;
  return (
    <li class={`selfcheck__row ${same ? 'is-ok' : 'is-differs'}`}>
      <Icon name={same ? 'check' : 'alert'} size={15} />
      <span>
        <strong>{name}</strong> <span class="muted">{secs(run.ms)}</span> · {levelLabel(t.damageLevel)}
        {!same && c.reference && ` (${L('reference', 'referencia')}: ${levelLabel(c.reference)})`} · JSON{' '}
        {q === 'clean' ? L('clean', 'limpio') : L('repaired', 'reparado')} · {L('names', 'nombres')} {namesFound(c, t)}/{c.names.length}
      </span>
    </li>
  );
}

/** Formats the check's report lines when the report is built, so "N min ago" stays true. */
export type SelfCheckFormat = (now: number) => string[];

export function OnDeviceCheck({ demo, onLines }: { demo: boolean; onLines: (format: SelfCheckFormat) => void }) {
  const { actions } = useController();
  const [rows, setRows] = useState<SelfCheckRow[]>([]);
  const [current, setCurrent] = useState(-1);
  const [phase, setPhase] = useState<'loading' | 'running' | 'done' | 'error'>('loading');
  const stop = useRef<AbortController | null>(null);
  const root = useRef<HTMLDivElement>(null);
  // The opener, Stop and Run the check again each go when pressed: a keyboard user lands on the check.
  useKeepFocus('selfcheck', () => [root.current]);

  const start = async () => {
    const ac = new AbortController();
    stop.current = ac;
    setPhase('loading');
    setRows([]);
    let loaded: Awaited<ReturnType<typeof loadSamples>>;
    try {
      loaded = await loadSamples();
    } catch {
      setPhase('error');
      return;
    }
    // Each sample goes with its drawing: the check runs only where Lantern routes to Gemini Nano,
    // which means text and image input (a text-only device shows in the report's capability lines).
    let list: SelfCheckRow[] = loaded.cases.map((c) => ({ case: c, photos: loaded.photos.has(c.file) ? 1 : 0 }));
    setRows(list);
    setPhase('running');
    const at = Date.now();
    for (let i = 0; i < list.length; i++) {
      if (ac.signal.aborted) break;
      setCurrent(i);
      const c = list[i].case;
      const base64 = loaded.photos.get(c.file);
      const run = await actions.checkOnDevice({ note: c.note, lang: c.lang, photos: base64 ? [{ base64, ...(c.hint ? { hint: c.hint } : {}) }] : [] }, ac.signal);
      if (ac.signal.aborted && !run.ok) break; // the stopped run is reported as not run
      list = list.map((r, j) => (j === i ? { ...r, run } : r));
      setRows(list);
    }
    setCurrent(-1);
    setPhase('done');
    stop.current = null;
    const done = list;
    const stopped = ac.signal.aborted;
    onLines((now) => selfCheckLines(done, { simulated: demo, stopped, at, now }));
  };

  useEffect(() => {
    void start();
    return () => stop.current?.abort();
  }, []);

  const s = summarize(rows);
  return (
    <div class="selfcheck" ref={root} tabIndex={-1} role="group" aria-label={L('On-device check', 'Comprobación en el dispositivo')}>
      {demo && (
        <p class="muted team-demo">
          {L("This demo's Gemini Nano is simulated: the check shows how it works, not how a real device does.", 'El Gemini Nano de esta demo es simulado: la comprobación muestra cómo funciona, no cómo responde un dispositivo real.')}
        </p>
      )}
      {phase === 'loading' && (
        <p class="muted">
          <Spinner /> {L('Loading the bundled samples…', 'Cargando los ejemplos incluidos…')}
        </p>
      )}
      {phase === 'error' && (
        <p class="error" role="alert">
          {L("Couldn't load the bundled samples. Try again once online.", 'No se pudieron cargar los ejemplos incluidos. Vuelva a intentarlo con conexión.')}
        </p>
      )}
      {rows.length > 0 && (
        <ul class="selfcheck__rows" aria-label={L('On-device check, sample by sample', 'Comprobación en el dispositivo, ejemplo por ejemplo')}>
          {rows.map((r, i) => (
            <RowView key={`${r.case.file}-${r.case.lang}`} row={r} running={phase === 'running' && i === current} />
          ))}
        </ul>
      )}
      {phase === 'running' && (
        <div class="btn-row">
          <button type="button" class="btn btn--sm btn--ghost" data-focus-group="selfcheck" onClick={() => stop.current?.abort()}>
            {L('Stop', 'Detener')}
          </button>
        </div>
      )}
      {phase === 'done' && (
        <p class="muted" role="status">
          {L(
            `Done: ${s.answered} of ${rows.length} answered on this device, ${s.matches} of ${s.compared} at the reference level. The lines are in the report below; nothing was kept.`,
            `Listo: ${s.answered} de ${rows.length} respondidos en este dispositivo, ${s.matches} de ${s.compared} en el nivel de referencia. Las líneas están en el informe de abajo; no se guardó nada.`,
          )}
        </p>
      )}
      {(phase === 'done' || phase === 'error') && (
        <div class="btn-row">
          <button type="button" class="btn btn--sm" data-focus-group="selfcheck" onClick={() => void start()}>
            <Icon name="refresh" size={15} /> {L('Run the check again', 'Repetir la comprobación')}
          </button>
        </div>
      )}
    </div>
  );
}
