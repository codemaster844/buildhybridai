import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { EngineRequest, InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { setUiLang } from '../../src/i18n';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { setTourView } from '../../src/ui/tourState';

/**
 * A phone whose storage is full: Lantern can't keep the report on the device. The volunteer reads
 * why in plain words, in the interface language, and the draft is still in the form to try again.
 */

class FullStore extends MemoryEvidenceStore {
  override async save() {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  }
}

async function setup() {
  const calls: EngineRequest[] = [];
  const engine: InferenceEngine = {
    async deviceAvailability() {
      return 'available';
    },
    async initializeDevice() {},
    async generate(req) {
      calls.push(req);
      return { text: JSON.stringify({ occupants: 0, needs: [], hazards: [], personalNames: [] }), source: 'on_device', cloudBytes: 0 };
    },
  };
  const repo = new MemoryRepo();
  const c = createController({ engine, repo, evidence: new FullStore(), newId: () => 'id1abcdef' });
  c.actions.setOnline(true);
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'user-1' });
  repo.watchReports('incident01', (r) => c.actions.setReports(r));
  setTourView('hidden');
  render(
    <ControllerContext.Provider value={c}>
      <App appCheck="Debug token (local)" projectId="demo-lantern" shareUrl="http://x/?incident=incident01" onNewIncident={() => {}} onJoinIncident={() => {}} />
    </ControllerContext.Provider>,
  );
  return { c, calls };
}

afterEach(() => setUiLang('en'));

describe("Assess when this device's storage is full", () => {
  for (const lang of ['en', 'es'] as const) {
    it(`says why in plain words (${lang}), never the browser's error, and keeps the note in the form`, async () => {
      setUiLang(lang);
      const { c, calls } = await setup();
      const note = lang === 'en' ? 'Shingles gone on the north side, attic wet.' : 'Faltan tejas en el lado norte, ático mojado.';
      const box = screen.getByPlaceholderText(/Water about 2 ft|Agua de unos 2 pies/) as HTMLTextAreaElement;
      fireEvent.input(box, { target: { value: note } });
      fireEvent.click(screen.getByRole('button', { name: lang === 'en' ? /Assess damage/ : /Evaluar daños/ }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(
        lang === 'en'
          ? "This device's storage is full, so the report wasn't saved and nothing was sent. Your photos and note are still in the form: free some space, then press Assess damage again."
          : 'El almacenamiento de este dispositivo está lleno, así que el informe no se guardó y no se envió nada. Sus fotos y la nota siguen en el formulario: libere espacio y vuelva a pulsar Evaluar daños.',
      );
      expect(alert.textContent).not.toMatch(/quota|QuotaExceeded/i);
      expect(box.value).toBe(note);
      expect(c.state.reports.value).toEqual([]);
      expect(calls.filter((r) => r.task !== 'extract')).toEqual([]);
    });
  }
});
