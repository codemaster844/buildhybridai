import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { EngineRequest, InferenceEngine } from '../../src/ai/engine';
import type { InferenceSource } from '../../src/ai/types';
import type { Report } from '../../src/data/model';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { setTourView } from '../../src/ui/tourState';

const NOTE = 'Spoke with Maria (78) at the door. On oxygen concentrator, power out since 6am.';
const TRIAGE = {
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: [],
  needs: ['trapped', 'medical', 'power_dependent_medical'],
  waterLineInches: 24,
  occupants: 1,
  summary: 'Flooded home; an older resident on oxygen with no power.',
  confidence: 'high',
  personalNames: ['Maria'],
  evidence: [
    { tag: 'trapped', quote: 'Spoke with Maria (78) at the door.' },
    { tag: 'power_dependent_medical', quote: 'On oxygen concentrator' },
  ],
};

/** Gemini Nano (or the cloud) says trapped; the check answers `check` each time it is asked. */
async function assess(check: boolean, source: InferenceSource = 'on_device') {
  const calls: EngineRequest[] = [];
  const engine: InferenceEngine = {
    async deviceAvailability() {
      return source === 'on_device' ? 'available' : 'unavailable';
    },
    async initializeDevice() {},
    async generate(req) {
      calls.push(req);
      if (req.task === 'extract') return { text: JSON.stringify({ occupants: 1, needs: [], hazards: [], personalNames: ['Maria'] }), source: 'on_device', cloudBytes: 0 };
      if (req.variant === 'trapped-check') return { text: JSON.stringify({ trapped: check, quote: '' }), source: 'on_device', cloudBytes: 0 };
      return { text: JSON.stringify(TRIAGE), source, cloudBytes: source === 'in_cloud' ? 900 : 0 };
    },
  };
  const repo = new MemoryRepo();
  let reports: Report[] = [];
  let n = 0;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `id${++n}abcdef` });
  c.actions.setOnline(true);
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'user-1' });
  repo.watchReports('incident01', (r) => {
    reports = r;
    c.actions.setReports(r);
  });
  setTourView('hidden');
  render(
    <ControllerContext.Provider value={c}>
      <App appCheck="Debug token (local)" projectId="demo-lantern" shareUrl="http://x/?incident=incident01" onNewIncident={() => {}} onJoinIncident={() => {}} />
    </ControllerContext.Provider>,
  );
  fireEvent.input(screen.getByPlaceholderText(/Water about 2 ft/), { target: { value: NOTE } });
  fireEvent.click(screen.getByRole('button', { name: /Assess damage/ }));
  await waitFor(() => expect(reports[0]?.ai.status).toBe('done'), { timeout: 5000 });
  return { report: reports[0], calls, c };
}

afterEach(cleanup);

describe('An on-device "Person trapped" is asked again before it ranks a report Critical', () => {
  it('both answers say nobody is trapped: the tag and its quote go, and the route receipt says why', async () => {
    const { report, calls, c } = await assess(false);
    expect(calls.filter((r) => r.variant === 'trapped-check')).toHaveLength(2);
    expect(report.triage!.needs).toEqual(['medical', 'power_dependent_medical']);
    expect(report.triage!.evidence?.map((e) => e.tag)).toEqual(['power_dependent_medical']);
    const receipt = c.state.receipts.value.find((r) => r.task === 'triage')!;
    expect(receipt.trappedCheck).toMatchObject({ kept: false, asks: 2 });
    expect(screen.queryByText(/Person trapped/, { selector: '.chip, .tag, li' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: /Route receipt/ })[0]);
    await screen.findByText(/asked about again on this device, twice: neither answer found anyone trapped/);
  });

  it('the device says yes: the tag stays', async () => {
    const { report, calls } = await assess(true);
    expect(calls.filter((r) => r.variant === 'trapped-check')).toHaveLength(1);
    expect(report.triage!.needs).toContain('trapped');
  });

  it('an assessment from the cloud is not asked again', async () => {
    const { calls } = await assess(false, 'in_cloud');
    expect(calls.filter((r) => r.variant === 'trapped-check')).toHaveLength(0);
  });
});
