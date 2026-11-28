import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { CommandView } from '../../src/ui/CommandView';
import { ControllerContext } from '../../src/ui/context';

/**
 * Command on a new incident one person uses (a judge on the hosted app): it offers practice
 * reports, then says they're mixed in, marks each one Sample, and removes them on request.
 */

const engine: InferenceEngine = {
  async deviceAvailability() {
    return 'available';
  },
  async initializeDevice() {},
  async generate() {
    return { text: '## Situation\nPractice.', source: 'in_cloud', cloudBytes: 0 };
  },
};

// Run 112: the other team's notes in Spanish: one read on the device, one read in the cloud after a yes (a photo), with
// its English, and one with no photo, read in the cloud with no yes asked, so with none.
const cloudRead = { status: 'done' as const, source: 'in_cloud' as const, ms: 1900, reason: '' };
const spanish = [
  { id: 'b2', area: 'Calle Olmo', noteLang: 'es' as const, noteRedacted: 'Agua en la planta baja.' },
  { id: 'b3', area: 'Calle Pino', noteLang: 'es' as const, noteRedacted: '[person] usa oxígeno.', noteEnglish: '[person] uses oxygen.', photoCount: 1, ai: cloudRead },
  { id: 'b4', area: 'Calle Roble', noteLang: 'es' as const, noteRedacted: 'Árbol sobre el techo.', ai: cloudRead },
  // Read on the device, then a cloud second opinion after a yes that sent no English back.
  { id: 'b5', area: 'Calle Cedro', noteLang: 'es' as const, noteRedacted: 'Ventanas rotas.', photoCount: 1, secondOpinion: { triage: { damageLevel: 'minor' as const, structureType: 'single_family' as const, hazards: [], needs: [], waterLineInches: 0, occupants: 2, summary: 'Broken windows.', confidence: 'high' as const, personalNames: [] }, ms: 1800, agrees: false } },
];

async function mount(otherTeam = false) {
  const repo = new MemoryRepo();
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), now: () => Date.UTC(2026, 10, 14, 15) });
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Incident Nov 14', createdAt: 0, createdBy: 'user-1' });
  repo.watchReports('incident01', (r) => c.actions.setReports(r));
  if (otherTeam)
    for (const more of [{}, ...spanish])
      await repo.saveReport({
        id: 'b1',
        incidentId: 'incident01',
        authorUid: 'someone-else',
        createdAt: 1,
        updatedAt: 1,
        area: 'Mill Street',
        noteRedacted: 'Water on the first floor.',
        photoCount: 0,
        ai: { status: 'done', source: 'on_device', ms: 900, reason: '' },
        triage: { damageLevel: 'major', structureType: 'single_family', hazards: [], needs: [], waterLineInches: 30, occupants: 2, summary: 'Water on the first floor.', confidence: 'high', personalNames: [] },
        ...more,
      });
  render(
    <ControllerContext.Provider value={c}>
      <CommandView />
    </ControllerContext.Provider>,
  );
  return c;
}

describe('Command: practice reports', () => {
  it('offers them when no other team has reported, then marks and removes them', async () => {
    const c = await mount();
    const offer = screen.getByRole('note', { name: 'Practice reports' });
    expect(offer.textContent).toMatch(/No other team has reported yet\./);
    expect(offer.textContent).toMatch(/never uploaded/);
    fireEvent.click(within(offer).getByRole('button', { name: /Add practice reports/ }));

    const notice = await screen.findByText(/Practice reports are mixed in\./);
    expect(notice.closest('[role=note]')!.textContent).toMatch(/9 reports from two fictional teams, marked Sample/);
    expect(screen.getAllByText('Sample')).toHaveLength(9);
    expect(screen.getByText('Oak Avenue')).toBeTruthy(); // the trapped person ranks first
    // SUBMISSION quotes this tile on the nine practice reports alone: 8 ranked with no cloud AI, 1 in the cloud.
    const tile = document.querySelector('.kpi--device')!;
    expect(tile.querySelector('.kpi__value')!.textContent).toBe('8 of 9');
    expect(tile.querySelector('.kpi__sub')!.textContent).toBe('1 in the\u00a0cloud');

    fireEvent.click(screen.getByRole('button', { name: 'Remove them' }));
    await screen.findByText(/No other team has reported yet\./);
    expect(screen.queryAllByText('Sample')).toHaveLength(0);
    expect(c.state.practiceCount.value).toBe(0);
  });

  it('stays out of the way once a real team is reporting; a note in Spanish shows beside its English from the cloud, or why not', async () => {
    await mount(true);
    expect(screen.queryByRole('note', { name: 'Practice reports' })).toBeNull();
    const row = (area: string) => screen.getByText(area).closest('.prio__item')!;
    expect(row('Mill Street').querySelector('.prio__es, .prio__es-why')).toBeNull();
    expect(row('Calle Olmo').querySelector('.prio__es')!.textContent).toBe(
      'Volunteer’s note, in SpanishAgua en la planta baja.Not translated: read on the device. Only the cloud translates, after the volunteer’s yes.',
    );
    expect(row('Calle Pino').querySelector('.prio__es [lang="es"]')!.textContent).toBe('[person] usa oxígeno.');
    expect(row('Calle Pino').querySelector('.prio__es')!.textContent).toContain('English, machine translated by Gemini in the cloud after the volunteer’s yes[person] uses oxygen.');
    expect(row('Calle Roble').querySelector('.prio__es-why')!.textContent).toBe('Not translated: read in the cloud with no yes asked, and only a yes brings English.');
    expect(row('Calle Cedro').querySelector('.prio__es-why')!.textContent).toBe('Not translated: the cloud sent none back.');
  });
});
