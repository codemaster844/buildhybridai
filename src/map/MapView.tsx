/**
 * Lantern's street maps, on MapLibre GL with OpenFreeMap's vector tiles. This chunk loads on first use
 * (src/ui/mapLoad.tsx) and the service worker precaches it, so a map opens with no signal.
 *
 * Every map file goes through the `lantern://` protocol: the copy saved on this device first
 * (src/map/store.ts), the network second. Three maps use it:
 *  - ReportsMap (Command): the ranked reports as numbered pins, R01 first, coloured by damage.
 *  - HereMap (Field): where this report's GPS fix is, with its accuracy; the pin drags to the right house.
 *  - AreaPicker (Ready for the field): pan and zoom to the area to save for offline.
 * A browser without WebGL gets onFail, and the caller keeps its own fallback (Command's relative plot).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { addProtocol, GeolocateControl, LngLatBounds, Map as MlMap, Marker, NavigationControl, Popup, setWorkerUrl, type GeoJSONSource, type StyleSpecification } from 'maplibre-gl';
import css from 'maplibre-gl/dist/maplibre-gl.css?inline';
import own from './map.css?inline';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { L } from '../i18n';
import { mapAreas, ofmFile, OFM, STYLES, tile } from './store';
import { blankStyle, prepareStyle, PROTOCOL, type StyleJson } from './style';
import type { Bbox } from './tiles';

let setUp = false;
function setup() {
  if (setUp) return;
  setUp = true;
  setWorkerUrl(workerUrl);
  addProtocol(PROTOCOL, async (params, ac) => {
    const rest = params.url.slice(PROTOCOL.length + 3);
    if (rest.startsWith('tile/')) {
      const [z, x, y] = rest.slice(5).split(/[/?]/).map(Number) as [number, number, number];
      return { data: (await tile({ z, x, y }, ac.signal)) ?? new ArrayBuffer(0) };
    }
    if (rest.startsWith('res/')) {
      const r = await ofmFile(OFM + rest.slice(3), ac.signal);
      return { data: params.type === 'json' ? await r.json() : params.type === 'string' ? await r.text() : await r.arrayBuffer() };
    }
    throw new Error(`Unknown map file: ${rest}`);
  });
  const st = document.createElement('style');
  st.dataset.maplibre = '';
  st.textContent = css + own;
  document.head.append(st);
}

const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t === 'light' || t === 'dark' ? t === 'dark' : !matchMedia('(prefers-color-scheme: light)').matches;
};

/** The saved or fetched style for the theme; a plain background when there is neither. */
async function styleFor(dark: boolean): Promise<{ style: StyleSpecification; blank: boolean }> {
  try {
    const r = await ofmFile(dark ? STYLES.dark : STYLES.light);
    return { style: prepareStyle((await r.json()) as StyleJson) as unknown as StyleSpecification, blank: false };
  } catch {
    return { style: blankStyle(dark) as unknown as StyleSpecification, blank: true };
  }
}

const LOCALE_ES = {
  'NavigationControl.ZoomIn': 'Acercar',
  'NavigationControl.ZoomOut': 'Alejar',
  'NavigationControl.ResetBearing': 'Orientar al norte',
  'GeolocateControl.FindMyLocation': 'Ir a mi ubicación',
  'GeolocateControl.LocationNotAvailable': 'Ubicación no disponible',
  'AttributionControl.ToggleAttribution': 'Mostrar u ocultar los créditos',
  'CooperativeGesturesHandler.WindowsHelpText': 'Use Ctrl + rueda para acercar o alejar el mapa',
  'CooperativeGesturesHandler.MacHelpText': 'Use ⌘ + rueda para acercar o alejar el mapa',
  'CooperativeGesturesHandler.MobileHelpText': 'Use dos dedos para mover el mapa',
  'Map.Title': 'Mapa',
  'Marker.Title': 'Marcador',
  'Popup.Close': 'Cerrar',
};

interface Made {
  map: MlMap;
  /** No style saved and no signal: the map shows pins on a plain background. */
  blank: boolean;
}

/**
 * A map in `el`. `onStyle` runs whenever a style finishes loading (the first, and the other theme's after
 * the system switches light and dark), to add the caller's own layers again.
 */
async function makeMap(el: HTMLElement, o: { center: [number, number]; zoom: number; cooperative: boolean; label: string; onStyle?: (m: MlMap) => void }): Promise<Made> {
  setup();
  let dark = isDark();
  const { style, blank } = await styleFor(dark);
  const map = new MlMap({
    container: el,
    style,
    center: o.center,
    zoom: o.zoom,
    maxZoom: 19,
    maxPitch: 0,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    cooperativeGestures: o.cooperative,
    attributionControl: { compact: true },
    ...(document.documentElement.lang === 'es' ? { locale: LOCALE_ES } : {}),
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  // MapLibre names every canvas "Map": each of Lantern's says which map it is (two can be open at once).
  map.getCanvas().setAttribute('aria-label', o.label);
  // A square that didn't arrive (no signal, not saved): the rest of the map still draws.
  map.on('error', () => {});
  if (o.onStyle) map.on('style.load', () => o.onStyle!(map));
  const mq = matchMedia('(prefers-color-scheme: light)');
  const swap = () => {
    if (isDark() === dark) return;
    dark = isDark();
    void styleFor(dark).then((s) => map.getContainer().isConnected && map.setStyle(s.style, { diff: false }));
  };
  mq.addEventListener('change', swap);
  const remove = map.remove.bind(map);
  map.remove = () => {
    mq.removeEventListener('change', swap);
    remove();
  };
  return { map, blank };
}

function circle(lng: number, lat: number, m: number): GeoJSON.Feature<GeoJSON.Polygon> {
  const pts: [number, number][] = [];
  const dLat = m / 111_320;
  const dLng = m / (111_320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    pts.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [pts] } };
}
const box = (b: Bbox): GeoJSON.Feature<GeoJSON.Polygon> => ({
  type: 'Feature',
  properties: {},
  geometry: { type: 'Polygon', coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]] },
});
const css$ = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

function useMade(make: (el: HTMLElement) => Promise<Made>, onFail?: () => void) {
  const el = useRef<HTMLDivElement>(null);
  const [made, setMade] = useState<Made | null>(null);
  useEffect(() => {
    let live = true;
    let m: MlMap | undefined;
    make(el.current!).then(
      (r) => {
        m = r.map;
        if (live) setMade(r);
        else r.map.remove();
      },
      () => live && onFail?.(),
    );
    return () => {
      live = false;
      m?.remove();
    };
  }, []);
  return { el, made };
}

function Blank({ made }: { made: Made | null }) {
  return made?.blank ? (
    <p class="lmap__note" role="status">
      {L('Street map not saved on this device — pins only.', 'El mapa de calles no está guardado en este dispositivo: solo los marcadores.')}
    </p>
  ) : null;
}

export interface Mark {
  id: string;
  lat: number;
  lng: number;
  rank: string;
  tier: string;
  level: string;
  title: string;
}

/** Command: every geotagged ranked report, numbered as in the queue, most urgent drawn on top. */
export function ReportsMap({ marks, label, onFail }: { marks: Mark[]; label: string; onFail: () => void }) {
  const first = marks[marks.length - 1] ?? marks[0];
  const { el, made } = useMade((e) => makeMap(e, { center: [first?.lng ?? 0, first?.lat ?? 0], zoom: 15, cooperative: true, label }), onFail);
  const key = marks.map((m) => `${m.id}:${m.rank}:${m.level}`).join();
  const ids = marks.map((m) => m.id).sort().join();
  const fitted = useRef('');
  useEffect(() => {
    const map = made?.map;
    if (!map) return;
    const pins = marks.map((m) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `mk mk--${m.level} is-${m.tier}`;
      b.textContent = m.rank;
      b.setAttribute('aria-label', m.title);
      return new Marker({ element: b, anchor: 'center' })
        .setLngLat([m.lng, m.lat])
        .setPopup(new Popup({ offset: 14, closeButton: false, maxWidth: '240px' }).setText(m.title))
        .addTo(map);
    });
    // Fit once per set of reports, not on every re-rank (a coordinator panning shouldn't be pulled back).
    if (fitted.current !== ids && marks.length) {
      fitted.current = ids;
      const b = new LngLatBounds();
      for (const m of marks) b.extend([m.lng, m.lat]);
      // Room for the pins themselves, and for the credits line along the bottom.
      map.fitBounds(b, { padding: { top: 34, right: 40, bottom: 56, left: 40 }, maxZoom: 17, duration: 0 });
    }
    return () => pins.forEach((p) => p.remove());
  }, [made, key]);
  return (
    <div class="lmap lmap--reports">
      <div class="lmap__canvas" ref={el} />
      <Blank made={made} />
    </div>
  );
}

/** Field: this report's GPS fix and its accuracy. Drag the pin onto the house when the fix is off. */
export function HereMap({ lat, lng, accuracyM, onMove, onFail }: { lat: number; lng: number; accuracyM?: number; onMove: (lat: number, lng: number) => void; onFail: () => void }) {
  const cur = useRef({ lat, lng, accuracyM });
  cur.current = { lat, lng, accuracyM };
  const move = useRef(onMove);
  move.current = onMove;
  const pin = useRef<Marker | null>(null);
  const draw = (map: MlMap) => {
    const { lat: la, lng: ln, accuracyM: acc } = cur.current;
    const data = acc ? circle(ln, la, acc) : { type: 'FeatureCollection' as const, features: [] };
    const src = map.getSource('acc') as GeoJSONSource | undefined;
    if (src) return src.setData(data);
    const accent = css$('--action', '#3b82f6');
    map.addSource('acc', { type: 'geojson', data });
    map.addLayer({ id: 'acc-fill', type: 'fill', source: 'acc', paint: { 'fill-color': accent, 'fill-opacity': 0.12 } });
    map.addLayer({ id: 'acc-line', type: 'line', source: 'acc', paint: { 'line-color': accent, 'line-width': 1.5, 'line-opacity': 0.6 } });
  };
  const { el, made } = useMade((e) => makeMap(e, { center: [lng, lat], zoom: 17, cooperative: true, label: L('Map of this report’s location', 'Mapa de la ubicación de este informe'), onStyle: draw }), onFail);
  useEffect(() => {
    const map = made?.map;
    if (!map) return;
    const p = new Marker({ draggable: true, color: css$('--action', '#3b82f6') }).setLngLat([lng, lat]).addTo(map);
    p.getElement().setAttribute('aria-label', L('This report’s location', 'Ubicación de este informe'));
    p.on('dragend', () => {
      const { lat: la, lng: ln } = p.getLngLat();
      move.current(+la.toFixed(5), +ln.toFixed(5));
    });
    pin.current = p;
    return () => p.remove();
  }, [made]);
  useEffect(() => {
    const map = made?.map;
    if (!map) return;
    pin.current?.setLngLat([lng, lat]);
    if (map.isStyleLoaded()) draw(map);
    if (!map.getBounds().contains([lng, lat])) map.easeTo({ center: [lng, lat], duration: 300 });
  }, [made, lat, lng, accuracyM]);
  return (
    <div class="lmap lmap--here">
      <div class="lmap__canvas" ref={el} />
      <Blank made={made} />
      <p class="lmap__hint muted">{L('Off by a house or two? Drag the pin onto it.', '¿No coincide con la casa? Arrastre el marcador hasta ella.')}</p>
    </div>
  );
}

/** Ready for the field: pan and zoom to the area to save. Saved areas show as dashed outlines. */
export function AreaPicker({ center, zoom, onView, onFail }: { center: [number, number]; zoom: number; onView: (b: Bbox, zoom: number) => void; onFail: () => void }) {
  const view = useRef(onView);
  view.current = onView;
  const drawSaved = (map: MlMap) => {
    const data: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: mapAreas.value.map((a) => box(a.bbox)) };
    const src = map.getSource('saved') as GeoJSONSource | undefined;
    if (src) return src.setData(data);
    const ok = css$('--good', '#22c55e');
    map.addSource('saved', { type: 'geojson', data });
    map.addLayer({ id: 'saved-fill', type: 'fill', source: 'saved', paint: { 'fill-color': ok, 'fill-opacity': 0.08 } });
    map.addLayer({ id: 'saved-line', type: 'line', source: 'saved', paint: { 'line-color': ok, 'line-width': 2, 'line-dasharray': [2, 1.5] } });
  };
  const { el, made } = useMade((e) => makeMap(e, { center, zoom, cooperative: false, label: L('Map: move it to the area to save', 'Mapa: muévalo al área que quiere guardar'), onStyle: drawSaved }), onFail);
  const areas = mapAreas.value;
  useEffect(() => {
    const map = made?.map;
    if (!map) return;
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    map.addControl(new GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: false, showAccuracyCircle: true }), 'top-right');
    const report = () => {
      const b = map.getBounds();
      view.current([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], map.getZoom());
    };
    map.on('moveend', report);
    if (map.loaded()) report();
    else map.once('load', report);
  }, [made]);
  useEffect(() => {
    const map = made?.map;
    if (map?.isStyleLoaded()) drawSaved(map);
  }, [made, areas]);
  return (
    <div class="lmap lmap--pick">
      <div class="lmap__canvas" ref={el} />
      <Blank made={made} />
    </div>
  );
}
