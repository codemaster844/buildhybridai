/**
 * The try-out prompts (sample photos, practice reports, sample team-laptop files) are for a first look with
 * nothing of one's own. Once this device has taken or chosen a photo of its own, they step aside for good.
 */
import { signal } from '@preact/signals';

const KEY = 'lantern.ownPhotos.v1';

function load(): boolean {
  try {
    return globalThis.localStorage?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export const ownPhotos = signal(load());

export function markOwnPhotos(): void {
  if (ownPhotos.value) return;
  ownPhotos.value = true;
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    /* storage blocked: this visit only */
  }
}
