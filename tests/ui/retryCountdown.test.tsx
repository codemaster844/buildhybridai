import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { setUiLang } from '../../src/i18n';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { setTourView } from '../../src/ui/tourState';

/**
 * The countdown to Lantern's next automatic try. It changes every second, so it is not a live region
 * (a screen reader would say each second). And the retry loop is shared: a card whose next try would
 * need a yes (after a one-time yes) shows no countdown, even while another report's try is due.
 */

const PHOTO = { blob: new Blob(['x'], { type: 'image/jpeg' }), mimeType: 'image/jpeg' as const, base64: 'AAAA', width: 10, height: 10 };

function rateLimited() {
  const e = new Error('AI: Error fetching from https://firebasevertexai.googleapis.com/v1beta/x: [429 Too Many Requests] Resource has been exhausted (AI/fetch-error)') as Error & {
    code: string;
    customErrorData: unknown;
  };
  e.code = 'fetch-error';
  e.customErrorData = { status: 429, errorDetails: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '20s' }] };
  return e;
}

async function setup() {
  const calls: EngineRequest[] = [];
  const engine: InferenceEngine = {
    async deviceAvailability() {
      return 'unsupported';
    },
    async initializeDevice() {},
    async generate(req): Promise<EngineResult> {
      calls.push(req);
      throw rateLimited();
    },
  };
  const repo = new MemoryRepo();
  let n = 0;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `id${++n}abcdef` });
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

afterEach(() => {
  vi.useRealTimers();
  setUiLang('en');
});

describe('the countdown to the next automatic try', () => {
  it('shows on a busy-cloud card, outside any live region', async () => {
    const { c } = await setup();
    await c.actions.assess({ photos: [], note: 'Shingles gone on the north side.', area: 'Oak Ave' });
    const line = await screen.findByText(/Next automatic try in \d+\s+s\./);
    expect(line.closest('[role="status"], [role="alert"], [role="log"], [aria-live]:not([aria-live="off"])')).toBeNull();
    expect(screen.getByText('The cloud AI is busy (too many requests right now). Saved; Lantern retries by itself.')).toBeTruthy();
  });

  it("is not shown on a card whose next try needs a yes, while another report's try is due", async () => {
    const { c } = await setup();
    // A note-only report: its retry is due.
    await c.actions.assess({ photos: [], note: 'Shingles gone on the north side.', area: 'Oak Ave' });
    expect(c.state.nextRetryAt.value).not.toBeNull();
    await screen.findByText(/Next automatic try in/);
    // Then a photo sent once, and the cloud is still busy: that card says to press Try now, with no countdown.
    const pending = c.actions.assess({ photos: [PHOTO], note: 'Water in the basement.', area: 'Elm St' });
    await waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    c.state.consentRequest.value!.resolve('once');
    await pending;
    await screen.findByText('The cloud AI is busy (too many requests right now). Saved on this device. Sending the photo to the cloud needs your yes: press Try now.');
    expect(c.state.nextRetryAt.value).not.toBeNull();
    expect(screen.queryByText(/Next automatic try/)).toBeNull();
  });
});
