import { createStore, del, get, set, type UseStore } from 'idb-keyval';
import type { ImageInput } from '../ai/engine';
import type { NoteLanguage } from '../ai/types';
import { fitWithin, imageSize, type ImageSize } from './imageSize';

/**
 * Local evidence: photos and the raw (unredacted) note stay on this device in IndexedDB.
 * They are never written to Firestore or Cloud Storage. Photos go to the cloud only for an
 * AI request the volunteer explicitly consented to.
 */

export interface StoredPhoto {
  blob: Blob;
  base64: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  /** Description of a bundled sample photo (demo engine only; never sent to a model). */
  hint?: string;
}

export interface LocalEvidence {
  photos: StoredPhoto[];
  /** Raw note as typed. Kept local; only the redacted form syncs. */
  note: string;
  area: string;
  /** Language the note was written in (absent = English). */
  lang?: NoteLanguage;
}

export interface EvidenceStore {
  save(reportId: string, evidence: LocalEvidence): Promise<void>;
  load(reportId: string): Promise<LocalEvidence | undefined>;
  remove(reportId: string): Promise<void>;
}

export class IdbEvidenceStore implements EvidenceStore {
  private store: UseStore | undefined;
  private db() {
    return (this.store ??= createStore('lantern-evidence', 'evidence'));
  }
  async save(id: string, e: LocalEvidence) {
    await set(id, e, this.db());
  }
  async load(id: string) {
    return (await get(id, this.db())) as LocalEvidence | undefined;
  }
  async remove(id: string) {
    await del(id, this.db());
  }
}

export class MemoryEvidenceStore implements EvidenceStore {
  data = new Map<string, LocalEvidence>();
  async save(id: string, e: LocalEvidence) {
    this.data.set(id, e);
  }
  async load(id: string) {
    return this.data.get(id);
  }
  async remove(id: string) {
    this.data.delete(id);
  }
}

export function toImageInputs(photos: StoredPhoto[]): ImageInput[] {
  return photos.map((p) => (p.hint ? { mimeType: p.mimeType, base64: p.base64, hint: p.hint } : { mimeType: p.mimeType, base64: p.base64 }));
}

/**
 * Normalize any photo to a JPEG of at most `maxDim` px, on-device.
 *  - The on-device model accepts only JPEG/PNG (a WebP/HEIC would silently force the cloud path).
 *  - Re-encoding strips EXIF metadata, including GPS coordinates embedded by phone cameras.
 *  - Smaller images keep on-device prompts within the model's input quota.
 */
export async function preparePhoto(file: Blob, maxDim = 1024, quality = 0.85): Promise<StoredPhoto> {
  const bitmap = await decodeAtMost(file, maxDim);
  const { width, height } = fitWithin(bitmap, maxDim);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas not available');
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode photo'))), 'image/jpeg', quality),
  );
  // Release the canvas's pixels now rather than at the next garbage collection (low-memory phones).
  canvas.width = canvas.height = 0;
  return { blob, base64: await blobToBase64(blob), mimeType: 'image/jpeg', width, height };
}

/**
 * Decode a photo already scaled to fit `maxDim`, when the header gives its size (JPEG, PNG):
 * Chrome then never holds the full-size pixels. Anything else, or a browser that refuses the
 * resize options, decodes at full size and is scaled on the canvas as before.
 */
async function decodeAtMost(file: Blob, maxDim: number): Promise<ImageBitmap> {
  let size: ImageSize | null = null;
  try {
    // The frame header sits after the EXIF block (often with a thumbnail): 256 KB is plenty.
    size = imageSize(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()));
  } catch {
    size = null;
  }
  if (size && Math.max(size.width, size.height) > maxDim) {
    const target = fitWithin(size, maxDim);
    try {
      return await createImageBitmap(file, { resizeWidth: target.width, resizeHeight: target.height, resizeQuality: 'high' });
    } catch {
      /* resize options unsupported: decode at full size below */
    }
  }
  return createImageBitmap(file);
}

/**
 * Prepare photos one after another (in parallel, three camera photos would be decoded at once),
 * until `room` are ready. A file the browser can't decode (a HEIC in Chrome) is counted and
 * skipped, so it never costs the volunteer the good photos dropped with it.
 */
export async function preparePhotos(files: Blob[], room: number, maxDim = 1024): Promise<{ photos: StoredPhoto[]; unreadable: number }> {
  const photos: StoredPhoto[] = [];
  let unreadable = 0;
  for (const f of files) {
    if (photos.length >= room) break;
    try {
      photos.push(await preparePhoto(f, maxDim));
    } catch {
      unreadable++;
    }
  }
  return { photos, unreadable };
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
