import { describe, expect, it } from 'vitest';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repoCore';
import { reportsToCsv } from '../../src/data/export';
import { PRACTICE_COUNT, practiceReports, seedReports } from '../../src/data/sampleTeam';

/**
 * Practice reports: on a new incident only one person uses (a judge on the hosted app, a trainee),
 * Command offers the sample teams' reports so the coordinator's view and a situation report can be
 * tried. They must stay in this browser: never written to the repo (Firestore), never patched, and
 * a situation report written with them is shown but not saved.
 */

const TRIAGE = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['gas_leak'],
  needs: ['power_dependent_medical'],
  waterLineInches: 24,
  occupants: 1,
  summary: 'About 24 in of water; resident on oxygen.',
  confidence: 'high',
  personalNames: [],
});
const SITREP_MD = '## Situation\n10 structures assessed.\n## Priority actions (next 12 hours)\n1. R01.';

const engine: InferenceEngine = {
  async deviceAvailability() {
    return 'available';
  },
  async initializeDevice() {},
  async generate(req) {
    return req.task === 'sitrep' ? { text: SITREP_MD, source: 'in_cloud', cloudBytes: 900 } : { text: TRIAGE, source: 'on_device', cloudBytes: 0 };
  },
};

class SpyRepo extends MemoryRepo {
  saved: string[] = [];
  updated: string[] = [];
  sitrepsSaved = 0;
  override async saveReport(r: Parameters<MemoryRepo['saveReport']>[0]) {
    this.saved.push(r.id);
    return super.saveReport(r);
  }
  override async updateReport(incidentId: string, id: string, patch: Parameters<MemoryRepo['updateReport']>[2]) {
    this.updated.push(id);
    return super.updateReport(incidentId, id, patch);
  }
  override async saveSitrep(s: Parameters<MemoryRepo['saveSitrep']>[0]) {
    this.sitrepsSaved++;
    return super.saveSitrep(s);
  }
}

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

const NOW = Date.UTC(2026, 10, 14, 15);
const INCIDENT = { id: 'incident01', name: 'Incident Nov 14', createdAt: 0, createdBy: 'user-1' };

async function setup(storage = memoryStorage()) {
  const repo = new SpyRepo();
  let n = 0;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), storage, newId: () => `rep${++n}abcdef`, now: () => NOW });
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident(INCIDENT);
  repo.watchReports(INCIDENT.id, (r) => c.actions.setReports(r));
  return { c, repo, storage };
}

describe('practice reports', () => {
  it('are the sample teams’ reports, marked, with their own ids and authors (never the demo seed’s)', () => {
    const practice = practiceReports('incident01', NOW);
    expect(practice).toHaveLength(PRACTICE_COUNT);
    expect(PRACTICE_COUNT).toBe(9);
    expect(practice.every((r) => r.sample && r.id.startsWith('sample-') && r.authorUid.startsWith('sample-team-'))).toBe(true);
    // The demo's seed stays unmarked: in the demo those are the other teams.
    expect(seedReports('x', NOW).some((r) => r.sample)).toBe(false);
    // De-identified like stored reports: no house numbers, no names in the notes.
    for (const r of practice) expect(r.noteRedacted).not.toMatch(/\b\d{2,5}\s+[A-Z][a-z]+\s+(Street|Avenue|Road|Lane)\b/);
  });

  it('sit around the volunteer’s own GPS fix, so the relative map keeps its scale', () => {
    const center = { lat: 37.77, lng: -122.42 };
    const near = practiceReports('incident01', NOW, center);
    for (const r of near) {
      expect(Math.abs(r.location!.lat - center.lat)).toBeLessThan(0.01);
      expect(Math.abs(r.location!.lng - center.lng)).toBeLessThan(0.01);
    }
  });

  it('join the views, but never the repo; the offer is gone once added; remove takes them out', async () => {
    const { c, repo } = await setup();
    expect(c.derived.teamReports.value).toBe(0);
    await c.actions.assess({ note: 'Water about 2 ft in the living room. Smell of gas.', area: 'Elm Street', photos: [] });
    expect(c.state.reports.value).toHaveLength(1);

    c.actions.addPracticeReports();
    expect(c.state.practiceCount.value).toBe(9);
    expect(c.state.reports.value).toHaveLength(10);
    expect(c.derived.teamReports.value).toBe(0); // practice is not a team
    expect(c.derived.myReports.value).toHaveLength(1); // and not "mine"
    expect(repo.saved.filter((id) => id.startsWith('sample-'))).toEqual([]);

    // Read-only: a verify on a practice report changes nothing anywhere.
    const sample = c.state.reports.value.find((r) => r.sample)!;
    await c.actions.verify(sample.id, 'minor');
    expect(repo.updated).not.toContain(sample.id);

    // CSV rows say what they are.
    const csv = reportsToCsv(c.state.reports.value);
    expect(csv.match(/\r\nsample-/g)).toHaveLength(9);

    c.actions.removePracticeReports();
    expect(c.state.practiceCount.value).toBe(0);
    expect(c.state.reports.value).toHaveLength(1);
  });

  it('a situation report written with them is shown, marked practice, and not saved', async () => {
    const { c, repo } = await setup();
    c.actions.addPracticeReports();
    await c.actions.generateSitrep();
    expect(c.state.sitrep.value?.text).toBe(SITREP_MD);
    expect(c.state.sitrep.value?.practice).toBe(true);
    expect(c.state.sitrep.value?.payload?.total).toBe(9);
    expect(repo.sitrepsSaved).toBe(0);

    // Without them, situation reports are saved as before.
    c.actions.removePracticeReports();
    await c.actions.assess({ note: 'Water about 2 ft in the living room.', area: 'Elm Street', photos: [] });
    await c.actions.generateSitrep();
    expect(c.state.sitrep.value?.practice).toBe(false);
    expect(repo.sitrepsSaved).toBe(1);
  });

  it('survive a reload on the same incident, and stay with that incident only', async () => {
    const storage = memoryStorage();
    const first = await setup(storage);
    first.c.actions.addPracticeReports();
    const again = await setup(storage);
    expect(again.c.state.practiceCount.value).toBe(9);
    again.c.actions.setIncident({ ...INCIDENT, id: 'incident02', name: 'Another' });
    expect(again.c.state.practiceCount.value).toBe(0);
    expect(again.c.state.reports.value).toHaveLength(0);
  });

  it('added before any GPS fix (the tour’s first tap), they move to the volunteer’s first fix, once, and stay there after a reload', async () => {
    const storage = memoryStorage();
    const { c, repo } = await setup(storage);
    c.actions.addPracticeReports();
    const samples = () => c.state.reports.value.filter((r) => r.sample);
    const spread = (center: { lat: number; lng: number }) =>
      samples().every((r) => Math.abs(r.location!.lat - center.lat) < 0.01 && Math.abs(r.location!.lng - center.lng) < 0.01);
    const houston = { lat: 29.76, lng: -95.37, accuracyM: 12 };
    expect(spread(houston)).toBe(false); // a default spot, far from the volunteer

    await c.actions.assess({ note: 'Water about 2 ft in the living room.', area: 'Elm Street', photos: [], location: houston });
    expect(spread(houston)).toBe(true);
    expect(samples()).toHaveLength(9);
    // A later fix elsewhere doesn't move them again.
    await c.actions.assess({ note: 'Roof damage.', area: 'Oak Lane', photos: [], location: { lat: 29.9, lng: -95.1, accuracyM: 10 } });
    expect(spread(houston)).toBe(true);
    expect(repo.saved.filter((id) => id.startsWith('sample-'))).toEqual([]);

    const again = await setup(storage);
    expect(again.c.state.reports.value.filter((r) => r.sample).every((r) => Math.abs(r.location!.lat - houston.lat) < 0.01)).toBe(true);
  });
});
