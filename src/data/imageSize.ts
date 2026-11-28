/**
 * Image dimensions from the file header, without decoding the pixels.
 *
 * Why: a 12 MP phone photo decodes to about 48 MB of pixels. Decoding three at full size at once
 * (the old path) added about 210 MB to the tab at its peak, enough for Android to kill the tab on
 * a low-end phone. Knowing the size up front lets `createImageBitmap` decode straight to the
 * target size (about 86 MB peak for three photos, one after another, measured in Chromium 141).
 *
 * Returns the size *as displayed*: an EXIF orientation of 5–8 (portrait photos from most phones)
 * swaps width and height, because Chrome applies the orientation before resizing.
 * Returns null for anything it does not recognise; the caller then decodes at full size.
 */
export interface ImageSize {
  width: number;
  height: number;
}

export function imageSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return pngSize(bytes);
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes);
  return null;
}

function be16(b: Uint8Array, i: number): number {
  return (b[i] << 8) | b[i + 1];
}
function be32(b: Uint8Array, i: number): number {
  return ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
}

function pngSize(b: Uint8Array): ImageSize | null {
  // Signature (8), then the IHDR chunk: length (4), "IHDR" (4), width (4), height (4).
  if (b[12] !== 0x49 || b[13] !== 0x48 || b[14] !== 0x44 || b[15] !== 0x52) return null;
  const width = be32(b, 16);
  const height = be32(b, 20);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** Start-of-frame markers carry the size (C4 = DHT, C8 = JPG extension, CC = DAC are not frames). */
const isSof = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

function jpegSize(b: Uint8Array): ImageSize | null {
  let orientation = 1;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    // Standalone markers have no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end of image / start of scan before any frame header
    const len = be16(b, i + 2);
    if (len < 2) return null;
    if (marker === 0xe1) orientation = exifOrientation(b, i + 4, len - 2) ?? orientation;
    if (isSof(marker)) {
      if (i + 9 > b.length) return null;
      const height = be16(b, i + 5);
      const width = be16(b, i + 7);
      if (!width || !height) return null;
      return orientation >= 5 && orientation <= 8 ? { width: height, height: width } : { width, height };
    }
    i += 2 + len;
  }
  return null;
}

/** EXIF orientation (tag 0x0112 in IFD0) from an APP1 segment, if present. */
function exifOrientation(b: Uint8Array, start: number, len: number): number | null {
  const end = Math.min(b.length, start + len);
  // "Exif\0\0"
  if (end - start < 14 || b[start] !== 0x45 || b[start + 1] !== 0x78 || b[start + 2] !== 0x69 || b[start + 3] !== 0x66) return null;
  const tiff = start + 6;
  const little = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
  if (!little && !(b[tiff] === 0x4d && b[tiff + 1] === 0x4d)) return null;
  const u16 = (i: number) => (little ? b[i] | (b[i + 1] << 8) : be16(b, i));
  const u32 = (i: number) => (little ? (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + ((b[i + 3] << 24) >>> 0) : be32(b, i));
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return null;
  const count = u16(ifd);
  for (let k = 0; k < count; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > end) return null;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** The target size for a longest side of `maxDim`, never upscaling. */
export function fitWithin(size: ImageSize, maxDim: number): ImageSize {
  const scale = Math.min(1, maxDim / Math.max(size.width, size.height));
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) };
}
