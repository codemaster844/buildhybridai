import { describe, expect, it } from 'vitest';
import { buildTeamBatch, buildTeamBatchResult, buildTeamRequest, parseTeamFile } from '../../src/data/teamAssess';
import { fromB64, looksLikeMapFile, MAP_PACK_FORMAT, mapFileName, missingFrom, parseMapFile, parseMapPack, safeStyle, toB64, validBbox } from '../../src/map/pack';
import { OFM, type SavedArea } from '../../src/map/store';
import { bboxAround, tileXY, type Bbox } from '../../src/map/tiles';

/**
 * Saved street maps from another device (src/map/pack.ts): one person saves the area, the team gets it by file.
 * The file comes from elsewhere, so every part is checked before it is kept.
 */

const area = bboxAround(-74.1365, 40.8506, 2.6);
const z14 = (() => {
  const p = tileXY(-74.1365, 40.8506, 14);
  return `14/${Math.floor(p.x)}/${Math.floor(p.y)}`;
})();
const style = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 8,
    sources: { openmaptiles: { type: 'vector', url: `${OFM}/planet` }, ne2_shaded: { type: 'raster', tiles: [`${OFM}/natural_earth/{z}/{x}/{y}.png`] } },
    glyphs: `${OFM}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${OFM}/sprites/ofm_f384/ofm`,
    layers: [{ id: 'bg', type: 'background' }],
    ...over,
  });
const b64 = (s: string) => toB64(new TextEncoder().encode(s));
const PNG = toB64(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const pack = (over: Record<string, unknown> = {}) => ({
  format: MAP_PACK_FORMAT,
  version: 1,
  exportedAt: '2026-11-26T12:00:00.000Z',
  areas: [{ bbox: area, tiles: 17, bytes: 1_800_000, savedAt: 1 }],
  res: {
    'styles/positron': b64(style()),
    'sprites/ofm_f384/ofm@2x.png': PNG,
    'sprites/ofm_f384/ofm.json': b64('{"park":{"x":0}}'),
    'fonts/Noto%20Sans%20Regular/0-255.pbf': b64('glyphs'),
  },
  tiles: { [z14]: b64('tile'), '13/2408/3075': '' },
  ...over,
});

describe('a map file from a teammate', () => {
  it('keeps its areas, its tiles inside them and OpenFreeMap’s styles, sprites and fonts', () => {
    const p = parseMapPack(pack());
    expect(p).toMatchObject({ ok: true, skipped: 0 });
    if (!p.ok) throw new Error('not parsed');
    expect(p.pack.areas).toEqual([{ bbox: area, tiles: 17, bytes: 1_800_000, savedAt: 1 }]);
    expect(Object.keys(p.pack.tiles).sort()).toEqual(['13/2408/3075', z14].sort());
    expect(Object.keys(p.pack.res)).toHaveLength(4);
    expect(looksLikeMapFile(JSON.stringify(pack()))).toBe(true);
    expect(parseMapFile(JSON.stringify(pack()))).toMatchObject({ ok: true });
  });

  it('leaves out a tile outside its areas, above zoom 14 or below 8, or not base64', () => {
    const p = parseMapPack(pack({ tiles: { [z14]: b64('ok'), '14/0/0': b64('far away'), '15/9634/12302': b64('x'), '7/37/48': b64('x'), '12/1204/1537': 'not base64!' } }));
    expect(p).toMatchObject({ ok: true, skipped: 4 });
    if (p.ok) expect(Object.keys(p.pack.tiles)).toEqual([z14]);
  });

  it('keeps only files at OpenFreeMap’s own paths, of the kind the path says', () => {
    const p = parseMapPack(
      pack({
        res: {
          'styles/positron': b64(style()),
          planet: b64('{"tiles":["https://evil.example/{z}/{x}/{y}"]}'), // the TileJSON is never taken from a file
          '../../sw.js': b64('x'),
          'sprites/ofm_f384/ofm.png': b64('not a png'),
          'sprites/ofm_f384/ofm.json': b64('[not json'),
        },
      }),
    );
    expect(p).toMatchObject({ ok: true, skipped: 4 });
    if (p.ok) expect(Object.keys(p.pack.res)).toEqual(['styles/positron']);
  });

  it('drops a style that would send the map anywhere but OpenFreeMap', () => {
    expect(safeStyle(style())).toBe(true);
    expect(safeStyle(style({ glyphs: 'https://evil.example/{fontstack}/{range}.pbf' }))).toBe(false);
    expect(safeStyle(style({ sprite: 'https://evil.example/s' }))).toBe(false);
    expect(safeStyle(style({ sources: { x: { type: 'vector', tiles: ['https://evil.example/{z}/{x}/{y}'] } } }))).toBe(false);
    expect(safeStyle(style({ sources: { x: { type: 'geojson', data: 'https://evil.example/where.json' } } }))).toBe(false);
    expect(safeStyle('{')).toBe(false);
    const p = parseMapPack(pack({ res: { 'styles/dark': b64(style({ glyphs: 'https://evil.example/{fontstack}/{range}.pbf' })) } }));
    expect(p).toMatchObject({ ok: true, skipped: 1 });
  });

  it('refuses what isn’t one, a newer version, no valid area, or an area too big for one download', () => {
    expect(parseMapPack({ format: 'lantern-handoff', version: 1 })).toEqual({ ok: false, error: 'not_map_file' });
    expect(parseMapPack(pack({ version: 2 }))).toEqual({ ok: false, error: 'newer_version' });
    expect(parseMapPack(pack({ areas: [{ bbox: [10, 10, 5, 5] }] }))).toEqual({ ok: false, error: 'bad_file' });
    expect(parseMapPack(pack({ areas: [{ bbox: bboxAround(-74.1, 40.85, 150) }] }))).toEqual({ ok: false, error: 'bad_file' });
    expect(parseMapFile('{nope')).toEqual({ ok: false, error: 'not_json' });
    expect(validBbox(area)).toBe(true);
    expect(validBbox([-200, 0, 0, 1])).toBe(false);
  });

  it('round-trips bytes through base64, and refuses broken base64', () => {
    const bytes = new Uint8Array(70_000).map((_, i) => i % 251);
    expect(fromB64(toB64(bytes))).toEqual(bytes);
    expect(fromB64('abc')).toBeNull();
    expect(mapFileName(2, new Date(2026, 10, 26))).toBe('lantern-map-2-areas-1126.json');
    expect(mapFileName(1, new Date(2026, 10, 26))).toBe('lantern-map-1-area-1126.json');
  });
});

describe('maps with a team laptop', () => {
  const saved = (bbox: Bbox, id = 'a1'): SavedArea => ({ id, bbox, tiles: 17, bytes: 1000, savedAt: 1 });

  it('sends back only the laptop’s areas the phone doesn’t already have', () => {
    const town = bboxAround(-74.1, 40.85, 4);
    const inside = bboxAround(-74.1, 40.85, 1);
    const elsewhere = bboxAround(-73.5, 40.7, 3);
    expect(missingFrom([saved(inside), saved(elsewhere, 'a2')], [town]).map((a) => a.id)).toEqual(['a2']);
    expect(missingFrom([saved(town)], [])).toHaveLength(1);
  });

  it('a batch carries the phone’s maps and its areas; the results carry the laptop’s maps; both survive parsing', () => {
    const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
    const inc = { id: 'riverside01', name: 'Riverside flood' };
    const req = buildTeamRequest(inc, { id: 'rep1abc', createdAt: Date.UTC(2026, 10, 17, 15) }, { note: 'Roof gone.', area: 'Elm Street', photos: [{ base64: JPEG, width: 1, height: 1 }] });
    const batch = buildTeamBatch(inc, [req], new Date(), { pack: pack(), have: [area] });
    const parsed = parseTeamFile(JSON.stringify(batch));
    expect(parsed).toMatchObject({ ok: true, kind: 'batch', file: { maps: { have: [area], pack: { format: MAP_PACK_FORMAT } } } });
    // Something that isn't a map pack is not passed on.
    const odd = parseTeamFile(JSON.stringify({ ...batch, maps: { pack: { format: 'other' }, have: [[1, 2, 3, 'x']] } }));
    expect(odd).toMatchObject({ ok: true, kind: 'batch' });
    if (odd.ok && odd.kind === 'batch') expect(odd.file.maps).toEqual({ have: [] });
    const back = parseTeamFile(JSON.stringify(buildTeamBatchResult('riverside01', [], new Date(), pack())));
    expect(back).toMatchObject({ ok: true, kind: 'batch_result', file: { maps: { pack: { format: MAP_PACK_FORMAT } } } });
    expect(JSON.stringify(buildTeamBatchResult('riverside01', []))).not.toContain('maps');
  });
});
