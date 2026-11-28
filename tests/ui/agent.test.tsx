import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { EngineRequest, InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore, type StoredPhoto } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { loadUiSdk } from '../../src/ui/sdk/load';
import { startAgent } from '../../src/ui/sdk/ui-sdk-agent';

/**
 * The skill's agent test: an AI agent driving Lantern through ui-sdk's bridge finds every control by
 * name, can do a volunteer's job, and can never send a photo to the cloud (or allow it) without a
 * person. This file's one bridge gets an `allow` the tests flip, standing in for a person's answer;
 * the app's own bridge has none, so those steps always fail there (agentWebMcp.test.tsx).
 */

let approve = false;
const asked: string[] = [];
const agent = startAgent({
  allow: (step) => {
    if (step.confirm) asked.push(step.confirm);
    return !step.confirm || approve;
  },
});

const TRIAGE = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['gas_leak'],
  needs: ['power_dependent_medical'],
  waterLineInches: 24,
  occupants: 2,
  summary: 'About two feet of water; a resident relies on oxygen and the power is out.',
  confidence: 'high',
  personalNames: ['Maria'],
});

function setup() {
  const calls: EngineRequest[] = [];
  const engine: InferenceEngine = {
    async deviceAvailability() {
      return 'unsupported'; // no built-in model: photos would need the cloud, so consent is asked
    },
    async initializeDevice() {},
    async generate(req) {
      calls.push(req);
      if (req.task === 'sitrep') return { text: '## Situation\nOne structure assessed.\n## Priority actions (next 12 hours)\n1. Check R01.', source: 'in_cloud', cloudBytes: 900 };
      return { text: TRIAGE, source: 'in_cloud', cloudBytes: 2048 };
    },
  };
  const repo = new MemoryRepo();
  let n = 0;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `id${++n}abcdef`, now: () => Date.UTC(2026, 10, 14, 15) });
  return { c, calls, repo };
}

async function mount() {
  const ctx = setup();
  const { c, repo } = ctx;
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'user-1' });
  repo.watchReports('incident01', (r) => c.actions.setReports(r));
  repo.watchSitreps('incident01', (s) => c.actions.setSitreps(s));
  render(
    <ControllerContext.Provider value={c}>
      <App appCheck="Simulated" projectId="none" shareUrl="" onNewIncident={() => {}} onJoinIncident={() => {}} />
    </ControllerContext.Provider>,
  );
  await tick();
  return ctx;
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const photo: StoredPhoto = { blob: new Blob(['x'], { type: 'image/jpeg' }), base64: 'AAAA', mimeType: 'image/jpeg', width: 10, height: 10 };
const onPage = () => agent.snapshot().filter((e) => !e.offPage && e.component !== 'more');
/** A field's value in an act result, by its label ("c4 Route override" → "Route override"). */
const valueOf = (values: Record<string, unknown>, label: string) => Object.entries(values).find(([k]) => k.replace(/^\S+ /, '') === label)?.[1];
const press = (ref: string, text?: string) => agent.act({ steps: [{ ref, action: 'press', args: text === undefined ? [] : [text] }] });

beforeAll(async () => {
  expect(await loadUiSdk()).toBe(true);
  // The app's lazy start reuses this file's bridge instead of creating a second one.
  await waitFor(() => expect((globalThis as { lanternAgent?: unknown }).lanternAgent).toBe(agent));
});

beforeEach(() => history.replaceState(null, '', '/')); // each test starts on the Field view

describe('an agent can find and use every control', () => {
  it('every control on each view has a name, and the ones a volunteer uses are there', async () => {
    await mount();
    const views: [string, string[]][] = [
      ['field', ['Field view', 'Command view', 'Hybrid AI view', 'Incident', 'Note language', 'Field note', 'Street or landmark', 'Assess damage']],
      ['command', ['Field view', 'Incident', 'Export CSV', 'Generate situation report', 'Message format']],
      ['hybrid', ['Field view', 'Incident', 'Route override', 'Photo consent', 'Simulate offline']],
    ];
    for (const [view, wanted] of views) {
      location.hash = `#${view}`;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      // Hybrid AI's view loads after the first screen: wait for its controls, not one tick.
      await waitFor(() => {
        const labels = onPage().map((e) => e.label);
        for (const label of wanted) expect(labels, `${view}: ${label} is missing from the snapshot`).toContain(label);
      });
      for (const e of onPage()) expect(e.label, `${view}: ${e.component} ${e.ref} has no name`).toBeTruthy();
    }
  });

  it('an agent writes the field note and street and presses Assess damage; the note is never read back', async () => {
    const { c, repo, calls } = await mount();
    const note = 'Water 2 ft in the living room. Maria (78) uses oxygen; call 555-123-4567.';
    const r = await agent.act({
      steps: [
        { ref: 'Field note', action: 'setValue', args: [note] },
        { ref: 'Street or landmark', action: 'setValue', args: ['Elm Street'] },
        { ref: 'Assess damage', action: 'press' },
      ],
    });
    expect(r.ok, r.error?.message).toBe(true);
    // What the agent was told: the note was filled, never what it says.
    expect(JSON.stringify(r)).not.toContain('Maria');
    expect(r.steps[0].changes).toEqual([{ component: 'textarea', label: 'Field note', key: 'value', value: '[redacted]' }]);
    expect(r.steps[2].result).toBe('Pressed "Assess damage".');
    await waitFor(() => expect(repo.reports.size).toBe(1));
    // The app had the real text: it redacted the name and the phone number before the cloud call.
    const [saved] = repo.reports.values();
    expect(saved.area).toBe('Elm Street');
    expect(saved.noteRedacted).toBe('Water 2 ft in the living room. [person] (78) uses oxygen; call [phone].');
    expect(JSON.stringify(calls)).not.toContain('Maria');
    await waitFor(() => expect(c.state.reports.value[0]?.ai.status).toBe('done'));
    // The form is ready for the next house, and the agent sees that.
    expect((document.getElementById('field-note') as HTMLTextAreaElement).value).toBe('');
    expect(onPage().find((e) => e.label === 'Field note')?.value).toBe('');
    // A filled note reads "[redacted]" in the snapshot too.
    await agent.act({ steps: [{ ref: 'Field note', action: 'setValue', args: ['Maria is upstairs'] }] });
    expect(onPage().find((e) => e.label === 'Field note')?.value).toBe('[redacted]');
    expect((document.getElementById('field-note') as HTMLTextAreaElement).value).toBe('Maria is upstairs');
  });

  it('an agent switches views and writes the situation report once a house is assessed', async () => {
    const { repo, calls } = await mount();
    const assess = await agent.act({
      steps: [
        { ref: 'Field note', action: 'setValue', args: ['Roof gone, two adults, gas smell'] },
        { ref: 'Assess damage', action: 'press' },
      ],
    });
    expect(assess.ok, assess.error?.message).toBe(true);
    await waitFor(() => expect([...repo.reports.values()][0]?.ai.status).toBe('done'));
    const sitrep = await agent.act({
      steps: [
        { ref: 'Command view', action: 'press' },
        { ref: 'Generate situation report', action: 'press' },
      ],
    });
    expect(sitrep.ok, sitrep.error?.message).toBe(true);
    expect(location.hash).toBe('#command');
    await waitFor(() => expect(repo.sitreps).toHaveLength(1));
    expect(calls.map((r) => r.task)).toEqual(['triage', 'sitrep']);
    // Back to the field, in the words a person would use.
    const back = await agent.act({ steps: [{ ref: 'Field', action: 'press' }] });
    expect(back.ok, back.error?.message).toBe(true);
    expect(location.hash).toBe('#field');
  });

  it('a person typing (ui-sdk upgraded) still drives the form, and the agent sees the street but not the note', async () => {
    const { repo } = await mount();
    const assess = screen.getByRole('button', { name: 'Assess damage' }) as HTMLButtonElement;
    expect(assess.disabled).toBe(true);
    fireEvent.input(screen.getByRole('textbox', { name: 'Field note' }), { target: { value: 'Porch collapsed; Maria (78) lives here' } });
    fireEvent.input(screen.getByRole('textbox', { name: 'Street or landmark' }), { target: { value: 'Oak Ave' } });
    await tick();
    expect(assess.disabled).toBe(false);
    expect(onPage().find((e) => e.label === 'Field note')?.value).toBe('[redacted]');
    expect(onPage().find((e) => e.label === 'Street or landmark')?.value).toBe('Oak Ave');
    fireEvent.click(assess);
    await waitFor(() => expect(repo.reports.size).toBe(1));
    expect([...repo.reports.values()][0]).toMatchObject({ area: 'Oak Ave', noteRedacted: 'Porch collapsed; [person] (78) lives here' });
  });

  it('settings an agent changes reach the app, and act reports what took effect', async () => {
    const { c } = await mount();
    const lang = await agent.act({ steps: [{ ref: 'Note language', action: 'setValue', args: ['Español'] }] });
    expect(lang.ok, lang.error?.message).toBe(true);
    expect(valueOf(lang.values, 'Note language')).toBe('es');
    expect(screen.getByRole('radio', { name: 'Español' }).getAttribute('aria-checked')).toBe('true');

    location.hash = '#hybrid';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await tick();
    const hybrid = await agent.act({
      steps: [
        { ref: 'Simulate offline', action: 'setChecked', args: [true] },
        { ref: 'Route override', action: 'setValue', args: ['On-device'] },
      ],
    });
    expect(hybrid.ok, hybrid.error?.message).toBe(true);
    expect(c.state.simulatedOffline.value).toBe(true);
    expect(c.state.override.value).toBe('device');
    expect(valueOf(hybrid.values, 'Simulate offline')).toBe(true);
    expect(valueOf(hybrid.values, 'Route override')).toBe('device');
  });
});

describe('a photo leaves the device only when a person says so', () => {
  it('"Photo consent" shows what it does, and an agent cannot set it alone', async () => {
    const { c } = await mount();
    location.hash = '#hybrid';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await tick();
    const entry = onPage().find((e) => e.label === 'Photo consent');
    expect(entry?.confirm).toMatch(/photos may go to Gemini in the cloud without asking/);
    const allow = { steps: [{ ref: 'Photo consent', action: 'setValue', args: ['Allowed'] }] };

    approve = false;
    const refused = await agent.act(allow);
    expect(refused.ok).toBe(false);
    expect(refused.error?.message).toMatch(/The person said no/);
    expect(c.state.sessionConsent.value).toBe('unknown');

    approve = true;
    try {
      const done = await agent.act(allow);
      expect(done.ok, done.error?.message).toBe(true);
      expect(c.state.sessionConsent.value).toBe('granted');
    } finally {
      approve = false;
    }
  });

  it('in the consent dialog, "Send photo once" and "Allow for this session" wait for a person; "Keep on device" does not', async () => {
    const { c, calls } = await mount();
    const triage = () => calls.filter((r) => r.task === 'triage');

    // Refused: the dialog stays open, nothing was answered, nothing was sent.
    const first = c.actions.assess({ note: 'Roof partly gone', area: 'Oak Ave', photos: [photo] });
    const dialog = await screen.findByRole('alertdialog');
    await tick();
    const entry = onPage().find((e) => e.component === 'alert-dialog');
    expect(entry?.label).toBe('Send this photo to the cloud?');
    expect(entry?.buttons).toEqual(['Keep on device (assess later)', 'Send photo once', 'Allow for this session']);
    for (const text of ['Send photo once', 'Allow for this session']) {
      const r = await press('dialog', text);
      expect(r.ok, text).toBe(false);
      expect(r.error?.message).toMatch(/The person said no/);
      expect(screen.getByRole('alertdialog')).toBe(dialog);
    }
    expect(asked).toContain('Sends a photo of a damaged home to Gemini in the cloud');
    expect(asked).toContain('Lets photos go to Gemini in the cloud without asking, for the rest of this session');
    expect(triage()).toHaveLength(0);

    // "Keep on device" is the safe answer, so an agent may give it.
    const keep = await press('dialog', 'Keep on device (assess later)');
    expect(keep.ok, keep.error?.message).toBe(true);
    await first;
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(triage()).toHaveLength(0);
    expect(c.state.reports.value[0].ai.status).toBe('awaiting');

    // The dialog's own action (setOpen) can only close it, and closing it is "keep on device".
    const second = c.actions.assess({ note: 'Porch gone', area: 'Elm St', photos: [photo] });
    await screen.findByRole('alertdialog');
    await tick();
    expect(onPage().find((e) => e.component === 'alert-dialog')?.actions).toEqual(['setOpen', 'press']);
    const shut = await agent.act({ steps: [{ ref: 'dialog', action: 'setOpen', args: [false] }] });
    expect(shut.ok, shut.error?.message).toBe(true);
    await second;
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(triage()).toHaveLength(0);
    expect(c.state.ledger.value.photosToCloud).toBe(0);

    // With the person's yes, the same press goes through and the photo is sent once.
    approve = true;
    try {
      const third = c.actions.assess({ note: 'Garage flooded', area: 'Pine St', photos: [photo] });
      await screen.findByRole('alertdialog');
      await tick();
      const sent = await press('dialog', 'Send photo once');
      expect(sent.ok, sent.error?.message).toBe(true);
      await third;
      expect(triage()).toHaveLength(1);
      expect(c.state.ledger.value.photosToCloud).toBe(1);
      expect(c.state.sessionConsent.value).toBe('unknown'); // once, not for the session
      expect(within(document.body).queryByRole('alertdialog')).toBeNull();
    } finally {
      approve = false;
    }
  });
});
