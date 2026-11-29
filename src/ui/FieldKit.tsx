/**
 * Ready for the field: one card that says whether this device has what a volunteer needs before leaving
 * signal, with the one tap that fixes each item. Lantern installed for offline use, Gemini Nano on the device,
 * the area's street map saved, automatic GPS, signed in, every report sent, and storage the browser keeps.
 * Loads after the first screen (src/ui/mapLoad.tsx).
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { L } from '../i18n';
import { buildMapPack, importMapPack, MAP_FILE_MAX_BYTES, MAP_PACK_MAX, mapFileName, parseMapFile, type MapPackError } from '../map/pack';
import { mapAreas, MapError, removeArea, saveArea, type MapErrorCode, type Progress } from '../map/store';
import { bboxAround, bboxKm, MAX_BYTES, MAX_TILES, saveCount, saveEstimate, sizeText, type Bbox } from '../map/tiles';
import { autoGps, setAutoGps } from './autoGps';
import { useController } from './context';
import { isEmbedded } from './frame';
import { Icon } from './icons';
import { mapChunk, useChunk } from './mapLoad';
import { Card, Spinner } from './parts';
import { sendFile } from './sendFile';
import { Sheet } from './Sheet';
import { checkVoice, getVoicePacks, voicePacks } from './voice';
import css from './fieldKit.css?inline';

if (typeof document !== 'undefined' && !document.querySelector('style[data-field-kit]')) {
  const st = document.createElement('style');
  st.dataset.fieldKit = '';
  st.textContent = css;
  document.head.append(st);
}

type Mark = 'ok' | 'todo' | 'info';
type Perm = 'granted' | 'prompt' | 'denied' | 'unknown';

/** Reading navigator.serviceWorker throws in a sandboxed frame without allow-same-origin (a preview page). */
function swContainer(): ServiceWorkerContainer | undefined {
  try {
    return typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  } catch {
    return undefined;
  }
}

function useSwReady(): boolean {
  const sw = swContainer();
  const [ready, setReady] = useState(!!sw?.controller);
  useEffect(() => {
    if (!sw) return;
    const on = () => setReady(!!sw.controller);
    sw.addEventListener('controllerchange', on);
    return () => sw.removeEventListener('controllerchange', on);
  }, []);
  return ready;
}

function useGeoPerm(): [Perm, () => void] {
  const [perm, setPerm] = useState<Perm>('unknown');
  const [n, bump] = useState(0);
  useEffect(() => {
    let status: PermissionStatus | undefined;
    const sync = () => status && setPerm(status.state as Perm);
    navigator.permissions?.query({ name: 'geolocation' }).then(
      (s) => {
        status = s;
        sync();
        s.addEventListener('change', sync);
      },
      () => {},
    );
    return () => status?.removeEventListener('change', sync);
  }, [n]);
  return [perm, () => bump((v) => v + 1)];
}

function useStorage(): { persisted: boolean | null; freeBytes?: number; usedBytes?: number; ask: () => void } {
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [est, setEst] = useState<{ freeBytes?: number; usedBytes?: number }>({});
  const s = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  const areas = mapAreas.value;
  useEffect(() => {
    void s?.persisted?.().then(setPersisted, () => setPersisted(false));
    void s?.estimate?.().then(
      (e) => setEst({ usedBytes: e.usage, freeBytes: e.quota !== undefined && e.usage !== undefined ? e.quota - e.usage : undefined }),
      () => {},
    );
  }, [areas]);
  return { persisted, ...est, ask: () => void s?.persist?.().then(setPersisted, () => {}) };
}

export function FieldKit() {
  const { state, derived, actions } = useController();
  const sw = useSwReady();
  const [perm, recheck] = useGeoPerm();
  const storage = useStorage();
  const [sheet, setSheet] = useState(false);
  const [open, setOpen] = useState(true);
  const areas = mapAreas.value;
  const device = state.device.value;
  const progress = state.downloadProgress.value;
  const pending = derived.pendingSync.value;
  const embedded = isEmbedded();
  const packs = voicePacks.value;
  const [voiceFailed, setVoiceFailed] = useState(false);
  useEffect(() => {
    void checkVoice('en');
    void checkVoice('es');
  }, []);
  // Chrome's speech packs for the note languages it can recognize on the device; none, and there's no line for it.
  const voiceLangs = (['en', 'es'] as const).filter((l) => packs[l] === 'available' || packs[l] === 'downloadable' || packs[l] === 'downloading');
  const voiceToGet = voiceLangs.filter((l) => packs[l] === 'downloadable');
  const voiceWords = voiceLangs.map((l) => (l === 'en' ? L('English', 'inglés') : L('Spanish', 'español'))).join(L(' and ', ' y '));
  const getVoice = async () => {
    setVoiceFailed(false);
    setVoiceFailed(!(await getVoicePacks(voiceToGet)));
  };

  const allowGps = () =>
    navigator.geolocation?.getCurrentPosition(
      () => {
        setAutoGps(true);
        recheck();
      },
      () => recheck(),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60_000 },
    );

  const items: { id: string; mark: Mark; title: string; detail: string; action?: ComponentChildren }[] = [
    {
      id: 'offline',
      mark: sw ? 'ok' : embedded ? 'info' : 'todo',
      title: L('Lantern works with no signal', 'Lantern funciona sin señal'),
      detail: sw
        ? L('The app is saved on this device.', 'La aplicación está guardada en este dispositivo.')
        : embedded
          ? L('Inside a preview frame Lantern can’t install for offline use. Open it on its own to.', 'Dentro de un marco de vista previa Lantern no se instala para usarse sin conexión. Ábrala por separado.')
          : L('Still saving the app for offline use: reload once while you have signal.', 'Todavía se está guardando la aplicación: vuelva a cargar una vez con señal.'),
    },
    device === 'available'
      ? { id: 'nano', mark: 'ok', title: L('Gemini Nano is on this device', 'Gemini Nano está en este dispositivo'), detail: L('Photos and notes are read here, no signal needed.', 'Las fotos y notas se leen aquí, sin señal.') }
      : device === 'downloadable' || device === 'downloading'
        ? {
            id: 'nano',
            mark: 'todo',
            title: L('Download Gemini Nano', 'Descargue Gemini Nano'),
            detail:
              device === 'downloading'
                ? L(`Downloading… ${progress !== null ? `${Math.round(progress * 100)}%` : ''}`, `Descargando… ${progress !== null ? `${Math.round(progress * 100)}%` : ''}`)
                : L('Chrome’s built-in model reads damage on the device. Download it over Wi-Fi, once.', 'El modelo integrado de Chrome evalúa los daños en el dispositivo. Descárguelo una vez, con Wi-Fi.'),
            action:
              device === 'downloadable' ? (
                <button type="button" class="btn btn--sm" onClick={() => void actions.enableOnDevice()}>
                  <Icon name="download" size={15} />
                  {L('Download', 'Descargar')}
                </button>
              ) : (
                <Spinner />
              ),
          }
        : {
            id: 'nano',
            mark: 'info',
            title: L('No built-in model in this browser', 'Este navegador no tiene modelo integrado'),
            detail: L('With no signal, reports wait for it, and you can make the call yourself.', 'Sin señal, los informes esperan y usted puede dar su propia evaluación.'),
          },
    ...(voiceLangs.length
      ? [
          voiceLangs.some((l) => packs[l] === 'downloading')
            ? { id: 'voice', mark: 'todo' as Mark, title: L('Getting voice notes', 'Descargando las notas de voz'), detail: L('Downloading Chrome’s speech pack…', 'Descargando el paquete de voz de Chrome…'), action: <Spinner /> }
            : voiceToGet.length
              ? {
                  id: 'voice',
                  mark: 'todo' as Mark,
                  title: L('Get voice notes', 'Active las notas de voz'),
                  detail: voiceFailed
                    ? L('The speech pack didn’t download. Try again where there’s signal.', 'El paquete de voz no se descargó. Inténtelo de nuevo donde haya señal.')
                    : L(`Speak notes instead of typing, with no signal: Chrome downloads its speech pack (${voiceWords}) once.`, `Dicte las notas en vez de escribirlas, sin señal: Chrome descarga su paquete de voz (${voiceWords}) una vez.`),
                  action: (
                    <button type="button" class="btn btn--sm" onClick={() => void getVoice()}>
                      <Icon name="mic" size={15} />
                      {L('Download', 'Descargar')}
                    </button>
                  ),
                }
              : {
                  id: 'voice',
                  mark: 'ok' as Mark,
                  title: L('Voice notes work with no signal', 'Las notas de voz funcionan sin señal'),
                  detail: L(`Press Speak by the note (${voiceWords}): Chrome turns speech into text on this device. No audio is sent or saved.`, `Pulse Hablar junto a la nota (${voiceWords}): Chrome convierte la voz en texto en este dispositivo. No se envía ni se guarda audio.`),
                },
        ]
      : []),
    {
      id: 'map',
      mark: areas.length ? 'ok' : 'todo',
      title: areas.length ? L('Street map saved for offline', 'Mapa de calles guardado') : L('Save the street map', 'Guarde el mapa de calles'),
      detail: areas.length
        ? L(
            `${areas.length === 1 ? '1 area' : `${areas.length} areas`}, ${sizeText(areas.reduce((s, a) => s + a.bytes, 0))}. Maps and street names work there with no signal.`,
            `${areas.length === 1 ? '1 área' : `${areas.length} áreas`}, ${sizeText(areas.reduce((s, a) => s + a.bytes, 0))}. Mapas y nombres de calles funcionan allí sin señal.`,
          )
        : L(
            'Save the area you’re going to, or open a teammate’s map file: the map and street names then work with no signal.',
            'Guarde el área adonde va, o abra el archivo de mapa de alguien del equipo: el mapa y los nombres de calles funcionarán sin señal.',
          ),
      action: (
        <button type="button" class="btn btn--sm" id="kit-map" onClick={() => setSheet(true)}>
          <Icon name={areas.length ? 'layers' : 'download'} size={15} />
          {areas.length ? L('Manage', 'Administrar') : L('Save area', 'Guardar área')}
        </button>
      ),
    },
    perm === 'denied'
      ? { id: 'gps', mark: 'info', title: L('Location is blocked', 'La ubicación está bloqueada'), detail: L('Reports go without GPS. Allow location for this site in the browser’s settings.', 'Los informes van sin GPS. Permita la ubicación para este sitio en la configuración del navegador.') }
      : perm === 'granted' && autoGps.value
        ? { id: 'gps', mark: 'ok', title: L('Automatic GPS is on', 'GPS automático activado'), detail: L('Each report takes its own fix as it starts.', 'Cada informe toma su ubicación al empezar.') }
        : {
            id: 'gps',
            mark: 'todo',
            title: L('Turn on automatic GPS', 'Active el GPS automático'),
            detail: L('Each report then gets its location without a tap. Works with no signal.', 'Así cada informe tendrá su ubicación sin tocar nada. Funciona sin señal.'),
            action: (
              <button type="button" class="btn btn--sm" onClick={allowGps}>
                <Icon name="pin" size={15} />
                {L('Turn on', 'Activar')}
              </button>
            ),
          },
    {
      id: 'sync',
      mark: pending === 0 ? 'ok' : 'todo',
      title: pending === 0 ? L('Every report has reached the team', 'Todos los informes llegaron al equipo') : L(`${pending} ${pending === 1 ? 'report waits' : 'reports wait'} for signal`, `${pending} ${pending === 1 ? 'informe espera' : 'informes esperan'} señal`),
      detail: pending === 0 ? (state.uid.value ? L('Signed in; new reports sync on their own.', 'Sesión iniciada; los nuevos informes se sincronizan solos.') : L('Signs in on its own once there is signal.', 'Inicia sesión sola cuando haya señal.')) : L('They send on their own once there is signal.', 'Se envían solos cuando haya señal.'),
    },
    {
      id: 'storage',
      mark: storage.persisted ? 'ok' : storage.persisted === null ? 'info' : 'todo',
      title: storage.persisted ? L('This browser keeps Lantern’s data', 'Este navegador conserva los datos de Lantern') : L('Keep Lantern’s data on this device', 'Conserve los datos de Lantern'),
      detail: `${storage.persisted ? L('It won’t be cleared to free space.', 'No se borrarán para liberar espacio.') : L('Otherwise the browser may clear saved reports and maps when space runs low.', 'Si no, el navegador puede borrar informes y mapas cuando falte espacio.')}${storage.freeBytes !== undefined ? L(` About ${sizeText(storage.freeBytes)} free.`, ` Unos ${sizeText(storage.freeBytes)} libres.`) : ''}`,
      action:
        storage.persisted === false ? (
          <button type="button" class="btn btn--sm" onClick={storage.ask}>
            <Icon name="lock" size={15} />
            {L('Keep', 'Conservar')}
          </button>
        ) : undefined,
    },
  ];
  const counted = items.filter((i) => i.mark !== 'info');
  const ok = counted.filter((i) => i.mark === 'ok').length;
  const all = ok === counted.length;

  return (
    <Card
      title={L('Ready for the field', 'Listo para salir')}
      icon="checkCircle"
      id="field-kit"
      class={`kit-card${all ? ' is-ready' : ''}`}
      actions={
        <button type="button" class="kit__toggle" aria-expanded={open} aria-controls="field-kit-list" onClick={() => setOpen(!open)}>
          <span class={`kit__score${all ? ' is-ready' : ''}`}>{all ? L('All set', 'Todo listo') : L(`${ok} of ${counted.length} ready`, `${ok} de ${counted.length} listos`)}</span>
          <Icon name="chevronDown" size={16} class={open ? 'is-open' : ''} />
        </button>
      }
    >
      {open && (
        <ul class="kit" id="field-kit-list">
          {items.map((i) => (
            <li key={i.id} class={`kit__item is-${i.mark}`}>
              <Icon name={i.mark === 'ok' ? 'checkCircle' : i.mark === 'todo' ? 'alert' : 'eye'} size={18} class="kit__mark" />
              <div class="kit__text">
                <strong>{i.title}</strong>
                <span class="muted">{i.detail}</span>
              </div>
              {i.action}
            </li>
          ))}
        </ul>
      )}
      {sheet && <AreaSheet onClose={() => setSheet(false)} />}
    </Card>
  );
}

const ERRORS: Record<MapErrorCode, () => string> = {
  too_big: () => L('Too big for one download (OpenFreeMap allows 3,000 squares or 50 MB at a time): zoom in, and save it in parts.', 'Demasiado grande para una descarga (OpenFreeMap permite 3.000 cuadros o 50 MB a la vez): acerque el mapa y guárdelo por partes.'),
  no_storage: () => L('This browser won’t keep files for Lantern here (a private window or a preview frame).', 'Este navegador no guarda archivos para Lantern aquí (una ventana privada o un marco de vista previa).'),
  offline: () => L('No signal: save the map while you still have it.', 'Sin señal: guarde el mapa mientras la tenga.'),
  server: () => L('The map server didn’t answer. Try again in a minute.', 'El servidor de mapas no respondió. Inténtelo en un minuto.'),
  aborted: () => L('Stopped. Nothing partial was kept.', 'Detenido. No se guardó nada a medias.'),
  full: () => L('This device is out of space: remove a saved area or free some space.', 'El dispositivo no tiene espacio: quite un área guardada o libere espacio.'),
};

const areaCount = (n: number) => (n === 1 ? L('1 map area', '1 área de mapa') : L(`${n} map areas`, `${n} áreas de mapa`));
const FILE_ERRORS: Record<MapPackError, () => string> = {
  not_json: () => L('That isn’t a Lantern map file.', 'Ese no es un archivo de mapa de Lantern.'),
  not_map_file: () => L('That isn’t a Lantern map file.', 'Ese no es un archivo de mapa de Lantern.'),
  newer_version: () => L('That map file is from a newer Lantern: reload this one once online, then open it again.', 'Ese archivo de mapa es de un Lantern más nuevo: recargue este con conexión y vuelva a abrirlo.'),
  too_big: () => L('That map file is too large to open here.', 'Ese archivo de mapa es demasiado grande para abrirlo aquí.'),
  bad_file: () => L('That map file is damaged: ask for it again.', 'Ese archivo de mapa está dañado: pídalo de nuevo.'),
};

/**
 * A teammate's map file (src/map/pack.ts), from this sheet or from Command → Hand off → Import a file: every part
 * checked, then kept on this device. No signal needed.
 */
export async function openMapText(text: string): Promise<{ ok: boolean; text: string }> {
  const p = parseMapFile(text);
  if (!p.ok) return { ok: false, text: FILE_ERRORS[p.error]() };
  try {
    const r = await importMapPack(p.pack);
    if (!r.added) return { ok: true, text: L('Those maps were already saved on this device.', 'Esos mapas ya estaban guardados en este dispositivo.') };
    return {
      ok: true,
      text: L(
        `Saved ${areaCount(r.added)} from the file (${sizeText(r.bytes)}): the street map and street names work there with no signal.`,
        `Se guardaron ${areaCount(r.added)} del archivo (${sizeText(r.bytes)}): el mapa y los nombres de calles funcionan allí sin señal.`,
      ),
    };
  } catch (e) {
    return { ok: false, text: ERRORS[e instanceof MapError ? e.code : 'no_storage']() };
  }
}

/** Where the area picker opens: the reports' area, a saved area, this device's fix, or the whole map. */
function useStart(): { center: [number, number]; zoom: number } | null {
  const { state } = useController();
  const [start, setStart] = useState<{ center: [number, number]; zoom: number } | null>(null);
  useEffect(() => {
    const pts = state.incidentReports.value.map((r) => r.location).filter((l): l is NonNullable<typeof l> => !!l);
    if (pts.length) return setStart({ center: [pts.reduce((s, p) => s + p.lng, 0) / pts.length, pts.reduce((s, p) => s + p.lat, 0) / pts.length], zoom: 13 });
    const a = mapAreas.value[0];
    if (a) return setStart({ center: [(a.bbox[0] + a.bbox[2]) / 2, (a.bbox[1] + a.bbox[3]) / 2], zoom: 13 });
    const world = () => setStart({ center: [-40, 25], zoom: 1.4 });
    if (!navigator.geolocation || !navigator.permissions) return world();
    navigator.permissions.query({ name: 'geolocation' }).then(
      (p) =>
        p.state === 'granted'
          ? navigator.geolocation.getCurrentPosition(
              (g) => setStart({ center: [g.coords.longitude, g.coords.latitude], zoom: 13 }),
              world,
              { timeout: 8000, maximumAge: 300_000 },
            )
          : world(),
      world,
    );
  }, []);
  return start;
}

function AreaSheet({ onClose }: { onClose: () => void }) {
  const start = useStart();
  const [noMap, setNoMap] = useState(false);
  const lib = useChunk(mapChunk, !noMap);
  const [view, setView] = useState<{ bbox: Bbox; zoom: number } | null>(null);
  const [run, setRun] = useState<Progress | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => () => ctl.current?.abort(), []);
  const areas = mapAreas.value;
  const fileRef = useRef<HTMLInputElement>(null);
  const [moving, setMoving] = useState(false);
  const embedded = isEmbedded();

  // One person saves the area at base; everyone else gets it by file, with no data of their own.
  const send = async () => {
    setMoving(true);
    setMsg(null);
    try {
      const built = await buildMapPack(areas, MAP_PACK_MAX);
      if (!built) return setMsg({ ok: false, text: ERRORS.no_storage() });
      const name = mapFileName(built.areas.length);
      const how = await sendFile(JSON.stringify(built.pack), name);
      if (how === 'cancelled') return;
      const left = built.left.length ? L(` ${areaCount(built.left.length)} more didn’t fit in one file: remove some and send again.`, ` ${areaCount(built.left.length)} más no cupieron en un archivo: quite algunas y envíe de nuevo.`) : '';
      setMsg({
        ok: true,
        text:
          (how === 'shared' ? L(`Sent: ${areaCount(built.areas.length)}, ${sizeText(built.bytes)}.`, `Enviado: ${areaCount(built.areas.length)}, ${sizeText(built.bytes)}.`) : L(`Saved as ${name}: ${areaCount(built.areas.length)}, ${sizeText(built.bytes)}.`, `Guardado como ${name}: ${areaCount(built.areas.length)}, ${sizeText(built.bytes)}.`)) +
          L(' On the other device: Ready for the field → Street map → Open a map file.', ' En el otro dispositivo: Listo para salir → Mapa de calles → Abrir un archivo de mapa.') +
          left,
      });
    } finally {
      setMoving(false);
    }
  };
  const open = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAP_FILE_MAX_BYTES) return setMsg({ ok: false, text: FILE_ERRORS.too_big() });
    setMoving(true);
    setMsg(null);
    try {
      setMsg(await openMapText(await f.text()));
    } finally {
      setMoving(false);
    }
  };

  const tiles = view ? saveCount(view.bbox) : 0;
  const est = view ? saveEstimate(view.bbox) : 0;
  const tooBig = tiles > MAX_TILES || est > MAX_BYTES;
  const km = view ? bboxKm(view.bbox) : null;

  const save = async (bbox: Bbox) => {
    ctl.current = new AbortController();
    setMsg(null);
    setRun({ done: 0, total: saveCount(bbox), bytes: 0 });
    try {
      const a = await saveArea(bbox, { signal: ctl.current.signal, onProgress: setRun });
      setMsg({ ok: true, text: L(`Saved: ${a.tiles} map squares, ${sizeText(a.bytes)}. This area now works with no signal.`, `Guardado: ${a.tiles} cuadros, ${sizeText(a.bytes)}. Esta área ya funciona sin señal.`) });
    } catch (e) {
      setMsg({ ok: false, text: ERRORS[e instanceof MapError ? e.code : 'server']() });
    } finally {
      setRun(null);
      ctl.current = null;
    }
  };
  // Without a map to pan (no WebGL): 5 km around this device's fix.
  const saveAroundMe = () =>
    navigator.geolocation?.getCurrentPosition(
      (g) => void save(bboxAround(g.coords.longitude, g.coords.latitude, 5)),
      () => setMsg({ ok: false, text: L('No GPS fix: allow location, or try again outside.', 'Sin ubicación GPS: permita la ubicación o inténtelo afuera.') }),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 120_000 },
    );

  return (
    <Sheet id="map-sheet" title={L('Street map for offline use', 'Mapa de calles sin conexión')} onClose={onClose} fallbackFocus={() => document.getElementById('kit-map')}>
      <p class="muted">
        {L(
          'Move the map to the area you’re going to and save it. Lantern keeps its streets and names on this device, so the map, and the street it fills in for each report, work with no signal.',
          'Mueva el mapa al área adonde va y guárdela. Lantern guarda sus calles y nombres en este dispositivo, así el mapa y la calle de cada informe funcionan sin señal.',
        )}
      </p>
      {!noMap && (lib && start ? <lib.AreaPicker center={start.center} zoom={start.zoom} onView={(bbox, zoom) => setView({ bbox, zoom })} onFail={() => setNoMap(true)} /> : <div class="lmap lmap--pick lmap--wait"><Spinner /></div>)}
      <div class="kit__save">
        {run ? (
          <>
            <progress max={run.total} value={run.done} aria-label={L('Saving the map', 'Guardando el mapa')} />
            <span class="muted" role="status">
              {L(`${run.done} of ${run.total} squares · ${sizeText(run.bytes)}`, `${run.done} de ${run.total} cuadros · ${sizeText(run.bytes)}`)}
            </span>
            <button type="button" class="btn btn--ghost btn--sm" onClick={() => ctl.current?.abort()}>
              {L('Cancel', 'Cancelar')}
            </button>
          </>
        ) : noMap ? (
          <button type="button" class="btn btn--primary" onClick={saveAroundMe}>
            <Icon name="download" size={16} />
            {L('Save 5 km around me', 'Guardar 5 km a mi alrededor')}
          </button>
        ) : (
          <>
            <span class="muted">
              {km && view
                ? tooBig
                  ? L('Too big for one download: zoom in.', 'Demasiado grande para una descarga: acerque el mapa.')
                  : L(`This view: ${km.w.toFixed(1)} × ${km.h.toFixed(1)} km · ${tiles} squares · about ${sizeText(est)}`, `Esta vista: ${km.w.toFixed(1)} × ${km.h.toFixed(1)} km · ${tiles} cuadros · unos ${sizeText(est)}`)
                : ''}
            </span>
            <button type="button" class="btn btn--primary" disabled={!view || tooBig} onClick={() => view && void save(view.bbox)}>
              <Icon name="download" size={16} />
              {L('Save this area', 'Guardar esta área')}
            </button>
          </>
        )}
      </div>
      {msg && (
        <p class={msg.ok ? 'kit__ok' : 'error'} role={msg.ok ? 'status' : 'alert'}>
          {msg.text}
        </p>
      )}
      {areas.length > 0 && (
        <>
          <h3 class="kit__h">{L('Saved on this device', 'Guardado en este dispositivo')}</h3>
          <ul class="kit__areas">
            {areas.map((a) => {
              const k = bboxKm(a.bbox);
              return (
                <li key={a.id}>
                  <span>
                    {`${k.w.toFixed(1)} × ${k.h.toFixed(1)} km · ${sizeText(a.bytes)}`}
                    <span class="muted"> · {new Date(a.savedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
                  </span>
                  <button type="button" class="btn btn--ghost btn--sm" disabled={!!run} onClick={() => void removeArea(a.id)}>
                    {L('Remove', 'Quitar')}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div class="kit__share">
        <h3 class="kit__h">{L('Share with the team, no signal needed', 'Compartir con el equipo, sin señal')}</h3>
        <div class="kit__share-row">
          {areas.length > 0 && (
            <button type="button" class="btn btn--sm" disabled={!!run || embedded} aria-disabled={moving ? 'true' : undefined} onClick={() => !moving && void send()}>
              <Icon name="share" size={15} />
              {L('Send to a teammate', 'Enviar a alguien del equipo')}
            </button>
          )}
          <button type="button" class="btn btn--sm btn--ghost" disabled={!!run} aria-disabled={moving ? 'true' : undefined} onClick={() => !moving && fileRef.current?.click()}>
            <Icon name="upload" size={15} />
            {L('Open a map file', 'Abrir un archivo de mapa')}
          </button>
          {moving && <Spinner label={L('Working…', 'Trabajando…')} />}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          class="sr-only"
          tabIndex={-1}
          aria-label={L('Map file from a teammate', 'Archivo de mapa de alguien del equipo')}
          onChange={(e) => {
            const input = e.target as HTMLInputElement;
            void open(input.files?.[0]).finally(() => (input.value = ''));
          }}
        />
        <p class="muted">
          {L(
            'A saved area goes by AirDrop, Quick Share or a cable, so one download serves the whole team. A team laptop swaps maps with the reports, too.',
            'Un área guardada va por AirDrop, Quick Share o un cable: una descarga sirve a todo el equipo. Una laptop del equipo también intercambia mapas con los informes.',
          )}
        </p>
      </div>
      <p class="muted kit__credit">
        {L('Map data © OpenStreetMap contributors, tiles from OpenFreeMap. Saving sends no report, note or location: only which map squares to fetch.', 'Datos del mapa © colaboradores de OpenStreetMap, mapas de OpenFreeMap. Guardar no envía informes, notas ni ubicación: solo qué cuadros del mapa descargar.')}
      </p>
    </Sheet>
  );
}
