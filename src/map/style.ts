/**
 * OpenFreeMap's style, ready for Lantern's map: every file it names goes through the `lantern://` protocol
 * (src/map/MapView.tsx), which answers from this device's saved copy first and the network second.
 */
import { ATTRIBUTION, OFM } from './store';
import { MAX_ZOOM } from './tiles';

export const PROTOCOL = 'lantern';

interface Layer {
  id: string;
  source?: string;
  [k: string]: unknown;
}
export interface StyleJson {
  version: 8;
  sources: Record<string, { type: string; [k: string]: unknown }>;
  layers: Layer[];
  glyphs?: string;
  sprite?: string | { id: string; url: string }[];
  [k: string]: unknown;
}

const viaProtocol = (u: string) => (u.startsWith(OFM) ? `${PROTOCOL}://res${u.slice(OFM.length)}` : u);

export function prepareStyle(input: StyleJson): StyleJson {
  const s = structuredClone(input);
  // The shaded-relief picture behind zooms 0 to 6: no use at street level, and one more thing to download.
  const raster = new Set(Object.keys(s.sources).filter((k) => s.sources[k]!.type === 'raster'));
  for (const k of raster) delete s.sources[k];
  s.layers = s.layers.filter((l) => !(l.source && raster.has(l.source)));
  for (const k of Object.keys(s.sources)) {
    if (s.sources[k]!.type === 'vector') s.sources[k] = { type: 'vector', tiles: [`${PROTOCOL}://tile/{z}/{x}/{y}`], minzoom: 0, maxzoom: MAX_ZOOM, attribution: ATTRIBUTION };
  }
  if (s.glyphs) s.glyphs = viaProtocol(s.glyphs);
  if (typeof s.sprite === 'string') s.sprite = viaProtocol(s.sprite);
  else if (Array.isArray(s.sprite)) s.sprite = s.sprite.map((x) => ({ ...x, url: viaProtocol(x.url) }));
  return s;
}

/** What shows when no style is saved and there is no signal: a plain background, the pins on top. */
export function blankStyle(dark: boolean): StyleJson {
  return { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': dark ? '#1b1d21' : '#eef0f2' } }] };
}
