/**
 * The offline map: OpenFreeMap's files, kept on this device in Cache Storage.
 *
 * A volunteer saves an area before leaving signal ("Save this area"): every vector tile from zoom 8 to 14 that
 * covers it, both map styles (light and dark), their sprites and the fonts the labels use. The map and the
 * street lookup then read the device's copy first and the network second, so they work with no signal.
 *
 * OpenFreeMap allows offline downloads a person starts, within limits Lantern keeps: at most 3,000 tiles and
 * 50 MB per download, four requests at a time (src/map/tiles.ts). Nothing here sends a report, a note or a
 * coordinate anywhere: a tile request names a map square (about 2 km across at zoom 14), like any web map.
 * tile.openstreetmap.org forbids prefetching, so Lantern never uses it.
 */
import { signal } from '@preact/signals';
import { inBbox, MAX_BYTES, MAX_TILES, MAX_ZOOM, MIN_SAVE_ZOOM, PARALLEL, saveCount, tileRange, tilesIn, type Bbox, type TileId } from './tiles';

export const OFM = 'https://tiles.openfreemap.org';
export const TILEJSON = `${OFM}/planet`;
export const STYLES = { light: `${OFM}/styles/positron`, dark: `${OFM}/styles/dark` } as const;
export const ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
/** Latin, Latin Extended and punctuation: what street and place names in the Americas and Europe use. */
const GLYPH_RANGES = ['0-255', '256-511', '8192-8447'];

const CACHE = 'lantern-map-v1';
const KEY = 'lantern.mapAreas.v1';
/** Saved tiles are kept by square, not by OpenFreeMap's weekly version, so a newer version never hides them. */
export const tileKey = (t: TileId) => `https://lantern-map.invalid/tile/${t.z}/${t.x}/${t.y}.pbf`;
const TILE_KEY = /\/tile\/(\d+)\/(\d+)\/(\d+)\.pbf$/;

export interface SavedArea {
  id: string;
  bbox: Bbox;
  tiles: number;
  bytes: number;
  savedAt: number;
}
export interface Progress {
  done: number;
  total: number;
  bytes: number;
}
export type MapErrorCode = 'too_big' | 'no_storage' | 'offline' | 'server' | 'aborted' | 'full';
export class MapError extends Error {
  override name = 'MapError';
  constructor(readonly code: MapErrorCode) {
    super(code);
  }
}

const isArea = (a: unknown): a is SavedArea => {
  const v = a as SavedArea;
  return !!v && typeof v.id === 'string' && Array.isArray(v.bbox) && v.bbox.length === 4 && v.bbox.every(Number.isFinite) && typeof v.savedAt === 'number';
};
function loadAreas(): SavedArea[] {
  try {
    const v: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter(isArea) : [];
  } catch {
    return [];
  }
}
/** The areas saved on this device, newest first. */
export const mapAreas = signal<SavedArea[]>(loadAreas());
export function setAreas(list: SavedArea[]) {
  mapAreas.value = list;
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage blocked: kept for this visit */
  }
}
/** The saved area this point is in, if any. */
export const areaAt = (lng: number, lat: number): SavedArea | undefined => mapAreas.value.find((a) => inBbox(a.bbox, lng, lat));

export async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(CACHE);
  } catch {
    return null; // a sandboxed frame or a private window with storage refused
  }
}

const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

async function get(url: string, signal?: AbortSignal, ms = 10_000): Promise<Response> {
  if (offline()) throw new MapError('offline');
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, ms);
  try {
    return await fetch(url, { signal: ctl.signal, credentials: 'omit' });
  } catch (e) {
    if (signal?.aborted) throw new MapError('aborted');
    throw e instanceof MapError ? e : new MapError('offline');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/**
 * A style, TileJSON, sprite or font file. Fonts and sprites have versioned paths: this device's copy first.
 * Styles and the TileJSON change: the network first, this device's copy when there is no signal. What arrives
 * is kept (a few hundred KB in all), so a map seen once still has its labels with no signal.
 */
export async function ofmFile(url: string, signal?: AbortSignal): Promise<Response> {
  const cache = await openCache();
  const versioned = /\/(fonts|sprites)\//.test(url);
  if (cache && (versioned || offline())) {
    const hit = await cache.match(url);
    if (hit) return hit;
  }
  try {
    const r = await get(url, signal);
    if (!r.ok) throw new MapError('server');
    if (cache) await cache.put(url, r.clone()).catch(() => {});
    return r;
  } catch (e) {
    const hit = cache && (await cache.match(url));
    if (hit) return hit;
    throw e;
  }
}

let template: Promise<string> | null = null;
/** OpenFreeMap's tile URL for this week's version, from its TileJSON. */
export function tileTemplate(signal?: AbortSignal): Promise<string> {
  template ??= ofmFile(TILEJSON, signal)
    .then((r) => r.json() as Promise<{ tiles?: unknown[] }>)
    .then((j) => {
      const t = j.tiles?.[0];
      if (typeof t !== 'string' || !t.startsWith(OFM)) throw new MapError('server');
      return t;
    });
  template.catch(() => (template = null));
  return template;
}
const fill = (tpl: string, t: TileId) => tpl.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y));

/** One vector tile, uncompressed: the saved copy, else the network. null for an empty square. */
export async function tile(t: TileId, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  const cache = await openCache();
  const hit = cache && (await cache.match(tileKey(t)));
  if (hit) return hit.arrayBuffer();
  const r = await get(fill(await tileTemplate(signal), t), signal);
  if (r.status === 204 || r.status === 404) return null;
  if (!r.ok) throw new MapError('server');
  return r.arrayBuffer();
}

/** Whether this square is saved on this device. */
export async function hasTile(t: TileId): Promise<boolean> {
  const cache = await openCache();
  return !!cache && !!(await cache.match(tileKey(t)));
}

function spriteUrls(sprite: unknown): string[] {
  const bases = typeof sprite === 'string' ? [sprite] : Array.isArray(sprite) ? sprite.map((s: { url?: unknown }) => s?.url).filter((u): u is string => typeof u === 'string') : [];
  return bases.filter((b) => b.startsWith(OFM)).flatMap((b) => [`${b}.json`, `${b}.png`, `${b}@2x.json`, `${b}@2x.png`]);
}
/** The font stacks a style's labels ask for, as MapLibre names them in glyph URLs. */
export function fontStacks(style: { layers?: { id?: string; layout?: unknown }[] }): string[] {
  const out = new Set<string>();
  for (const l of style.layers ?? []) {
    const f = (l.layout as Record<string, unknown> | undefined)?.['text-font'];
    if (Array.isArray(f) && f.every((s) => typeof s === 'string')) out.add(f.join(','));
  }
  return out.size ? [...out] : ['Noto Sans Regular'];
}

async function fetchTile(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  for (let attempt = 0; ; attempt++) {
    const r = await get(url, signal, 20_000);
    if (r.status === 204 || r.status === 404) return new ArrayBuffer(0);
    if (r.ok) return r.arrayBuffer();
    // Too many requests or a passing server error: wait, then ask again (twice).
    if (attempt >= 2 || (r.status !== 429 && r.status < 500)) throw new MapError('server');
    await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
    if (signal?.aborted) throw new MapError('aborted');
  }
}

/** Run `job` over `items`, `n` at a time. */
async function pool<T>(items: Iterator<T>, n: number, job: (item: T) => Promise<void>): Promise<void> {
  const worker = async () => {
    for (let it = items.next(); !it.done; it = items.next()) await job(it.value);
  };
  await Promise.all(Array.from({ length: n }, worker));
}

/**
 * Save every tile of `bbox` (zoom 8 to 14) and the files the map needs, four requests at a time. A square
 * already saved by another area is not fetched again. Fails with MapError: too_big (over 3,000 tiles or 50 MB),
 * no_storage, offline, server, aborted or full (the device is out of space). A failed or cancelled download
 * leaves no partial tiles behind.
 */
export async function saveArea(bbox: Bbox, opts: { onProgress?: (p: Progress) => void; signal?: AbortSignal } = {}): Promise<SavedArea> {
  const { onProgress, signal } = opts;
  const total = saveCount(bbox);
  if (total > MAX_TILES) throw new MapError('too_big');
  const cache = await openCache();
  if (!cache) throw new MapError('no_storage');
  if (offline()) throw new MapError('offline');
  // Ask the browser to keep this site's storage when space runs low (Chrome grants it to an installed or busy site).
  void globalThis.navigator?.storage?.persist?.().catch(() => false);
  let done = 0;
  let bytes = 0;
  let fresh = 0;
  onProgress?.({ done, total, bytes });
  try {
    const styles = await Promise.all(Object.values(STYLES).map((u) => ofmFile(u, signal).then((r) => r.json() as Promise<{ sprite?: unknown; glyphs?: string; layers?: [] }>)));
    const tpl = await tileTemplate(signal);
    const extras = new Set<string>();
    for (const s of styles) {
      for (const u of spriteUrls(s.sprite)) extras.add(u);
      if (s.glyphs?.startsWith(OFM)) for (const f of fontStacks(s)) for (const r of GLYPH_RANGES) extras.add(s.glyphs.replace('{fontstack}', f).replace('{range}', r));
    }
    // Labels and icons: worth having, not worth failing the download over.
    await pool(extras.values(), PARALLEL, (u) => ofmFile(u, signal).then(() => {}, () => {}));
    await pool(tilesIn(bbox, MIN_SAVE_ZOOM, MAX_ZOOM), PARALLEL, async (t) => {
      if (signal?.aborted) throw new MapError('aborted');
      const key = tileKey(t);
      const have = await cache.match(key);
      if (have) bytes += Number(have.headers.get('x-bytes')) || 0;
      else {
        const buf = await fetchTile(fill(tpl, t), signal);
        bytes += buf.byteLength;
        fresh += buf.byteLength;
        if (fresh > MAX_BYTES) throw new MapError('too_big');
        try {
          await cache.put(key, new Response(buf, { headers: { 'content-type': 'application/x-protobuf', 'x-bytes': String(buf.byteLength) } }));
        } catch (e) {
          throw new MapError(e instanceof DOMException && e.name === 'QuotaExceededError' ? 'full' : 'no_storage');
        }
      }
      done++;
      onProgress?.({ done, total, bytes });
    });
  } catch (e) {
    await prune(mapAreas.value);
    throw e instanceof MapError ? e : new MapError(signal?.aborted ? 'aborted' : 'server');
  }
  const area: SavedArea = { id: `a${Date.now().toString(36)}`, bbox, tiles: total, bytes, savedAt: Date.now() };
  setAreas([area, ...mapAreas.value.filter((a) => a.bbox.join() !== bbox.join())]);
  return area;
}

/** Remove a saved area; squares another saved area still covers stay. */
export async function removeArea(id: string): Promise<void> {
  const left = mapAreas.value.filter((a) => a.id !== id);
  setAreas(left);
  await prune(left);
}

const covers = (b: Bbox, z: number, x: number, y: number) => {
  if (z < MIN_SAVE_ZOOM) return false;
  const r = tileRange(b, z);
  return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
};
/** Drop every saved square no area in `keep` covers. */
export async function prune(keep: SavedArea[]): Promise<void> {
  const cache = await openCache();
  if (!cache) return;
  for (const req of await cache.keys()) {
    const m = TILE_KEY.exec(req.url);
    if (!m) continue;
    const [z, x, y] = m.slice(1).map(Number) as [number, number, number];
    if (!keep.some((a) => covers(a.bbox, z, x, y))) await cache.delete(req);
  }
}
