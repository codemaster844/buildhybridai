/**
 * The street maps, the street lookup and Ready for the field load on first use: none is needed for the first
 * screen, and MapLibre alone is several times the first screen's JS budget. The service worker precaches all
 * three, so they open with no signal after the first visit. A failed load can be tried again (lazyChunk.ts).
 */
import { useEffect, useState } from 'preact/hooks';
import { lazyChunk, type LazyChunk } from '../app/lazyChunk';

export const mapChunk = lazyChunk('MapView', () => import('../map/MapView'));
export const streetChunk = lazyChunk('street', () => import('../map/street'));
export const kitChunk = lazyChunk('FieldKit', () => import('./FieldKit'));

/** The module once it has loaded; undefined while it loads (or before `want`), null when it couldn't. */
export function useChunk<T>(c: LazyChunk<T>, want = true): T | undefined | null {
  const [m, setM] = useState<T | undefined | null>(c.loaded);
  useEffect(() => {
    if (!want || m) return;
    let live = true;
    c.load().then(
      (v) => live && setM(v),
      () => live && setM(null),
    );
    return () => void (live = false);
  }, [want]);
  return m;
}
