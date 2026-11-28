import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import type { DeviceAvailability } from '../../src/ai/types';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { setUiLang } from '../../src/i18n';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { OFFER_STOP_S, SLOW_HINT_S } from '../../src/ui/FieldView';
import { setTourView } from '../../src/ui/tourState';

/**
 * On real hardware the first Gemini Nano request after Chrome starts can take a while (the model
 * loads into GPU memory). The Field view must say where the work is happening, for how long, and
 * offer a way out, instead of a bare spinner.
 */

function hangingEngine(device: DeviceAvailability) {
  let release: (r: EngineResult) => void = () => {};
  const calls: EngineRequest[] = [];
  const engine: InferenceEngine = {
    async deviceAvailability() {
      return device;
    },
    async initializeDevice() {},
    generate(req) {
      calls.push(req);
      if (req.task === 'extract') return Promise.resolve({ text: JSON.stringify({ occupants: 0, needs: [], hazards: [], personalNames: [] }), source: 'on_device', cloudBytes: 0 });
      return new Promise<EngineResult>((resolve) => (release = resolve));
    },
  };
  return { engine, calls, release: (r: EngineResult) => release(r) };
}

async function setup(device: DeviceAvailability) {
  const h = hangingEngine(device);
  const repo = new MemoryRepo();
  let n = 0;
  const c = createController({ engine: h.engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `id${++n}abcdef` });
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
  return { c, ...h };
}

afterEach(() => {
  vi.useRealTimers();
  setUiLang('en');
});

describe('Run status while an assessment runs', () => {
  it('names the place and the time, explains a slow first run, then offers "Save for later"', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const { c, calls } = await setup('available');
    fireEvent.input(screen.getByPlaceholderText(/Water about 2 ft/), { target: { value: 'Shingles gone on the north side, attic wet.' } });
    fireEvent.click(screen.getByRole('button', { name: /Assess damage/ }));

    await screen.findByText('Gemini Nano is reading the note on this device.', { selector: '.run-status__line span' });
    // Run 81: the form's own status, there before the run, says it to a screen reader.
    expect(document.querySelector('.assess__submit p[role=status].sr-only')?.textContent).toBe('Gemini Nano is reading the note on this device.');
    expect(screen.queryByText(/loads the model into memory/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Save for later/ })).toBeNull();

    vi.advanceTimersByTime(SLOW_HINT_S * 1000);
    await screen.findByText(/The first request after Chrome starts loads the model into memory/);
    expect(screen.getByText(new RegExp(`^${SLOW_HINT_S}\\s+s$`))).toBeTruthy();

    vi.advanceTimersByTime((OFFER_STOP_S - SLOW_HINT_S) * 1000);
    fireEvent.click(await screen.findByRole('button', { name: /Save for later/ }));

    await waitFor(() => expect(c.state.reports.value[0]?.ai.status).toBe('awaiting'));
    expect(await screen.findByText(/Stopped by you\. Saved on this device/)).toBeTruthy();
    // Nothing went to the cloud.
    expect(calls.filter((r) => r.task === 'triage').map((r) => r.mode)).toEqual(['prefer_on_device']);
  });

  it('says so when the work is in the cloud, in Spanish too', async () => {
    setUiLang('es');
    const { release } = await setup('unsupported');
    fireEvent.input(document.getElementById('field-note')!, { target: { value: 'Faltan tejas en el lado norte.' } });
    fireEvent.click(screen.getByRole('button', { name: /Evaluar daños/ }));
    await screen.findByText('Gemini en la nube está leyendo la nota.', { selector: '.run-status__line span' });
    expect(document.querySelector('.assess__submit p[role=status].sr-only')?.textContent).toBe('Gemini en la nube está leyendo la nota.');
    release({ text: '{}', source: 'in_cloud', cloudBytes: 10 });
  });
});
