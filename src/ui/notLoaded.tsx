/**
 * What Lantern says when code that loads on first use didn't arrive (src/app/lazyChunk.ts): the caller's own
 * words for a connection that failed, or, when the file is gone because Lantern was published again since this
 * page opened, that a reload fixes it (no retry can).
 */
import { ChunkGone } from '../app/lazyChunk';
import { L } from '../i18n';
import { isEmbedded } from './frame';

export const isGone = (e: unknown): boolean => e instanceof ChunkGone;

/**
 * Whether this browser keeps Lantern's data across a reload. A sandboxed frame with an opaque origin, or a
 * private window that refuses storage, keeps nothing (the demo then runs from memory), and there a reload
 * starts over.
 */
function keepsData(): boolean {
  try {
    const s = window.localStorage;
    s.setItem('lantern.keeps.v1', '1');
    s.removeItem('lantern.keeps.v1');
    return typeof indexedDB !== 'undefined';
  } catch {
    return false;
  }
}

const updated = () =>
  keepsData()
    ? L(
        'Lantern was updated since this page opened. Reload the page to use this; saved reports stay on this device.',
        'Lantern se actualizó desde que se abrió esta página. Vuelva a cargar la página para usar esto; los informes guardados siguen en este dispositivo.',
      )
    : L(
        "Lantern was updated since this page opened. Reload the page to use this. This browser isn't keeping Lantern's data here, so a reload starts over.",
        'Lantern se actualizó desde que se abrió esta página. Vuelva a cargar la página para usar esto. Este navegador no guarda aquí los datos de Lantern, así que al volver a cargar se empieza de nuevo.',
      );

/** For a toast: the caller's words, or the reload sentence. */
export const notLoaded = (e: unknown, words: string): string => (isGone(e) ? updated() : words);

/**
 * The reload sentence as a line, with a Reload button where Lantern is the page itself (an installed app has no
 * browser reload to press; in another page's frame, a reload belongs to that page).
 */
export function UpdatedLine() {
  return (
    <p class="error" role="alert">
      {updated()}{' '}
      {!isEmbedded() && (
        <button type="button" class="link-btn" onClick={() => location.reload()}>
          {L('Reload', 'Volver a cargar')}
        </button>
      )}
    </p>
  );
}
