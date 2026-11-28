import type { EvidenceStore } from '../data/photos';

/** Object URL for a report's first local photo (caller revokes it). */
export async function loadPhotosFor(store: EvidenceStore, reportId: string): Promise<string | null> {
  try {
    const ev = await store.load(reportId);
    const first = ev?.photos[0];
    return first ? URL.createObjectURL(first.blob) : null;
  } catch {
    return null;
  }
}
