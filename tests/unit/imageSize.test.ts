import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fitWithin, imageSize } from '../../src/data/imageSize';

const file = (p: string) => new Uint8Array(readFileSync(new URL(`../../${p}`, import.meta.url)));

/** A synthetic JPEG header: SOI, optional APP1 EXIF (orientation), optional filler segment, SOF. */
function jpeg(opts: { width: number; height: number; orientation?: number; bigEndian?: boolean; sof?: number; filler?: number }): Uint8Array {
  const out: number[] = [0xff, 0xd8];
  if (opts.orientation) {
    const be = !!opts.bigEndian;
    const u16 = (v: number) => (be ? [v >> 8, v & 255] : [v & 255, v >> 8]);
    const u32 = (v: number) => (be ? [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255] : [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24]);
    const tiff = [...(be ? [0x4d, 0x4d] : [0x49, 0x49]), ...u16(42), ...u32(8), ...u16(2),
      // An unrelated tag first (0x010f Make), then orientation (0x0112, SHORT, count 1).
      ...u16(0x010f), ...u16(2), ...u32(4), ...u32(0),
      ...u16(0x0112), ...u16(3), ...u32(1), ...u16(opts.orientation), 0, 0, ...u32(0)];
    const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    out.push(0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body);
  }
  if (opts.filler) out.push(0xff, 0xe2, (opts.filler + 2) >> 8, (opts.filler + 2) & 255, ...new Array(opts.filler).fill(0));
  const sof = opts.sof ?? 0xc0;
  out.push(0xff, sof, 0, 17, 8, opts.height >> 8, opts.height & 255, opts.width >> 8, opts.width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  out.push(0xff, 0xda, 0, 2);
  return new Uint8Array(out);
}

describe('imageSize (header only, no decode)', () => {
  it('reads real JPEG and PNG files', () => {
    expect(imageSize(file('e2e/fixtures/flood.jpg'))).toEqual({ width: 960, height: 720 });
    expect(imageSize(file('public/samples/illustration-tree-on-roof.jpg'))).toEqual({ width: 960, height: 720 });
    expect(imageSize(file('public/icons/icon-192.png'))).toEqual({ width: 192, height: 192 });
  });

  it('a real EXIF-rotated photo (orientation 6) reports its displayed size, portrait', () => {
    // Stored 64×48; phones save portrait shots this way. Chrome rotates before resizing.
    expect(imageSize(file('tests/fixtures/exif-orientation6-64x48.jpg'))).toEqual({ width: 48, height: 64 });
  });

  it('a 12 MP camera header, in either byte order, with every orientation', () => {
    for (const bigEndian of [false, true])
      for (let o = 1; o <= 8; o++)
        expect(imageSize(jpeg({ width: 4032, height: 3024, orientation: o, bigEndian })), `orientation ${o}`).toEqual(
          o >= 5 ? { width: 3024, height: 4032 } : { width: 4032, height: 3024 },
        );
  });

  it('progressive JPEGs (SOF2) and large segments before the frame header', () => {
    expect(imageSize(jpeg({ width: 3000, height: 2000, sof: 0xc2, filler: 60_000 }))).toEqual({ width: 3000, height: 2000 });
  });

  it('a DHT table (FFC4) is not mistaken for a frame header', () => {
    const b = jpeg({ width: 800, height: 600 });
    const withDht = new Uint8Array([0xff, 0xd8, 0xff, 0xc4, 0, 4, 9, 9, ...b.slice(2)]);
    expect(imageSize(withDht)).toEqual({ width: 800, height: 600 });
  });

  it('unknown or cut-off data gives null (the caller decodes at full size)', () => {
    expect(imageSize(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBeNull(); // WebP
    expect(imageSize(new Uint8Array([]))).toBeNull();
    expect(imageSize(jpeg({ width: 4032, height: 3024, orientation: 6 }).slice(0, 30))).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0x00, 0x00, 0x00]))).toBeNull();
  });
});

describe('fitWithin', () => {
  it('scales the longest side to the limit and never upscales', () => {
    expect(fitWithin({ width: 4032, height: 3024 }, 1024)).toEqual({ width: 1024, height: 768 });
    expect(fitWithin({ width: 3024, height: 4032 }, 1024)).toEqual({ width: 768, height: 1024 });
    expect(fitWithin({ width: 960, height: 720 }, 1024)).toEqual({ width: 960, height: 720 });
    expect(fitWithin({ width: 20000, height: 10 }, 1024)).toEqual({ width: 1024, height: 1 });
  });
});
