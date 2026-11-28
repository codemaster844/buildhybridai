/**
 * The street a GPS point is on, read from the map's own vector tiles (the saved copy first, src/map/store.ts):
 * no geocoding service, and no signal needed once the area is saved. It gives a street and, where one meets
 * it close by, a cross street: "Elm Street near Oak Avenue". Never a house number, so the report's street
 * stays as de-identified as one a volunteer types (house numbers are cut at the save anyway).
 */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { tile } from './store';
import { tileXY } from './tiles';

const Z = 14;
/** The street must be this close to the point: farther, and the point is more likely in a yard or a lot. */
const ON_STREET_M = 70;
const CROSS_M = 160;
/** Two streets "meet" when one has a vertex within this of the other. */
const MEETS_M = 8;

export interface Line {
  name: string;
  /** In metres, x east and y south of a local origin. */
  pts: [number, number][];
}
export interface Street {
  street: string;
  cross?: string;
  meters: number;
}

function segDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
const lineDist = (p: [number, number], pts: [number, number][]) => {
  if (pts.length === 1) return Math.hypot(p[0] - pts[0]![0], p[1] - pts[0]![1]);
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, segDist(p, pts[i - 1]!, pts[i]!));
  return d;
};
const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
/** The gap between two segments: 0 where they cross. */
function segGap(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): number {
  if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return 0;
  return Math.min(segDist(a, c, d), segDist(b, c, d), segDist(c, a, b), segDist(d, a, b));
}
function linesMeet(p: [number, number][], q: [number, number][]): boolean {
  for (let i = 1; i < p.length; i++) for (let j = 1; j < q.length; j++) if (segGap(p[i - 1]!, p[i]!, q[j - 1]!, q[j]!) <= MEETS_M) return true;
  return false;
}
const meets = (a: Line[], b: Line[]) => a.some((l) => b.some((m) => linesMeet(l.pts, m.pts)));

/** The nearest named street to `at` (metres, same frame as the lines), and a street that meets it nearby. */
export function nearestStreet(lines: Line[], at: [number, number]): Street | null {
  const byName = new Map<string, { d: number; lines: Line[] }>();
  for (const l of lines) {
    const d = lineDist(at, l.pts);
    const e = byName.get(l.name);
    if (e) {
      e.d = Math.min(e.d, d);
      e.lines.push(l);
    } else byName.set(l.name, { d, lines: [l] });
  }
  const ranked = [...byName.entries()].sort((a, b) => a[1].d - b[1].d);
  const first = ranked[0];
  if (!first || first[1].d > ON_STREET_M) return null;
  const other = ranked.slice(1).find(([, e]) => e.d <= CROSS_M && meets(first[1].lines, e.lines));
  return { street: first[0], ...(other ? { cross: other[0] } : {}), meters: Math.round(first[1].d) };
}

export const streetText = (s: Street) => (s.cross ? `${s.street} near ${s.cross}` : s.street);

/** Footpaths and driveways rarely name where a house is. */
const SKIP = new Set(['path', 'track', 'service', 'bridleway', 'ferry', 'rail', 'transit']);

/** The street at a GPS point, or null (no named street close by, or no saved map and no signal). */
export async function streetAt(lat: number, lng: number, signal?: AbortSignal): Promise<Street | null> {
  const p = tileXY(lng, lat, Z);
  const tx = Math.floor(p.x);
  const ty = Math.floor(p.y);
  // The point's square, and its neighbours when the point is near an edge (a street may run just across it).
  const fx = p.x - tx;
  const fy = p.y - ty;
  const xs = [tx, ...(fx < 0.1 ? [tx - 1] : fx > 0.9 ? [tx + 1] : [])];
  const ys = [ty, ...(fy < 0.1 ? [ty - 1] : fy > 0.9 ? [ty + 1] : [])];
  const mPerUnit = (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / 2 ** Z;
  const lines: Line[] = [];
  const bufs = await Promise.all(xs.flatMap((x) => ys.map((y) => tile({ z: Z, x, y }, signal).then((b) => ({ x, y, b }), () => ({ x, y, b: null })))));
  for (const { x, y, b } of bufs) {
    if (!b || b.byteLength === 0) continue;
    const layer = new VectorTile(new PbfReader(b)).layers.transportation_name;
    if (!layer) continue;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      if (f.type !== 2 || SKIP.has(String(f.properties.class))) continue;
      // The name on the street sign (in Latin letters where the local script is another), else a route number.
      const raw = f.properties['name:latin'] || f.properties.name || f.properties.ref;
      const name = typeof raw === 'string' ? raw.trim() : '';
      if (!name) continue;
      for (const g of f.loadGeometry()) {
        const pts = g.map((v) => [(x + v.x / f.extent - p.x) * mPerUnit, (y + v.y / f.extent - p.y) * mPerUnit] as [number, number]);
        if (pts.length) lines.push({ name, pts });
      }
    }
  }
  return nearestStreet(lines, [0, 0]);
}
