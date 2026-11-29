import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import type { Report } from '../../src/data/model';
import { MemoryEvidenceStore, type StoredPhoto } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { loadUiSdk } from '../../src/ui/sdk/load';
import { setTourView } from '../../src/ui/tourState';

const engine: InferenceEngine = {
  async deviceAvailability() {
    return 'available';
  },
  async initializeDevice() {},
  async generate() {
    throw new Error('no model calls in these tests');
  },
};

const photo = (w: number, h: number): StoredPhoto => ({ blob: new Blob(['x'], { type: 'image/jpeg' }), base64: 'AAAA', mimeType: 'image/jpeg', width: w, height: h });

const TYPED = "Spoke with Walter (81) at the door. He's on home oxygen. Son's cell 201-555-0143.";

function report(over: Partial<Report>): Report {
  return {
    id: 'r1',
    incidentId: 'incident01',
    authorUid: 'user-1',
    createdAt: Date.UTC(2026, 10, 29, 14, 5),
    updatedAt: Date.UTC(2026, 10, 29, 14, 5),
    area: 'River Court, blue house with the mailbox',
    location: { lat: 40.72811, lng: -74.07612, accuracyM: 8 },
    noteRedacted: "Spoke with [person] (81) at the door. He's on home oxygen. Son's cell [phone].",
    photoCount: 2,
    ai: { status: 'done', source: 'on_device', ms: 4100, reason: '' },
    triage: {
      damageLevel: 'major',
      structureType: 'single_family',
      hazards: ['gas_leak'],
      needs: ['power_dependent_medical'],
      waterLineInches: 36,
      occupants: 1,
      summary: 'Three feet of water; the resident relies on oxygen and the power is out.',
      confidence: 'high',
      personalNames: ['Walter'],
    },
    ...over,
  };
}

async function setup() {
  const repo = new MemoryRepo();
  const evidence = new MemoryEvidenceStore();
  const c = createController({ engine, repo, evidence, newId: () => 'idxabcdef' });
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
  return { c, repo, evidence };
}

beforeAll(async () => {
  expect(await loadUiSdk()).toBe(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  location.hash = '';
});

describe('a report opens in a sheet: its photos, the note as typed, and the rest', () => {
  it('from My reports: both photos, the note as typed, the assessment and where; Done closes it', async () => {
    const urls: string[] = [];
    const revoked: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      urls.push(`blob:photo-${urls.length + 1}`);
      return urls.at(-1)!;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => void revoked.push(u));
    const { repo, evidence } = await setup();
    await evidence.save('r1', { photos: [photo(1024, 768), photo(768, 1024)], note: TYPED, area: 'River Court' });
    await repo.saveReport(report({}));

    const mine = (await screen.findByRole('heading', { name: /My reports/ })).closest('section')!;
    const row = await within(mine).findByRole('button', { name: /River Court, blue house with the mailbox/ });
    row.focus(); // Chrome focuses a button it clicks; jsdom doesn't
    fireEvent.click(row);

    const sheet = await screen.findByRole('dialog', { name: 'River Court, blue house with the mailbox' });
    const photos = await within(sheet).findAllByRole('img', { name: /^Photo \d of 2$/ });
    expect(photos.map((p) => p.getAttribute('width'))).toEqual(['1024', '768']);
    expect(within(sheet).getByText(TYPED)).toBeTruthy();
    expect(within(sheet).getByText('As typed, on this device only')).toBeTruthy();
    // The owner reads their own note; the redacted copy the team gets isn't repeated under it.
    expect(within(sheet).queryByText(/\[person\]/)).toBeNull();
    expect(within(sheet).getByText(/the resident relies on oxygen/)).toBeTruthy();
    expect(within(sheet).getByText('~36 in')).toBeTruthy();
    expect(within(sheet).getByText(/40\.72811, -74\.07612 · ±8 m/)).toBeTruthy();
    // The note as typed holds names: an AI agent driving the page may not read it back.
    expect(within(sheet).getByText(TYPED).hasAttribute('data-agent-secret')).toBe(true);

    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /River Court/ })).toBeNull());
    expect(revoked.sort()).toEqual(urls.slice(-2).sort());
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it("from Command's queue: another volunteer's report says its photos stay on their device, and shows the note the team gets", async () => {
    const { repo } = await setup();
    await repo.saveReport(report({ id: 'r2', authorUid: 'user-2', area: 'Mill Road by the creek' }));

    fireEvent.click(screen.getByRole('button', { name: /Command/ }));
    await screen.findByText('Structures assessed');
    const open = await screen.findByRole('button', { name: 'Open report: Mill Road by the creek' });
    fireEvent.click(open);

    const sheet = await screen.findByRole('dialog', { name: 'Mill Road by the creek' });
    expect(await within(sheet).findByText(/2 photos, kept on the device that took them: photos never sync to the team\./)).toBeTruthy();
    expect(within(sheet).queryByRole('img')).toBeNull();
    expect(within(sheet).getByText(/Spoke with \[person\] \(81\)/)).toBeTruthy();
    expect(within(sheet).getByText(/The note as typed stays on the volunteer’s device/)).toBeTruthy();
    expect(within(sheet).queryByText(/Walter/)).toBeNull();

    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Mill Road by the creek' })).toBeNull());
  });

  it('a report still waiting for AI: no assessment section, the volunteer’s own call instead', async () => {
    const { repo, evidence } = await setup();
    await evidence.save('r3', { photos: [photo(800, 600)], note: 'Roof half gone, nobody home.', area: 'Ridge Avenue' });
    await repo.saveReport(
      report({
        id: 'r3',
        area: 'Ridge Avenue, corner lot',
        triage: undefined,
        noteRedacted: '',
        photoCount: 1,
        ai: { status: 'awaiting', reason: 'No signal and no built-in model' },
        call: { level: 'destroyed', needs: ['shelter'], by: 'user-1', at: 1 },
      }),
    );
    const mine = (await screen.findByRole('heading', { name: /My reports/ })).closest('section')!;
    fireEvent.click(await within(mine).findByRole('button', { name: /Ridge Avenue, corner lot/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Ridge Avenue, corner lot' });
    expect(await within(sheet).findByText('Roof half gone, nobody home.')).toBeTruthy();
    expect(within(sheet).getByRole('heading', { name: 'Your call at the door' })).toBeTruthy();
    expect(within(sheet).queryByRole('heading', { name: 'Assessment' })).toBeNull();
  });
});
