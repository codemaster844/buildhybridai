/**
 * The county's files (CSV, KML, GeoJSON) and the EOC message load after the first screen: the JS budget is
 * tight, and nobody needs them before Command opens. App starts the load as soon as it has rendered, so they are
 * here before anyone presses a button, offline included. A failed load can be tried again (src/app/lazyChunk.ts).
 */
import { signal } from '@preact/signals';
import { lazyChunk } from '../app/lazyChunk';
import { L } from '../i18n';
import { notLoaded } from './notLoaded';

type ExportFiles = typeof import('../data/exportFiles');
const chunk = lazyChunk('exportFiles', () => import('../data/exportFiles'));
/** The module once it has loaded; a component that reads it renders again when it arrives. */
export const exportFiles = signal<ExportFiles | undefined>(undefined);
export const loadExportFiles = (): Promise<ExportFiles> => chunk.load().then((m) => (exportFiles.value = m));

/** Runs `use` now when the module is here, else once it loads; a failed load says so in `warn`. */
export function withExportFiles(warn: (text: string) => void, use: (m: ExportFiles) => void): void {
  const m = exportFiles.value;
  if (m) return use(m);
  loadExportFiles().then(use, (e: unknown) =>
    warn(notLoaded(e, L("Couldn't make that file: part of Lantern didn't load. Try again once online.", 'No se pudo crear ese archivo: una parte de Lantern no se cargó. Vuelva a intentarlo con conexión.'))),
  );
}
