import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import type { ReportView } from '../../src/data/repoCore';
import { setUiLang } from '../../src/i18n';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { setTourView } from '../../src/ui/tourState';

/**
 * Assess hands focus to its result once the result card shows the new report, in either order:
 * the demo's card renders before Assess resolves, the hosted build's a frame or more after
 * (Firestore's listener). A card that shows more than 3 s late, or after the visitor left the
 * Field view, moves nothing.
 */

const TRIAGE = JSON.stringify({
  damageLevel: 'minor',
  structureType: 'single_family',
  hazards: [],
  needs: [],
  waterLineInches: 0,
  occupants: 0,
  summary: 'Minor damage.',
  confidence: 'high',
  personalNames: [],
});

const engine: InferenceEngine = {
  async deviceAvailability() {
    return 'available';
  },
  async initializeDevice() {},
  async generate(req) {
    const text = req.task === 'extract' ? JSON.stringify({ occupants: 0, needs: [], hazards: [], personalNames: [] }) : TRIAGE;
    return { text, source: 'on_device', cloudBytes: 0 };
  },
};

/** Delivers report lists `delayMs` late, as Firestore's listener does on the hosted build. */
class LateRepo extends MemoryRepo {
  constructor(private delayMs: number) {
    super();
  }
  override watchReports(incidentId: string, cb: (reports: ReportView[], full: boolean) => void) {
    return super.watchReports(incidentId, (r, full) => (this.delayMs ? setTimeout(() => cb(r, full), this.delayMs) : cb(r, full)));
  }
}

async function setup(delayMs: number) {
  const repo = new LateRepo(delayMs);
  let n = 0;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `id${++n}abcdef`, now: () => Date.UTC(2026, 10, 14, 15) });
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'user-1' });
  repo.watchReports('incident01', (r) => c.actions.setReports(r));
  render(
    <ControllerContext.Provider value={c}>
      <App appCheck="Debug token (local)" projectId="demo-lantern" shareUrl="" onNewIncident={() => {}} onJoinIncident={() => {}} />
    </ControllerContext.Provider>,
  );
  return c;
}

async function pressAssess() {
  const note = screen.getByPlaceholderText(/Water about 2 ft/) as HTMLTextAreaElement;
  fireEvent.input(note, { target: { value: 'Shingles off the roof, no water inside.' } });
  const submit = document.getElementById('assess-submit') as HTMLButtonElement;
  submit.focus();
  fireEvent.click(submit);
  await waitFor(() => expect(note.value).toBe(''));
}

const resultTitle = () => document.getElementById('result-title');
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  setUiLang('en');
  setTourView('hidden');
  history.replaceState(null, '', '#field');
});

describe('after Assess, focus goes to the result', () => {
  it('when the card already shows the report as Assess resolves (the demo)', async () => {
    await setup(0);
    await pressAssess();
    // The file's first render loads the lazy chunks: from a fresh clone under load (no transform
    // cache) that took 1.8 s here, past waitFor's default 1 s. Timing is the 3 s tests' job.
    await waitFor(() => expect(document.activeElement).toBe(resultTitle()), { timeout: 3000 });
  });

  it('when the card shows it a moment later (the hosted build)', async () => {
    await setup(800);
    await pressAssess();
    expect(resultTitle()).toBeNull(); // the card isn't there yet
    await waitFor(() => expect(document.activeElement).toBe(resultTitle()), { timeout: 3000 });
  });

  it('not when the card shows it more than 3 s later', async () => {
    await setup(4500);
    await pressAssess();
    await waitFor(() => expect(resultTitle()).not.toBeNull(), { timeout: 7000 });
    await pause(100);
    expect(document.activeElement).not.toBe(resultTitle());
  }, 15_000);

  it('not after the visitor left the Field view', async () => {
    await setup(300);
    await pressAssess();
    fireEvent.click(screen.getByRole('navigation', { name: 'Views' }).querySelectorAll('button')[1]); // Command
    await waitFor(() => expect(screen.getByRole('region', { name: 'Situation report' })).toBeTruthy());
    fireEvent.click(screen.getByRole('navigation', { name: 'Views' }).querySelectorAll('button')[0]); // back to Field
    await waitFor(() => expect(resultTitle()).not.toBeNull());
    await pause(100);
    expect(document.activeElement).not.toBe(resultTitle());
  });

  it('not when the visitor already moved focus elsewhere', async () => {
    await setup(300);
    await pressAssess();
    const note = screen.getByPlaceholderText(/Water about 2 ft/) as HTMLTextAreaElement;
    note.focus();
    await waitFor(() => expect(resultTitle()).not.toBeNull());
    await pause(100);
    expect(document.activeElement).toBe(note);
  });
});
