import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { setUiLang } from '../../src/i18n';
import { CommandView } from '../../src/ui/CommandView';
import { ControllerContext } from '../../src/ui/context';
import { FieldView } from '../../src/ui/FieldView';

/**
 * Run 39. With no built-in model and no signal, the result card offers one button; the volunteer sets the
 * level and needs they saw, and Command ranks that call (here, on the same device, at once; elsewhere once it
 * syncs): critical for someone trapped, marked as the volunteer's call, not the AI's.
 */

const engine: InferenceEngine = {
  async deviceAvailability() {
    return 'unsupported';
  },
  async initializeDevice() {},
  async generate() {
    throw new Error('not reached: offline, no built-in model');
  },
};
const PHOTO = { blob: new Blob(['x'], { type: 'image/jpeg' }), mimeType: 'image/jpeg' as const, base64: 'AAAA', width: 10, height: 10 };

/** When it's back online, the cloud's answer for the photo: Major. */
const cloud: InferenceEngine = {
  ...engine,
  async generate() {
    const ai = { damageLevel: 'major', structureType: 'single_family', hazards: [], needs: ['shelter'], waterLineInches: 0, occupants: 1, summary: 'Oak through the roof.', confidence: 'high', personalNames: [] };
    return { text: JSON.stringify(ai), source: 'in_cloud', cloudBytes: 0 };
  },
};

async function setup(withEngine: InferenceEngine = engine) {
  const repo = new MemoryRepo();
  const c = createController({ engine: withEngine, repo, evidence: new MemoryEvidenceStore(), newId: () => 'id1abcdef' });
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'user-1' });
  repo.watchReports('incident01', (r) => c.actions.setReports(r));
  c.actions.setOnline(false);
  await c.actions.assess({ photos: [PHOTO], note: 'Oak on the roof. Someone is trapped upstairs.', area: 'Hawthorn Drive' });
  return { c, repo };
}

afterEach(() => {
  cleanup();
  setUiLang('en');
});

describe("the volunteer's call box (run 39)", () => {
  it('opens from one button, needs a level to save, keeps focus in place, and Command ranks the call critical', async () => {
    const { c, repo } = await setup();
    render(
      <ControllerContext.Provider value={c}>
        <FieldView />
        <CommandView />
      </ControllerContext.Provider>,
    );
    expect(screen.getByText(/the team sees only the place and its status/)).toBeTruthy();
    const opener = screen.getByRole('button', { name: 'Set the level yourself' });
    fireEvent.click(opener);

    const box = await screen.findByRole('group', { name: 'Your call at the door' });
    await waitFor(() => expect(document.activeElement).toBe(within(box).getByRole('button', { name: 'Destroyed' })));
    const save = within(box).getByRole('button', { name: 'Save my call' });
    expect(save.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(save);
    expect(repo.reports.get('id1abcdef')?.call).toBeUndefined();

    fireEvent.click(within(box).getByRole('button', { name: 'Major' }));
    fireEvent.click(within(box).getByRole('button', { name: 'Person trapped' }));
    expect(within(box).getByRole('button', { name: 'Person trapped' }).getAttribute('aria-pressed')).toBe('true');
    expect(save.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(save);

    await waitFor(() => expect(repo.reports.get('id1abcdef')?.call).toMatchObject({ level: 'major', needs: ['trapped'] }));
    expect(screen.queryByRole('group', { name: 'Your call at the door' })).toBeNull();
    const change = await screen.findByRole('button', { name: 'Change' });
    await waitFor(() => expect(document.activeElement).toBe(change));
    expect(screen.getByText(/the team sees the place, its status and your call: the level and needs, nothing else/)).toBeTruthy();

    // Command: in the queue, critical, marked as the volunteer's call; counted, but not as assessed by AI.
    const queue = document.querySelector('.prio')!;
    expect(queue.textContent).toContain('Hawthorn Drive');
    expect(queue.querySelector('.prio--critical')).toBeTruthy();
    expect(queue.textContent).toContain("The volunteer's call at the door · awaiting AI");
    expect(screen.getByText('1 awaiting AI (1 called on site)')).toBeTruthy();
  });

  it('Cancel closes it with nothing saved; in Spanish too', async () => {
    setUiLang('es');
    const { c, repo } = await setup();
    render(
      <ControllerContext.Provider value={c}>
        <FieldView />
      </ControllerContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Indique usted el nivel' }));
    const box = await screen.findByRole('group', { name: 'Su evaluación en la puerta' });
    fireEvent.click(within(box).getByRole('button', { name: 'Daño mayor' }));
    fireEvent.click(within(box).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('group', { name: 'Su evaluación en la puerta' })).toBeNull();
    expect(repo.reports.get('id1abcdef')?.call).toBeUndefined();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Indique usted el nivel' })));
  });

  it("when the AI's assessment lands, the card says the volunteer's call stands and what the AI said", async () => {
    const { c, repo } = await setup(cloud);
    c.actions.setSessionConsent('granted');
    render(
      <ControllerContext.Provider value={c}>
        <FieldView />
      </ControllerContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Set the level yourself' }));
    const box = await screen.findByRole('group', { name: 'Your call at the door' });
    fireEvent.click(within(box).getByRole('button', { name: 'Destroyed' }));
    fireEvent.click(within(box).getByRole('button', { name: 'Save my call' }));
    await waitFor(() => expect(repo.reports.get('id1abcdef')?.call?.level).toBe('destroyed'));
    c.actions.setOnline(true);
    expect(await screen.findByText('Your call at the door stands (AI said Major)')).toBeTruthy();
    expect(repo.reports.get('id1abcdef')?.triage?.damageLevel).toBe('destroyed');
    expect(screen.queryByRole('button', { name: 'Set the level yourself' })).toBeNull();
  });
});
