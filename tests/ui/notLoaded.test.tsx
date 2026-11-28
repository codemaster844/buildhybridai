import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/preact';
import { ChunkGone } from '../../src/app/lazyChunk';
import { setUiLang } from '../../src/i18n';
import { notLoaded, UpdatedLine } from '../../src/ui/notLoaded';

/**
 * Code that is gone since Lantern was published again: the reload sentence promises that saved reports
 * stay only where this browser keeps Lantern's data (a sandboxed frame or a private window may keep nothing).
 */
describe('the reload words', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setUiLang('en');
  });

  it('where storage works: saved reports stay, and Lantern as the page itself has its own Reload', () => {
    vi.stubGlobal('indexedDB', {}); // jsdom has none; a browser that keeps data has both
    render(<UpdatedLine />);
    const line = screen.getByRole('alert');
    expect(line.textContent).toContain('Lantern was updated since this page opened. Reload the page to use this; saved reports stay on this device.');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });

  it("where storage refuses (a reload starts over): no promise, in English and Spanish", () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    const e = new ChunkGone('gone');
    expect(notLoaded(e, 'words')).toBe("Lantern was updated since this page opened. Reload the page to use this. This browser isn't keeping Lantern's data here, so a reload starts over.");
    setUiLang('es');
    expect(notLoaded(e, 'palabras')).toBe('Lantern se actualizó desde que se abrió esta página. Vuelva a cargar la página para usar esto. Este navegador no guarda aquí los datos de Lantern, así que al volver a cargar se empieza de nuevo.');
  });

  it("any other failure keeps the caller's own words", () => {
    expect(notLoaded(new TypeError('Failed to fetch dynamically imported module'), "Couldn't load the check. Try again once online.")).toBe("Couldn't load the check. Try again once online.");
  });
});
