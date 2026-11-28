/**
 * Saved street maps in one file, from one device to another (no signal needed): one person saves the area at
 * base, every other phone and laptop gets it by AirDrop, Quick Share or a cable instead of downloading it again.
 * The same pack rides in a team-laptop batch (src/data/teamAssess.ts): a phone's maps go to the laptop with its
 * reports, and the laptop's maps the phone lacks come back with the results.
 *
 * A pack holds the saved areas, the vector tiles inside them (zoom 8 to 14) and OpenFreeMap's styles, sprites
 * and label fonts. It comes from another device, so each file is checked before it is kept: tiles only inside
 * the areas the pack names, files only at OpenFreeMap's own paths, and a style is kept only if every file it
 * names is OpenFreeMap's, so a pack can't point the map anywhere else. Map data © OpenStreetMap contributors.
 */
import { MapError, mapAreas, OFM, openCache, prune, setAreas, tileKey, type SavedArea } from './store';
import { MAX_TILES, MAX_ZOOM, MIN_SAVE_ZOOM, saveCount, tileRange, tilesIn, type Bbox } from './tiles';

export const MAP_PACK_FORMAT = 'lantern-map-pack';
const VERSION = 1;
/** Map bytes in one map file (the file is about a third bigger: base64). */
export const MAP_PACK_MAX = 60 * 1024 * 1024;
/** Map bytes beside a shift's photos in a team-laptop file. */
export const MAP_PACK_IN_TEAM_FILE = 30 * 1024 * 1024;
/** A map file on disk, before it is read. */
export const MAP_FILE_MAX_BYTES = 90 * 1024 * 1024;
const MAX_AREAS = 20;
/** Any one tile, font, sprite or style. */
const MAX_ONE = 2 * 1024 * 1024;

export interface PackArea {
  bbox: Bbox;
  tiles: number;
  bytes: number;
  savedAt: number;
}
export interface MapPack {
  format: typeof MAP_PACK_FORMAT;
  version: typeof VERSION;
  exportedAt: string;
  areas: PackArea[];
  /** OpenFreeMap's styles, sprites and label fonts by path ("styles/positron", "fonts/Noto%20Sans%20Regular/0-255.pbf"), base64. */
  res: Record<string, string>;
  /** Vector tiles by "z/x/y", base64 ("" for an empty square). */
  tiles: Record<string, string>;
}

// ---------- pure: encoding and checks ----------

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
export function toB64(buf: ArrayBuffer | Uint8Array): string {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(s: string): Uint8Array<ArrayBuffer> | null {
  if (s.length % 4 !== 0 || !B64.test(s)) return null;
  try {
    const bin = atob(s);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
const b64Bytes = (s: string) => (s.length / 4) * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);

/** The paths a pack may hold, all under OpenFreeMap: the two styles, sprite sheets and label font ranges. */
const RES = [/^styles\/(positron|dark)$/, /^sprites\/[\w.-]{1,40}\/[\w.-]{1,40}?(@2x)?\.(json|png)$/, /^fonts\/[\w%,. -]{1,120}\/\d{1,5}-\d{1,5}\.pbf$/];
const isRes = (path: string) => RES.some((r) => r.test(path));
const TILE = /^(\d{1,2})\/(\d{1,5})\/(\d{1,5})$/;
const MAX_LAT = 85.0512;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);

/** A saved area as one device may hand it to another: on the map, west of east, south of north, one download's size. */
export function validBbox(b: unknown): b is Bbox {
  if (!Array.isArray(b) || b.length !== 4 || !b.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
  const [w, s, e, n] = b as Bbox;
  return w >= -180 && e <= 180 && w < e && s >= -MAX_LAT && n <= MAX_LAT && s < n && saveCount(b as Bbox) <= MAX_TILES;
}

const ofm = (u: unknown) => typeof u === 'string' && u.startsWith(`${OFM}/`);
/** A style whose every source, sprite and font comes from OpenFreeMap: one from another device can't point the map elsewhere. */
export function safeStyle(text: string): boolean {
  let s: unknown;
  try {
    s = JSON.parse(text);
  } catch {
    return false;
  }
  if (!isObj(s) || s.version !== 8 || !Array.isArray(s.layers) || s.layers.length > 2000 || !isObj(s.sources)) return false;
  for (const src of Object.values(s.sources)) {
    if (!isObj(src) || (src.type !== 'vector' && src.type !== 'raster') || 'data' in src) return false;
    if (src.url !== undefined && !ofm(src.url)) return false;
    if (src.tiles !== undefined && !(Array.isArray(src.tiles) && src.tiles.every(ofm))) return false;
  }
  if (s.glyphs !== undefined && !ofm(s.glyphs)) return false;
  if (s.sprite !== undefined && !(ofm(s.sprite) || (Array.isArray(s.sprite) && s.sprite.every((x) => isObj(x) && ofm(x.url))))) return false;
  return true;
}

const PNG = [0x89, 0x50, 0x4e, 0x47];
function resOk(path: string, bytes: Uint8Array): boolean {
  if (path.startsWith('styles/')) return safeStyle(new TextDecoder().decode(bytes));
  if (path.endsWith('.png')) return PNG.every((b, i) => bytes[i] === b);
  if (path.endsWith('.json')) {
    try {
      return isObj(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      return false;
    }
  }
  return true; // a font range: MapLibre parses it, and a bad one only loses its labels
}

const inArea = (areas: PackArea[], z: number, x: number, y: number) =>
  areas.some((a) => {
    const r = tileRange(a.bbox, z);
    return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
  });

export type MapPackError = 'not_json' | 'not_map_file' | 'newer_version' | 'too_big' | 'bad_file';
export type MapPackParse = { ok: true; pack: MapPack; skipped: number } | { ok: false; error: MapPackError };

/** A map pack from another device, checked part by part. `skipped`: files left out (wrong place, kind or size). */
export function parseMapPack(raw: unknown): MapPackParse {
  if (!isObj(raw) || raw.format !== MAP_PACK_FORMAT || typeof raw.version !== 'number') return { ok: false, error: 'not_map_file' };
  if (raw.version > VERSION) return { ok: false, error: 'newer_version' };
  if (!Array.isArray(raw.areas) || !isObj(raw.tiles) || !isObj(raw.res)) return { ok: false, error: 'bad_file' };
  const areas: PackArea[] = [];
  for (const a of raw.areas.slice(0, MAX_AREAS)) {
    if (isObj(a) && validBbox(a.bbox) && !areas.some((b) => b.bbox.join() === (a.bbox as Bbox).join()))
      areas.push({ bbox: [...(a.bbox as Bbox)], tiles: Math.min(num(a.tiles), MAX_TILES), bytes: num(a.bytes), savedAt: num(a.savedAt, Date.now()) });
  }
  if (!areas.length) return { ok: false, error: 'bad_file' };
  let skipped = 0;
  let total = 0;
  const tiles: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.tiles)) {
    const m = TILE.exec(k);
    const [z, x, y] = m ? (m.slice(1).map(Number) as [number, number, number]) : [-1, -1, -1];
    const ok = m && z >= MIN_SAVE_ZOOM && z <= MAX_ZOOM && x < 2 ** z && y < 2 ** z && inArea(areas, z, x, y) && typeof v === 'string' && (v === '' || (v.length % 4 === 0 && B64.test(v))) && b64Bytes(v) <= MAX_ONE;
    if (!ok) {
      skipped++;
      continue;
    }
    tiles[`${z}/${x}/${y}`] = v as string;
    total += b64Bytes(v as string);
  }
  const res: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.res)) {
    const bytes = isRes(k) && typeof v === 'string' && b64Bytes(v) <= MAX_ONE ? fromB64(v) : null;
    if (!bytes || !resOk(k, bytes)) {
      skipped++;
      continue;
    }
    res[k] = v as string;
    total += bytes.length;
  }
  if (total > MAP_PACK_MAX * 1.05) return { ok: false, error: 'too_big' };
  return { ok: true, pack: { format: MAP_PACK_FORMAT, version: VERSION, exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt.slice(0, 40) : '', areas, res, tiles }, skipped };
}

/** The text of a map file, size first: a file can be checked before it is read whole. */
export function parseMapFile(text: string): MapPackParse {
  if (text.length > MAP_FILE_MAX_BYTES) return { ok: false, error: 'too_big' };
  try {
    return parseMapPack(JSON.parse(text));
  } catch {
    return { ok: false, error: 'not_json' };
  }
}

export const looksLikeMapFile = (text: string) => /"lantern-map-pack"/.test(text.slice(0, 200));

/** Whether `outer` holds all of `inner`. */
const holds = (outer: Bbox, inner: Bbox) => outer[0] <= inner[0] + 1e-9 && outer[1] <= inner[1] + 1e-9 && outer[2] >= inner[2] - 1e-9 && outer[3] >= inner[3] - 1e-9;
/** The areas in `mine` that none of `have` already holds: what to send a device that has `have`. */
export const missingFrom = (mine: SavedArea[], have: Bbox[]) => mine.filter((a) => !have.some((h) => holds(h, a.bbox)));

/** "lantern-map-2-areas-1126.json" */
export function mapFileName(n: number, now = new Date()): string {
  const p = (v: number) => String(v).padStart(2, '0');
  return `lantern-map-${n}-area${n === 1 ? '' : 's'}-${p(now.getMonth() + 1)}${p(now.getDate())}.json`;
}

// ---------- on this device ----------

/**
 * This device's saved maps as a pack: the areas in `areas` (newest first) while they fit under `max` bytes, with
 * the styles, sprites and fonts. A tile two areas share goes once. Null when none is saved here or none fits.
 */
export async function buildMapPack(areas: SavedArea[], max = MAP_PACK_MAX): Promise<{ pack: MapPack; areas: SavedArea[]; left: SavedArea[]; bytes: number } | null> {
  const cache = await openCache();
  if (!cache || !areas.length) return null;
  const res: Record<string, string> = {};
  let bytes = 0;
  for (const req of await cache.keys()) {
    const path = req.url.startsWith(`${OFM}/`) ? req.url.slice(OFM.length + 1) : '';
    if (!isRes(path)) continue;
    const buf = await (await cache.match(req))?.arrayBuffer();
    if (!buf || buf.byteLength > MAX_ONE) continue;
    res[path] = toB64(buf);
    bytes += buf.byteLength;
  }
  const tiles: Record<string, string> = {};
  const taken: SavedArea[] = [];
  const left: SavedArea[] = [];
  for (const a of areas) {
    const add: [string, ArrayBuffer][] = [];
    let n = 0;
    for (const t of tilesIn(a.bbox, MIN_SAVE_ZOOM, MAX_ZOOM)) {
      const k = `${t.z}/${t.x}/${t.y}`;
      if (k in tiles) continue;
      const buf = await (await cache.match(tileKey(t)))?.arrayBuffer();
      if (!buf) continue;
      add.push([k, buf]);
      n += buf.byteLength;
    }
    if (bytes + n > max) {
      left.push(a);
      continue;
    }
    for (const [k, buf] of add) tiles[k] = buf.byteLength ? toB64(buf) : '';
    bytes += n;
    taken.push(a);
  }
  if (!taken.length) return null;
  const pack: MapPack = {
    format: MAP_PACK_FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    areas: taken.map((a) => ({ bbox: a.bbox, tiles: a.tiles, bytes: a.bytes, savedAt: a.savedAt })),
    res,
    tiles,
  };
  return { pack, areas: taken, left, bytes };
}

const TYPES: [RegExp, string][] = [
  [/\.png$/, 'image/png'],
  [/\.json$/, 'application/json'],
  [/\.pbf$/, 'application/x-protobuf'],
  [/^styles\//, 'application/json'],
];

/**
 * Keep a checked pack's maps on this device: its files where this device has none (a copy fetched here stays),
 * then its areas, after any the same. `bytes`: the size of the areas added, as they were saved (tiles they share
 * with an area already here are stored once). Fails with MapError no_storage or full; a failed import leaves no
 * tile that no saved area covers.
 */
export async function importMapPack(pack: MapPack): Promise<{ added: number; already: number; bytes: number }> {
  const cache = await openCache();
  if (!cache) throw new MapError('no_storage');
  void globalThis.navigator?.storage?.persist?.().catch(() => false);
  let bytes = 0;
  try {
    for (const [path, v] of Object.entries(pack.res)) {
      const url = `${OFM}/${path}`;
      if (await cache.match(url)) continue;
      const body = fromB64(v);
      if (body) await cache.put(url, new Response(body, { headers: { 'content-type': TYPES.find(([r]) => r.test(path))?.[1] ?? 'application/octet-stream' } }));
    }
    for (const [k, v] of Object.entries(pack.tiles)) {
      const [z, x, y] = k.split('/').map(Number) as [number, number, number];
      const key = tileKey({ z, x, y });
      if (await cache.match(key)) continue;
      const body = v ? fromB64(v) : new Uint8Array(new ArrayBuffer(0));
      if (!body) continue;
      await cache.put(key, new Response(body, { headers: { 'content-type': 'application/x-protobuf', 'x-bytes': String(body.length) } }));
      bytes += body.length;
    }
  } catch (e) {
    await prune(mapAreas.value);
    throw new MapError(e instanceof DOMException && e.name === 'QuotaExceededError' ? 'full' : 'no_storage');
  }
  const have = mapAreas.value;
  const fresh: SavedArea[] = [];
  let already = 0;
  pack.areas.forEach((a, i) => {
    if (have.some((h) => holds(h.bbox, a.bbox)) || fresh.some((h) => holds(h.bbox, a.bbox))) already++;
    else fresh.push({ id: `a${Date.now().toString(36)}${i}`, bbox: a.bbox, tiles: a.tiles || saveCount(a.bbox), bytes: a.bytes, savedAt: a.savedAt });
  });
  if (fresh.length) setAreas([...fresh, ...have]);
  return { added: fresh.length, already, bytes: fresh.reduce((n, a) => n + (a.bytes || 0), 0) || bytes };
}

/** Parse and keep a pack that came in another file (a team-laptop batch or results). Null if there was none. */
export async function importMapsFrom(raw: unknown): Promise<{ added: number; already: number; bytes: number; skipped: number } | { error: MapPackError | 'no_storage' | 'full' } | null> {
  if (raw === undefined || raw === null) return null;
  const p = parseMapPack(raw);
  if (!p.ok) return { error: p.error };
  try {
    return { ...(await importMapPack(p.pack)), skipped: p.skipped };
  } catch (e) {
    return { error: e instanceof MapError && e.code === 'full' ? 'full' : 'no_storage' };
  }
}
