import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import type { ReportView } from '../../src/data/repoCore';
import { buildTeamRequest } from '../../src/data/teamAssess';
import { setUiLang } from '../../src/i18n';
import { ControllerContext } from '../../src/ui/context';
import { TeamAssessSheet, TeamRequestSheet } from '../../src/ui/TeamLaptop';

/**
 * A team-laptop file goes out through the share sheet where the browser has one, else to Downloads.
 * After a share sheet, sent or cancelled, the sheet offers the same file saved instead: Safari on a
 * Mac offers a share sheet with no Save in it, and the sheet's own steps promise a cable.
 */

const TRIAGE = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: [],
  needs: [],
  waterLineInches: 24,
  occupants: 1,
  summary: 'Water inside.',
  confidence: 'high',
  personalNames: [],
});

const engine: InferenceEngine = {
  async deviceAvailability() {
    return 'available';
  },
  async initializeDevice() {},
  async generate() {
    return { text: TRIAGE, source: 'on_device', cloudBytes: 0 };
  },
};

const incident = { id: 'incident01', name: 'Riverside Flood' };

async function controller() {
  const c = createController({ engine, repo: new MemoryRepo(), evidence: new MemoryEvidenceStore(), newId: () => 'id1abcdef', now: () => Date.UTC(2026, 10, 14, 15) });
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ ...incident, createdAt: 0, createdBy: 'user-1' });
  return c;
}

/** The browser's share sheet: 'shared', 'cancelled', or none at all. */
function shareSheet(kind: 'shared' | 'cancelled' | 'none') {
  const share = vi.fn(async () => {
    if (kind === 'cancelled') throw new DOMException('Share canceled', 'AbortError');
  });
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: kind === 'none' ? undefined : () => true });
  Object.defineProperty(navigator, 'share', { configurable: true, value: kind === 'none' ? undefined : share });
  return share;
}

/** Files saved to Downloads, by name. */
let saved: string[] = [];
/** What was brought into view (jsdom has no scrolling). */
let shown: Element[] = [];

beforeEach(() => {
  setUiLang('en');
  saved = [];
  shown = [];
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value(this: Element) {
      shown.push(this);
    },
  });
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:lantern' });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  shareSheet('none');
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

const saveLink = () => screen.queryByRole('button', { name: 'Save it as a file instead' });

describe("the laptop's Send the result back", () => {
  async function assessed() {
    const c = await controller();
    const request = buildTeamRequest({ id: 'incident02', name: 'Riverside Flood' }, { id: 'rep1abc', createdAt: 0 }, { note: 'Water about 2 ft inside.', area: '', photos: [] });
    render(
      <ControllerContext.Provider value={c}>
        <TeamAssessSheet request={request} onClose={() => {}} />
      </ControllerContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Assess on this device' }));
    await screen.findByRole('button', { name: 'Send the result back' });
  }

  it('after a cancelled share sheet, saves the same file on request', async () => {
    const share = shareSheet('cancelled');
    await assessed();
    fireEvent.click(screen.getByRole('button', { name: 'Send the result back' }));
    await waitFor(() => expect(saveLink()).not.toBeNull());
    expect(share).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([]);
    await waitFor(() => expect(shown.some((el) => el.contains(saveLink()))).toBe(true));
    fireEvent.click(saveLink()!);
    expect(saved).toEqual(['lantern-result-rep1abc.json']);
    expect(screen.getByRole('status').textContent).toBe("Saved as lantern-result-rep1abc.json. Send it to your teammate's phone.");
    expect(saveLink()).toBeNull();
  });

  it('after a share, still offers the file saved', async () => {
    shareSheet('shared');
    await assessed();
    fireEvent.click(screen.getByRole('button', { name: 'Send the result back' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Sent. Your teammate opens it in the same place on their phone.'));
    expect(saveLink()).not.toBeNull();
  });

  it('with no share sheet, saves at once and offers nothing more', async () => {
    shareSheet('none');
    await assessed();
    fireEvent.click(screen.getByRole('button', { name: 'Send the result back' }));
    await waitFor(() => expect(saved).toEqual(['lantern-result-rep1abc.json']));
    expect(saveLink()).toBeNull();
  });
});

describe("the phone's Make the file", () => {
  const report = { id: 'rep1abc', area: '', status: 'awaiting' } as unknown as ReportView;

  async function sheet(lang: 'en' | 'es' = 'en') {
    const c = await controller();
    c.actions.teamRequestFile = async () => ({ text: '{"format":"lantern-assess-request"}', name: 'lantern-assess-rep1abc.json' });
    setUiLang(lang);
    render(
      <ControllerContext.Provider value={c}>
        <TeamRequestSheet report={report} demo={false} onClose={() => {}} />
      </ControllerContext.Provider>,
    );
  }

  it('after a cancelled share sheet, saves the same file on request', async () => {
    shareSheet('cancelled');
    await sheet();
    fireEvent.click(screen.getByRole('button', { name: /Make the file/ }));
    await waitFor(() => expect(saveLink()).not.toBeNull());
    // Below the fold on a short phone, and nothing else changed when the share sheet closed: shown.
    await waitFor(() => expect(shown.some((el) => el.contains(saveLink()))).toBe(true));
    fireEvent.click(saveLink()!);
    expect(saved).toEqual(['lantern-assess-rep1abc.json']);
    expect(screen.getByRole('status').textContent).toBe('Saved as lantern-assess-rep1abc.json. Send it to the laptop; when the result comes back, open it here.');
  });

  it('in Spanish', async () => {
    shareSheet('shared');
    await sheet('es');
    fireEvent.click(screen.getByRole('button', { name: /Crear archivo/ }));
    const link = await screen.findByRole('button', { name: 'Guardarlo como archivo' });
    expect(link.closest('p')?.textContent).toBe('Guardarlo como archivo, para un cable o una memoria USB.');
    fireEvent.click(link);
    expect(screen.getByRole('status').textContent).toMatch(/^Guardado como lantern-assess-rep1abc\.json\./);
  });

  it('with no share sheet, saves at once and offers nothing more', async () => {
    shareSheet('none');
    await sheet();
    fireEvent.click(screen.getByRole('button', { name: /Make the file/ }));
    await waitFor(() => expect(saved).toEqual(['lantern-assess-rep1abc.json']));
    expect(saveLink()).toBeNull();
  });
});
