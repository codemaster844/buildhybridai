/**
 * Web Mercator tile math for the offline map (OpenFreeMap's vector tiles, zoom 0 to 14; MapLibre
 * draws closer zooms from the zoom 14 tiles). Pure functions: no network, no storage.
 */

/** [west, south, east, north] in degrees. */
export type Bbox = [number, number, number, number];
export interface TileId {
  z: number;
  x: number;
  y: number;
}

/** Vector tiles stop here; MapLibre overzooms them for streets and houses. */
export const MAX_ZOOM = 14;
/** OpenFreeMap's limits for one user-started offline download. */
export const MAX_TILES = 3000;
export const MAX_BYTES = 50 * 1024 * 1024;
export const PARALLEL = 4;
/**
 * A saved area starts at zoom 8 (about 150 km across): the world and continent views, zooms 0 to 7, are
 * about 3 MB of tiles no one needs at a door.
 */
export const MIN_SAVE_ZOOM = 8;
/**
 * KB per tile by zoom, for "about N MB" before a download: OpenFreeMap's tiles measured in November 2026 over a
 * suburb, a city centre and farmland (a suburb's zoom 14 square is about 45 KB, Midtown Manhattan's 560 KB).
 */
const TILE_KB: Record<number, number> = { 8: 300, 9: 300, 10: 250, 11: 150, 12: 120, 13: 90, 14: 70 };

const MAX_LAT = 85.05112878;
const clampLat = (lat: number) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));

/** Fractional tile coordinates of a point at zoom z. */
export function tileXY(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const r = (clampLat(lat) * Math.PI) / 180;
  return { x: ((lng + 180) / 360) * n, y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n };
}

/** The tile range covering a bbox at zoom z (inclusive). */
export function tileRange(b: Bbox, z: number): { x0: number; x1: number; y0: number; y1: number } {
  const n = 2 ** z;
  const max = n - 1;
  const a = tileXY(b[0], b[3], z); // north-west
  const c = tileXY(b[2], b[1], z); // south-east
  const clamp = (v: number) => Math.max(0, Math.min(max, Math.floor(v)));
  return { x0: clamp(a.x), x1: clamp(c.x - 1e-9), y0: clamp(a.y), y1: clamp(c.y - 1e-9) };
}

export function countTiles(b: Bbox, minZoom = 0, maxZoom = MAX_ZOOM): number {
  let n = 0;
  for (let z = minZoom; z <= maxZoom; z++) {
    const r = tileRange(b, z);
    n += (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
  }
  return n;
}

/** The tiles a saved area holds, and roughly how many bytes they come to. */
export const saveCount = (b: Bbox) => countTiles(b, MIN_SAVE_ZOOM, MAX_ZOOM);
export function saveEstimate(b: Bbox): number {
  let kb = 0;
  for (let z = MIN_SAVE_ZOOM; z <= MAX_ZOOM; z++) {
    const r = tileRange(b, z);
    kb += (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) * (TILE_KB[z] ?? 70);
  }
  return kb * 1024;
}

/** Every tile of a bbox, coarse zooms first (the whole area shows soonest while the rest arrives). */
export function* tilesIn(b: Bbox, minZoom = 0, maxZoom = MAX_ZOOM): Generator<TileId> {
  for (let z = minZoom; z <= maxZoom; z++) {
    const r = tileRange(b, z);
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) yield { z, x, y };
  }
}

/** A square of `km` across, centred on a point. */
export function bboxAround(lng: number, lat: number, km: number): Bbox {
  const dLat = km / 2 / 111.32;
  const dLng = km / 2 / (111.32 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
  return [lng - dLng, clampLat(lat - dLat), lng + dLng, clampLat(lat + dLat)];
}

export const inBbox = (b: Bbox, lng: number, lat: number) => lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3];

/** Width and height of a bbox in km, at its middle latitude. */
export function bboxKm(b: Bbox): { w: number; h: number } {
  const mid = ((b[1] + b[3]) / 2) * (Math.PI / 180);
  return { w: (b[2] - b[0]) * 111.32 * Math.cos(mid), h: (b[3] - b[1]) * 111.32 };
}

/** "850 KB", "12 MB", "3.2 GB". */
export function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${mb / 1024 < 10 ? (mb / 1024).toFixed(1) : Math.round(mb / 1024)} GB`;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
