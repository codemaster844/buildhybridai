import { describe, expect, it } from 'vitest';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import type { Report } from '../../src/data/model';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repoCore';

/**
 * A volunteer who opens Lantern for the first time with no signal can't finish anonymous sign-in,
 * so reports go to the on-device outbox. They must still show up (result card, My reports, sync
 * count), accept verification, and move to the repo once sign-in completes.
 */

const TRIAGE = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['downed_power_lines'],
  needs: ['mobility_assistance'],
  waterLineInches: null,
  occupants: 3,
  summary: 'Tree on the roof; kitchen wall cracked.',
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

function memoryOutbox(initial: Report[] = []) {
  const items = new Map(initial.map((r) => [r.id, r]));
  return {
    items,
    async put(r: Report) {
      items.set(r.id, structuredClone(r));
    },
    async all() {
      return [...items.values()];
    },
    async remove(id: string) {
      items.delete(id);
    },
  };
}

async function setup(outbox = memoryOutbox()) {
  const repo = new MemoryRepo();
  let n = 0;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), outbox, newId: () => `rep${++n}abcdef`, now: () => Date.UTC(2026, 10, 14, 15) });
  await c.actions.refreshDevice();
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'pending' });
  return { c, repo, outbox };
}

const draft = { photos: [], note: 'Large oak fell on the roof. 3 people inside, one uses a wheelchair.', area: 'Maple Court' };

describe('outbox (report saved before sign-in)', () => {
  it('shows the report as mine and waiting to sync, and lets the volunteer verify it', async () => {
    const { c, repo, outbox } = await setup();
    const id = await c.actions.assess(draft);
    expect(id).toBeTruthy();
    expect(repo.reports.size).toBe(0);
    expect(outbox.items.size).toBe(1);

    const shown = c.state.reports.value.find((r) => r.id === id);
    expect(shown?.sync).toBe('local');
    expect(shown?.triage?.damageLevel).toBe('major');
    expect(c.derived.myReports.value.map((r) => r.id)).toEqual([id]);
    expect(c.derived.pendingSync.value).toBe(1);

    await c.actions.verify(id!, 'destroyed');
    expect(c.state.reports.value[0].triage?.damageLevel).toBe('destroyed');
    expect(outbox.items.get(id!)?.verified?.aiLevel).toBe('major');
    expect(repo.reports.size).toBe(0);
  });

  it('moves to the repo after sign-in without disappearing in between', async () => {
    const { c, repo, outbox } = await setup();
    const id = (await c.actions.assess(draft))!;
    c.actions.setUser('user-1');
    await c.actions.flushOutbox();
    expect(outbox.items.size).toBe(0);
    expect(repo.reports.get(id)?.authorUid).toBe('user-1');
    // Still visible before the repo listener has delivered it.
    expect(c.state.reports.value.map((r) => r.id)).toEqual([id]);
    expect(c.state.reports.value[0].sync).toBe('pending');

    repo.watchReports('incident01', (r) => c.actions.setReports(r));
    expect(c.state.reports.value).toHaveLength(1);
    expect(c.state.reports.value[0].sync).toBe('synced');
    expect(c.derived.pendingSync.value).toBe(0);
    expect(c.derived.myReports.value).toHaveLength(1);
  });

  it('restores outbox reports for the current incident after a reload', async () => {
    const saved: Report = { id: 'old1abcdef', incidentId: 'incident01', authorUid: 'pending', createdAt: 1, updatedAt: 1, area: 'Birch Lane', noteRedacted: '', photoCount: 0, ai: { status: 'awaiting', reason: 'Offline' } };
    const other: Report = { ...saved, id: 'old2abcdef', incidentId: 'elsewhere' };
    const { c } = await setup(memoryOutbox([saved, other]));
    await c.actions.restoreOutbox();
    expect(c.state.reports.value.map((r) => r.id)).toEqual(['old1abcdef']);
    expect(c.derived.awaitingAi.value).toBe(1);
  });
});
