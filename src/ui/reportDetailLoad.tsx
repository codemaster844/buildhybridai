/**
 * A report's sheet loads after the first screen (it took the first visit past the JS budget). App starts the
 * load once it has rendered, so the sheet is here before anyone opens a report, offline included (the service
 * worker precaches it). A failed load can be tried again (src/app/lazyChunk.ts).
 */
import { useEffect, useState } from 'preact/hooks';
import { lazyChunk } from '../app/lazyChunk';
import type { ReportView } from '../data/repoCore';
import { L } from '../i18n';
import { isGone, UpdatedLine } from './notLoaded';
import { Sheet } from './Sheet';

const detail = lazyChunk('ReportDetail', () => import('./ReportDetail'));
export const loadReportDetail = detail.load;

export function OpenReport({ report, onClose }: { report: ReportView; onClose: () => void }) {
  const [mod, setMod] = useState(detail.loaded);
  const [failed, setFailed] = useState<false | 'offline' | 'gone'>(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (mod) return;
    let live = true;
    setFailed(false);
    detail.load().then(
      (m) => live && setMod(m),
      (e: unknown) => live && setFailed(isGone(e) ? 'gone' : 'offline'),
    );
    return () => {
      live = false;
    };
  }, [mod, tries]);
  if (mod) return <mod.ReportDetail report={report} onClose={onClose} />;
  if (!failed) return null;
  return (
    <Sheet id="report-detail" title={report.area || L('No street given', 'Sin calle')} onClose={onClose}>
      {failed === 'gone' ? (
        <UpdatedLine />
      ) : (
        <p role="alert">
          {L("The report couldn't open (no connection?). ", 'El informe no se pudo abrir (¿sin conexión?). ')}
          <button type="button" class="link-btn" onClick={() => setTries((n) => n + 1)}>
            {L('Try again', 'Reintentar')}
          </button>
        </p>
      )}
    </Sheet>
  );
}
