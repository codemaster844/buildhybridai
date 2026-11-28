import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { preparePhoto, preparePhotos } from '../../src/data/photos';

/**
 * A 12 MP photo is about 48 MB of pixels. `preparePhoto` reads the size from the header and asks
 * the browser to decode straight to the target size, and `preparePhotos` takes one photo at a time
 * (c507d80: three camera photos went from +304 MB at the peak to about +130 MB). The perf test's
 * memory line can't tell a full-size decode one at a time (+162–165 MB) from this, so these pin the
 * calls themselves. No browser here: createImageBitmap, the canvas and FileReader are stand-ins.
 */

const fixture = (p: string) => new Blob([readFileSync(new URL(`../../${p}`, import.meta.url))], { type: 'image/jpeg' });

type Opts = { resizeWidth?: number; resizeHeight?: number; resizeQuality?: string };

/** A bitmap the size the browser would decode: the resize options when given, else the full size. */
const bitmap = (full: { width: number; height: number }, opts?: Opts) => ({
  width: opts?.resizeWidth ?? full.width,
  height: opts?.resizeHeight ?? full.height,
  close: vi.fn(),
});
let decode: Mock<(file: Blob, opts?: Opts) => Promise<ReturnType<typeof bitmap>>>;
let drawn: { width: number; height: number }[];

beforeEach(() => {
  drawn = [];
  decode = vi.fn(async (_file: Blob, opts?: Opts) => bitmap({ width: 960, height: 720 }, opts));
  vi.stubGlobal('createImageBitmap', (...a: [Blob, Opts?]) => decode(...a));
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: (_b: unknown, _x: number, _y: number, width: number, height: number) => drawn.push({ width, height }) }),
        toBlob: (cb: (b: Blob) => void) => cb(new Blob([new Uint8Array(canvas.width * canvas.height ? 8 : 0)], { type: 'image/jpeg' })),
      };
      return canvas;
    },
  });
  vi.stubGlobal(
    'FileReader',
    class {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      error = null;
      readAsDataURL(b: Blob) {
        void b.arrayBuffer().then((buf) => {
          this.result = `data:${b.type};base64,${Buffer.from(buf).toString('base64')}`;
          this.onload?.();
        });
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('photos decode at their target size', () => {
  it('a photo larger than the target: one decode, straight to the target size (960×720 → 480×360)', async () => {
    const file = fixture('e2e/fixtures/flood.jpg');
    const out = await preparePhoto(file, 480);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledWith(file, { resizeWidth: 480, resizeHeight: 360, resizeQuality: 'high' });
    expect(drawn).toEqual([{ width: 480, height: 360 }]);
    expect(out).toMatchObject({ width: 480, height: 360, mimeType: 'image/jpeg' });
  });

  it('a portrait photo by EXIF: the target is upright (64×48 stored, orientation 6 → 24×32)', async () => {
    decode.mockImplementation(async (_f: Blob, opts?: Opts) => bitmap({ width: 48, height: 64 }, opts));
    const file = fixture('tests/fixtures/exif-orientation6-64x48.jpg');
    const out = await preparePhoto(file, 32);
    expect(decode).toHaveBeenCalledWith(file, { resizeWidth: 24, resizeHeight: 32, resizeQuality: 'high' });
    expect(out).toMatchObject({ width: 24, height: 32 });
  });

  it('a photo within the target: decoded as it is, no resize asked', async () => {
    const file = fixture('e2e/fixtures/flood.jpg');
    const out = await preparePhoto(file, 1024);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(decode.mock.calls[0]).toEqual([file]);
    expect(out).toMatchObject({ width: 960, height: 720 });
  });

  it('a browser that refuses the resize options: decoded at full size, then scaled on the canvas', async () => {
    decode.mockImplementation(async (_f: Blob, opts?: Opts) => {
      if (opts) throw new TypeError('resize options not supported');
      return bitmap({ width: 960, height: 720 });
    });
    const out = await preparePhoto(fixture('e2e/fixtures/flood.jpg'), 480);
    expect(decode).toHaveBeenCalledTimes(2);
    expect(decode.mock.calls[1]).toHaveLength(1);
    expect(drawn).toEqual([{ width: 480, height: 360 }]);
    expect(out).toMatchObject({ width: 480, height: 360 });
  });

  it('a file whose header gives no size: decoded at full size, then scaled on the canvas', async () => {
    const file = new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])], { type: 'image/webp' });
    const out = await preparePhoto(file, 480);
    expect(decode.mock.calls).toEqual([[file]]);
    expect(out).toMatchObject({ width: 480, height: 360 });
  });

  it('three photos: one at a time, the next decode only after the last one is done', async () => {
    const pending: (() => void)[] = [];
    decode.mockImplementation(
      (_f: Blob, opts?: Opts) => new Promise((resolve) => pending.push(() => resolve(bitmap({ width: 960, height: 720 }, opts)))),
    );
    const files = [0, 1, 2].map(() => fixture('e2e/fixtures/flood.jpg'));
    const all = preparePhotos(files, 3, 480);
    for (let i = 1; i <= 3; i++) {
      await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(i));
      await new Promise((r) => setTimeout(r, 20));
      expect(decode).toHaveBeenCalledTimes(i);
      pending.shift()!();
    }
    const { photos, unreadable } = await all;
    expect(photos.map((p) => [p.width, p.height])).toEqual([
      [480, 360],
      [480, 360],
      [480, 360],
    ]);
    expect(unreadable).toBe(0);
  });
});
