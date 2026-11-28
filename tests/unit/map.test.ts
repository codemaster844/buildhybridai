import { describe, expect, it } from 'vitest';
import { fontStacks, OFM } from '../../src/map/store';
import { nearestStreet, streetText, type Line } from '../../src/map/street';
import { blankStyle, prepareStyle, type StyleJson } from '../../src/map/style';
import { bboxAround, bboxKm, countTiles, inBbox, MAX_BYTES, MAX_TILES, saveCount, saveEstimate, sizeText, tileRange, tilesIn, tileXY } from '../../src/map/tiles';

describe('tile math', () => {
  it('puts a point in the right zoom 14 square (Clifton, NJ)', () => {
    const p = tileXY(-74.1365, 40.8506, 14);
    expect([Math.floor(p.x), Math.floor(p.y)]).toEqual([4817, 6151]);
    // Null Island sits on the corner of zoom 1's four squares.
    expect(tileXY(0, 0, 1)).toEqual({ x: 1, y: 1 });
  });

  it('counts a town-sized area well under OpenFreeMap’s 3,000-square limit, coarse zooms first', () => {
    const b = bboxAround(-74.1365, 40.8506, 5);
    const n = countTiles(b);
    expect(n).toBeGreaterThan(15);
    expect(n).toBeLessThan(200);
    const list = [...tilesIn(b)];
    expect(list).toHaveLength(n);
    expect(list[0]).toEqual({ z: 0, x: 0, y: 0 });
    expect(list.at(-1)!.z).toBe(14);
  });

  it('saves zoom 8 to 14 and estimates the size from measured tiles (a 2.6 km suburb came to 1.7 MB)', () => {
    const b = bboxAround(-74.1365, 40.8506, 2.6);
    expect(saveCount(b)).toBe(countTiles(b, 8, 14));
    expect(saveEstimate(b) / 1024 / 1024).toBeGreaterThan(1.2);
    expect(saveEstimate(b) / 1024 / 1024).toBeLessThan(3);
    // A 40 km metro area is past OpenFreeMap's 50 MB per download.
    expect(saveEstimate(bboxAround(-74.1, 40.85, 40))).toBeGreaterThan(MAX_BYTES);
  });

  it('flags a county-sized view as too many squares for one download', () => {
    expect(countTiles(bboxAround(-74.1, 40.85, 120))).toBeGreaterThan(MAX_TILES);
  });

  it('keeps ranges inside the world at its edges', () => {
    const r = tileRange([-180, -89, 180, 89], 2);
    expect(r).toEqual({ x0: 0, x1: 3, y0: 0, y1: 3 });
  });

  it('measures and tests a bbox', () => {
    const b = bboxAround(-74, 40.85, 4);
    const km = bboxKm(b);
    expect(km.w).toBeCloseTo(4, 1);
    expect(km.h).toBeCloseTo(4, 1);
    expect(inBbox(b, -74, 40.85)).toBe(true);
    expect(inBbox(b, -73.9, 40.85)).toBe(false);
    expect(sizeText(900)).toBe('1 KB');
    expect(sizeText(3.4 * 1024 * 1024)).toBe('3.4 MB');
    expect(sizeText(42 * 1024 * 1024)).toBe('42 MB');
    expect(sizeText(10 * 1024 ** 3)).toBe('10 GB');
    expect(sizeText(3.2 * 1024 ** 3)).toBe('3.2 GB');
  });
});

describe('street lookup', () => {
  // Metres around the point: Elm runs east-west 12 m north; Oak crosses it 40 m east; Pine is parallel, 90 m south.
  const lines: Line[] = [
    { name: 'Elm Street', pts: [[-300, -12], [300, -12]] },
    { name: 'Oak Avenue', pts: [[40, -300], [40, 300]] },
    { name: 'Pine Road', pts: [[-300, 90], [300, 90]] },
  ];

  it('names the nearest street and the street that meets it close by', () => {
    const s = nearestStreet(lines, [0, 0]);
    expect(s).toEqual({ street: 'Elm Street', cross: 'Oak Avenue', meters: 12 });
    expect(streetText(s!)).toBe('Elm Street near Oak Avenue');
  });

  it('never calls a parallel street a cross street', () => {
    const s = nearestStreet([lines[0]!, lines[2]!], [0, 0]);
    expect(s).toEqual({ street: 'Elm Street', meters: 12 });
    expect(streetText(s!)).toBe('Elm Street');
  });

  it('gives nothing when no street is close (a field, a big lot)', () => {
    expect(nearestStreet(lines, [-200, 200])).toBeNull();
    expect(nearestStreet([], [0, 0])).toBeNull();
  });

  it('merges a street split into pieces', () => {
    const s = nearestStreet([{ name: 'Elm Street', pts: [[-300, 50], [-100, 50]] }, { name: 'Elm Street', pts: [[-100, 5], [300, 5]] }], [0, 0]);
    expect(s?.meters).toBe(5);
  });
});

describe('map style', () => {
  const style: StyleJson = {
    version: 8,
    sources: {
      openmaptiles: { type: 'vector', url: `${OFM}/planet` },
      ne2_shaded: { type: 'raster', tiles: [`${OFM}/natural_earth/ne2sr/{z}/{x}/{y}.png`], maxzoom: 6 },
    },
    glyphs: `${OFM}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${OFM}/sprites/ofm_f384/ofm`,
    layers: [
      { id: 'bg', type: 'background' },
      { id: 'relief', type: 'raster', source: 'ne2_shaded' },
      { id: 'road-label', type: 'symbol', source: 'openmaptiles', layout: { 'text-font': ['Noto Sans Regular'] } },
      { id: 'place', type: 'symbol', source: 'openmaptiles', layout: { 'text-font': ['Noto Sans Bold'] } },
    ],
  };

  it('sends every file through lantern:// and drops the shaded relief', () => {
    const s = prepareStyle(style);
    expect(Object.keys(s.sources)).toEqual(['openmaptiles']);
    expect(s.sources.openmaptiles).toMatchObject({ type: 'vector', tiles: ['lantern://tile/{z}/{x}/{y}'], maxzoom: 14 });
    expect(String(s.sources.openmaptiles!.attribution)).toContain('OpenStreetMap');
    expect(s.layers.map((l) => l.id)).toEqual(['bg', 'road-label', 'place']);
    expect(s.glyphs).toBe('lantern://res/fonts/{fontstack}/{range}.pbf');
    expect(s.sprite).toBe('lantern://res/sprites/ofm_f384/ofm');
    expect(style.sources.ne2_shaded).toBeDefined(); // the input is left as it was
  });

  it('lists the font stacks to save for offline labels', () => {
    expect(fontStacks(style).sort()).toEqual(['Noto Sans Bold', 'Noto Sans Regular']);
    expect(fontStacks({ layers: [] })).toEqual(['Noto Sans Regular']);
  });

  it('has a plain fallback for no saved style and no signal', () => {
    expect(blankStyle(true).layers).toHaveLength(1);
    expect(Object.keys(blankStyle(false).sources)).toHaveLength(0);
  });
});
