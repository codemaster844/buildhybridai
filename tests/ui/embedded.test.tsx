import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import type { Report } from '../../src/data/model';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { setHash, tabFromHash } from '../../src/ui/frame';
import { loadUiSdk } from '../../src/ui/sdk/load';

/**
 * The demo is also served as an embedded preview page: a sandboxed frame at an unknown path,
 * where printing and downloads are usually blocked. These tests pin the behaviour that matters
 * there: plain `#view` hashes, and on-screen fallbacks for Print / PDF and Export CSV.
 */

const embedded = vi.hoisted(() => ({ value: false }));
vi.mock('../../src/ui/frame', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/ui/frame')>();
  return { ...real, isEmbedded: () => embedded.value };
});

const TRIAGE = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['gas_leak'],
  needs: ['trapped'],
  waterLineInches: 24,
  occupants: 2,
  summary: 'About two feet of water; one person reported trapped upstairs.',
  confidence: 'high',
  personalNames: ['Maria'],
});

const engine: InferenceEngine = {
  async deviceAvailability() {
    return 'available';
  },
  async initializeDevice() {},
  async generate(req) {
    const text = req.task === 'sitrep' ? '## Situation\nOne structure assessed; R01 is critical.\n## Priority actions (next 12 hours)\n1. Reach R01.' : TRIAGE;
    req.onText?.(text);
    return { text, source: req.task === 'sitrep' ? 'in_cloud' : 'on_device', cloudBytes: 0 };
  },
};

async function setup() {
  await loadUiSdk(); // the app loads it after first paint; here it is in place before the first click
  const repo = new MemoryRepo();
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), now: () => Date.UTC(2026, 10, 14, 15) });
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'user-1' });
  repo.watchReports('incident01', (r) => c.actions.setReports(r));
  repo.watchSitreps('incident01', (s) => c.actions.setSitreps(s));
  const report: Report = {
    id: 'a1',
    incidentId: 'incident01',
    authorUid: 'user-1',
    createdAt: 1,
    updatedAt: 1,
    area: 'Elm Street',
    noteRedacted: '[person] trapped upstairs',
    photoCount: 1,
    ai: { status: 'done', source: 'on_device', ms: 900, reason: '' },
    triage: JSON.parse(TRIAGE),
  };
  await repo.saveReport(report);
  render(
    <ControllerContext.Provider value={c}>
      <App appCheck="Simulated" projectId="none" shareUrl="" onNewIncident={() => {}} onJoinIncident={() => {}} />
    </ControllerContext.Provider>,
  );
  return { c, repo };
}

beforeEach(() => {
  embedded.value = false;
  history.replaceState(null, '', '/');
});
afterEach(() => vi.restoreAllMocks());

describe('hash routing: plain #view names only', () => {
  it('reads only known view names', () => {
    expect(tabFromHash('#command')).toBe('command');
    expect(tabFromHash('hybrid')).toBe('hybrid');
    expect(tabFromHash('#main')).toBeNull();
    expect(tabFromHash('#/command')).toBeNull();
    expect(tabFromHash('')).toBeNull();
  });

  it('writes a relative #name, keeping the path (any sub-path works)', () => {
    history.replaceState(null, '', '/some/unknown/sub/path/index.html');
    setHash('command');
    expect(location.pathname).toBe('/some/unknown/sub/path/index.html');
    expect(location.hash).toBe('#command');
    expect(location.search).toBe('');
  });

  it('tabs set #view; the skip link and unknown hashes leave the view alone', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: /Command/ }));
    expect(location.hash).toBe('#command');
    expect(await screen.findByText('Structures assessed')).toBeTruthy();
    fireEvent.click(screen.getByText('Skip to content'));
    expect(location.hash).toBe('#command');
    expect(document.activeElement?.id).toBe('main');
    location.hash = '#nothing-here';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(screen.getByText('Structures assessed')).toBeTruthy());
    location.hash = '#hybrid';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(await screen.findByText('Routing right now')).toBeTruthy();
  });

  it('the demo (no share URL) explains sharing instead of offering a link to copy', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: /Riverside Flood/ }));
    const menu = await screen.findByRole('dialog', { name: 'Incident' });
    expect(within(menu).queryByRole('textbox', { name: 'Share link' })).toBeNull();
    expect(within(menu).getByText(/each incident has a share link/)).toBeTruthy();
  });

  it('the incident menu closes with Escape or its close button, and focus goes back to the incident name', async () => {
    await setup();
    const trigger = screen.getByRole('button', { name: /Riverside Flood/ });
    for (const close of [() => fireEvent.keyDown(document.activeElement!, { key: 'Escape', bubbles: true }), () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))]) {
      trigger.focus();
      fireEvent.click(trigger);
      await screen.findByRole('dialog', { name: 'Incident' });
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      close();
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Incident' })).toBeNull());
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      await waitFor(() => expect(document.activeElement).toBe(trigger));
    }
  });
});

describe('embedded in a sandboxed frame (printing and downloads blocked)', () => {
  async function generated() {
    const ctx = await setup();
    fireEvent.click(screen.getByRole('button', { name: /Command/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Generate/ }));
    await waitFor(() => expect(ctx.repo.sitreps).toHaveLength(1));
    return ctx;
  }

  it('Print / PDF shows the one-page briefing on screen instead of calling print()', async () => {
    embedded.value = true;
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    await generated();
    fireEvent.click(screen.getByRole('button', { name: /Print \/ PDF/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Briefing to print' });
    expect(print).not.toHaveBeenCalled();
    const brief = within(sheet).getByRole('region', { name: 'Briefing preview' });
    expect(within(brief).getByRole('heading', { name: 'Riverside Flood' })).toBeTruthy();
    expect(brief.textContent).toContain('R01 is critical');
    expect(within(brief).getByRole('cell', { name: 'Elm Street' })).toBeTruthy();
    expect(brief.textContent).not.toContain('Maria');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Briefing to print' })).toBeNull());
  });

  it('not embedded: Print / PDF prints straight away', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    await generated();
    fireEvent.click(screen.getByRole('button', { name: /Print \/ PDF/ }));
    expect(print).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Briefing to print' })).toBeNull();
    window.dispatchEvent(new Event('afterprint'));
    expect(document.documentElement.classList.contains('printing-brief')).toBe(false);
  });

  it('Export CSV shows the redacted file to copy instead of downloading', async () => {
    embedded.value = true;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await setup();
    fireEvent.click(screen.getByRole('button', { name: /Command/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Export CSV/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Export CSV' });
    expect(click).not.toHaveBeenCalled();
    const csv = (within(sheet).getByRole('textbox', { name: 'CSV export' }) as HTMLTextAreaElement).value;
    expect(csv.split('\r\n')[0]).toMatch(/^report_id,created_utc,urgency,/); // no BOM in the text to copy
    expect(csv).toContain('Elm Street');
    expect(csv).not.toContain('Maria');
    expect(within(sheet).getByText(/lantern-riverside-flood-\d{4}-\d{2}-\d{2}\.csv/)).toBeTruthy();
    // Where downloads are allowed after all, the user can still try.
    fireEvent.click(within(sheet).getByRole('button', { name: /Try download/ }));
    expect(click).toHaveBeenCalledTimes(1);
  });
});
