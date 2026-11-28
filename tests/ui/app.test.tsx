import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import { estimateCloudBytes, type EngineRequest, type InferenceEngine } from '../../src/ai/engine';
import type { DeviceAvailability } from '../../src/ai/types';
import { formatBytes } from '../../src/ai/ledger';
import { SITREP } from '../../src/ai/tasks';
import { MemoryEvidenceStore, type StoredPhoto } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import type { Report } from '../../src/data/model';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { loadUiSdk } from '../../src/ui/sdk/load';

const TRIAGE = (level = 'major', names: string[] = ['Maria']) =>
  JSON.stringify({
    damageLevel: level,
    structureType: 'single_family',
    hazards: ['gas_leak', 'standing_water'],
    needs: ['power_dependent_medical'],
    waterLineInches: 24,
    occupants: 2,
    summary: 'About two feet of water in the living room; a resident relies on oxygen and the power is out.',
    confidence: 'high',
    personalNames: names,
  });

function engineFor(device: DeviceAvailability) {
  const calls: EngineRequest[] = [];
  const engine: InferenceEngine & { calls: EngineRequest[]; device: DeviceAvailability } = {
    calls,
    device,
    async deviceAvailability() {
      return engine.device;
    },
    async initializeDevice(p) {
      p(0.5);
      p(1);
      engine.device = 'available';
    },
    async generate(req) {
      calls.push(req);
      const onDevice = req.mode === 'only_on_device' || (req.mode === 'prefer_on_device' && engine.device === 'available');
      const source = onDevice ? ('on_device' as const) : ('in_cloud' as const);
      let text: string;
      if (req.task === 'extract') text = JSON.stringify({ occupants: 2, needs: ['power_dependent_medical'], hazards: ['gas_leak'], personalNames: ['Maria'] });
      else if (req.task === 'sitrep') {
        text = '## Situation\nTwo structures assessed; R01 is critical.\n## Priority actions (next 12 hours)\n1. Check R01 for **oxygen** dependency.';
        for (let i = 10; i <= text.length; i += 10) req.onText?.(text.slice(0, i));
        req.onText?.(text);
      } else text = TRIAGE();
      return { text, source, cloudBytes: source === 'in_cloud' ? estimateCloudBytes(req) : 0 }; // as FirebaseEngine and DemoEngine count it
    },
  };
  return engine;
}

const photo: StoredPhoto = { blob: new Blob(['x'], { type: 'image/jpeg' }), base64: 'AAAA', mimeType: 'image/jpeg', width: 10, height: 10 };

async function setup(device: DeviceAvailability) {
  const engine = engineFor(device);
  const repo = new MemoryRepo();
  const evidence = new MemoryEvidenceStore();
  let n = 0;
  const c = createController({ engine, repo, evidence, newId: () => `id${++n}abcdef`, now: () => Date.UTC(2026, 10, 14, 15) });
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'user-1' });
  repo.watchReports('incident01', (r) => c.actions.setReports(r));
  repo.watchSitreps('incident01', (s) => c.actions.setSitreps(s));
  render(
    <ControllerContext.Provider value={c}>
      <App appCheck="Debug token (local)" projectId="demo-lantern" shareUrl="http://x/?incident=incident01" onNewIncident={() => {}} onJoinIncident={() => {}} />
    </ControllerContext.Provider>,
  );
  return { c, engine, repo, evidence };
}

describe('Lantern UI', () => {
  it('renders the Field view with live status and an on-device route preview', async () => {
    await setup('available');
    expect(screen.getByText('Riverside Flood')).toBeTruthy();
    expect(screen.getByText('On-device AI ready')).toBeTruthy();
    expect(screen.getByText('All synced')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Assess damage/ })).toBeTruthy();
    expect(screen.getByText(/On-device model ready/)).toBeTruthy();
  });

  it('assesses on-device from a typed note, redacts names before storage, and updates the ledger', async () => {
    const { c, repo, engine } = await setup('available');
    const note = screen.getByPlaceholderText(/Water about 2 ft/);
    fireEvent.input(note, { target: { value: 'Maria (78) uses oxygen, call 732-555-0142. Gas smell by the meter.' } });
    fireEvent.input(screen.getByPlaceholderText(/Elm Street/), { target: { value: '412 Elm Street' } });
    fireEvent.click(screen.getByRole('button', { name: /Assess damage/ }));

    const result = await screen.findByRole('region', { name: 'Assessment' });
    await waitFor(() => expect(within(result).getByText('Major')).toBeTruthy());
    expect(within(result).getAllByText('On this device').length).toBeGreaterThan(0);
    expect(within(result).getAllByText(/Power-dependent medical/).length).toBeGreaterThan(0);
    // Why it ranks, in Lantern's score: the model found the facts, Lantern ranks them (run 83).
    expect(result.querySelector('.why')?.textContent).toBe('Lantern ranks it critical: Power-dependent medical + Major damage + Gas leak');
    expect(document.querySelector('.scripted, .scripted-tag')).toBeNull(); // the scripted-AI labels are the demo build's alone

    const stored = [...repo.reports.values()][0];
    expect(stored.area).toBe('Elm Street');
    expect(stored.noteRedacted).toBe('[person] (78) uses oxygen, call [phone]. Gas smell by the meter.');
    expect(stored.triage!.personalNames).toEqual([]); // never stored
    // No photos -> no consent needed, so the router allows PREFER_ON_DEVICE with a cloud fallback;
    // because that request *could* reach the cloud, it carries the regex-redacted note.
    const triageReq = engine.calls.find((r) => r.task === 'triage')!;
    expect(triageReq.mode).toBe('prefer_on_device');
    expect(triageReq.text).toContain('[phone]');
    expect(triageReq.text).not.toContain('732-555-0142');
    expect(triageReq.text).not.toContain('Maria');
    expect(c.state.ledger.value.onDeviceRuns).toBeGreaterThanOrEqual(1);
    expect(c.state.ledger.value.bytesToCloud).toBe(0);

    // Human in the loop
    fireEvent.click(within(result).getByRole('button', { name: /Looks right/ }));
    await waitFor(() => expect(within(result).getByText(/Verified by a volunteer/)).toBeTruthy());
  });

  it('stores the AI summary redacted with the names found while typing, even when the assessment lists none', async () => {
    const { c, engine, repo } = await setup('available');
    const generate = engine.generate.bind(engine);
    // The model names the resident in its own summary but leaves its name list empty: only the live
    // extraction (on this device, while typing) found "Maria".
    engine.generate = async (req) =>
      req.task === 'triage'
        ? { text: TRIAGE('major', []).replace('a resident relies', 'Maria relies'), source: 'on_device', cloudBytes: 0 }
        : generate(req);
    // Through the form, as a volunteer does it: type, let the live extraction finish, press Assess.
    fireEvent.input(screen.getByPlaceholderText(/Water about 2 ft/), { target: { value: 'Water in the living room. Maria uses oxygen and the power is out.' } });
    await waitFor(() => expect(c.state.extraction.value.status).toBe('done'), { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: /Assess damage/ }));
    await waitFor(() => expect(repo.reports.size).toBe(1));
    const stored = [...repo.reports.values()][0];
    expect(stored.triage!.summary).toBe('About two feet of water in the living room; [person] relies on oxygen and the power is out.');
    expect(stored.noteRedacted).toBe('Water in the living room. [person] uses oxygen and the power is out.');
    expect(stored.triage!.personalNames).toEqual([]); // never stored
  });

  it('result card: the note the team gets shows, the AI summary is a tap away, and another report starts closed', async () => {
    const { c } = await setup('available');
    await c.actions.assess({ note: 'Maria (78) uses oxygen. Gas smell.', area: 'Oak Ave', photos: [] });
    await c.actions.assess({ note: 'Water in the basement.', area: 'Elm Street', photos: [] });
    const result = await screen.findByRole('region', { name: 'Assessment' });
    await waitFor(() => expect(within(result).getByText('Water in the basement.')).toBeTruthy());
    const summary = 'About two feet of water in the living room; a resident relies on oxygen and the power is out.';
    expect(within(result).queryByText(summary, { exact: false })).toBeNull();
    const more = within(result).getByRole('button', { name: /AI summary/ });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(await within(result).findByText(summary, { exact: false })).toBeTruthy();
    expect(within(result).getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(within(result).getByRole('button', { name: /Correct level/ }));
    expect(await within(result).findByRole('group', { name: 'Correct damage level' })).toBeTruthy();

    // Another report, then back: each starts closed.
    for (const area of ['Oak Ave', 'Elm Street']) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(area) }));
      await waitFor(() => expect(within(result).getByText(area === 'Oak Ave' ? /\[person\] \(78\) uses oxygen/ : 'Water in the basement.')).toBeTruthy());
      expect(within(result).queryByText(summary, { exact: false })).toBeNull();
      expect(within(result).getByRole('button', { name: /AI summary/ }).getAttribute('aria-expanded')).toBe('false');
      expect(within(result).queryByRole('group', { name: 'Correct damage level' })).toBeNull();
    }
  });

  it('shows live on-device chips while typing', async () => {
    await setup('available');
    fireEvent.input(screen.getByPlaceholderText(/Water about 2 ft/), { target: { value: 'Maria needs oxygen and there is a gas smell' } });
    await waitFor(() => expect(screen.getByText('2 people')).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByText('1 detail redacted before sending')).toBeTruthy();
    // The street's house number is cut at the save too, so it counts.
    fireEvent.input(screen.getByPlaceholderText(/Elm Street, near the school/), { target: { value: '412 Elm Street' } });
    await waitFor(() => expect(screen.getByText('2 details redacted before sending')).toBeTruthy());
  });

  it('asks before photos leave the device; "keep on device" saves the report for later', async () => {
    const { c, engine } = await setup('unsupported');
    const done = c.actions.assess({ note: 'Roof partly gone', area: 'Oak Ave', photos: [photo] });
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Send this photo to the cloud\?/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /Keep on device/ }));
    await done;
    expect(engine.calls.filter((r) => r.task === 'triage')).toHaveLength(0);
    const report = c.state.reports.value[0];
    expect(report.ai.status).toBe('awaiting');
    expect(report.noteRedacted).toBe(''); // note held on device until names can be redacted
    expect(c.derived.awaitingAi.value).toBe(1);

    // Later: retry and consent once -> cloud
    const retry = c.actions.retry(report.id, true);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /Send photo once/ }));
    expect(await retry).toBe(true);
    expect(c.state.reports.value[0].ai).toMatchObject({ status: 'done', source: 'in_cloud' });
    expect(c.state.ledger.value.photosToCloud).toBe(1);
  });

  it('Command view: KPIs, priority queue, payload preview without names, streaming situation report', async () => {
    const { c, repo } = await setup('available');
    const mk = (id: string, level: Report['triage'] extends infer T ? (T extends { damageLevel: infer L } ? L : never) : never, needs: string[]): Report => ({
      id,
      incidentId: 'incident01',
      authorUid: 'user-1',
      createdAt: 1,
      updatedAt: 1,
      area: 'Elm Street',
      noteRedacted: '[person] needs oxygen',
      photoCount: 1,
      ai: { status: 'done', source: 'on_device', ms: 900, reason: '' },
      triage: { ...JSON.parse(TRIAGE(level)), needs, personalNames: ['Maria'] },
    });
    await repo.saveReport(mk('a1', 'major', ['trapped']));
    await repo.saveReport(mk('a2', 'minor', []));

    fireEvent.click(screen.getByRole('button', { name: /Command/ }));
    expect(await screen.findByText('Structures assessed')).toBeTruthy();
    expect(screen.getByText('critical')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Preview exactly what the model receives/ }));
    const payload = document.querySelector('.payload__text')!.textContent!;
    expect(payload).toContain('Incident: Riverside Flood');
    expect(payload).not.toContain('Maria');
    expect(screen.getByText(/No photos\. No names\./)).toBeTruthy();

    expect(payload.trimEnd()).toMatch(/Write the SITREP now\.$/); // the closing line goes with the data
    // "Exactly": the fixed instructions are one click further, word for word.
    const instructions = document.querySelector('.payload__instructions')!;
    const systemSize = formatBytes(new TextEncoder().encode(SITREP.system).length);
    expect(instructions.querySelector('summary')!.textContent).toContain(`instructions, the same every time (${systemSize})`);
    expect(instructions.querySelector('p')!.textContent).toMatch(/Lantern’s estimate of the whole request/);
    expect(instructions.querySelector('p')!.textContent).not.toMatch(/\d/); // no fixed figure: the size is computed
    expect(instructions.querySelector('pre')!.textContent).toBe(SITREP.system);
    const sizeOnButton = c.actions.sitrepPreview()!.bytes;

    fireEvent.click(screen.getByRole('button', { name: /Generate/ }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Situation' })).toBeTruthy());
    expect(c.state.sitrep.value?.source).toBe('in_cloud');
    await waitFor(() => expect(repo.sitreps).toHaveLength(1));
    // The size on the preview button is what the receipt counts as sent (one function, one request).
    const sent = c.state.sitrep.value!.receipt!.attempts.reduce((a, b) => a + b.cloudBytes, 0);
    expect(sent).toBe(sizeOnButton);
    // The device tile counts homes, not requests: a cloud SITREP doesn't move a home to "in the cloud".
    const tile = document.querySelector('.kpi--device')!;
    expect(tile.querySelector('.kpi__label')!.textContent).toBe('Ranked, no cloud\u00a0AI');
    expect(tile.querySelector('.kpi__value')!.textContent).toMatch(/^(\d+) of \1$/);
    expect(tile.querySelector('.kpi__of')!.textContent).toMatch(/^ of \d+$/); // set at label size, so it fits a phone
    expect(tile.querySelector('.kpi__sub')!.textContent).toBe('0 in the\u00a0cloud');
    // "Critical" is the queue's top tier, and says so: its number is the queue's critical chips.
    const critical = screen.getByText('Critical').closest('.kpi')!;
    expect(critical.querySelector('.kpi__sub')!.textContent).toBe('top tier in the queue');
    expect(critical.querySelector('.kpi__value')!.textContent).toBe(String(document.querySelectorAll('.prio .tier--critical').length));
    expect(screen.getByRole('button', { name: /exactly what the model receives/ }).textContent).toContain(`(${formatBytes(sent)},`);

    // CSV export: redacted fields only, ranked like the queue.
    let downloaded: { name: string; blob: Blob } | undefined;
    const realCreate = URL.createObjectURL;
    const realClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (b: Blob | MediaSource) => ((downloaded = { name: '', blob: b as Blob }), 'blob:csv');
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      downloaded!.name = this.download;
    };
    try {
      fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }));
    } finally {
      URL.createObjectURL = realCreate;
      HTMLAnchorElement.prototype.click = realClick;
    }
    expect(downloaded!.name).toMatch(/^lantern-riverside-flood-\d{4}-\d{2}-\d{2}\.csv$/);
    const csv = await downloaded!.blob.text();
    expect(csv.split('\r\n')[1]).toMatch(/^a1,.*,critical,Major,/);
    expect(csv).not.toContain('Maria');
  });

  it('payload preview: the viewer\'s own lines are highlighted, the text the model gets unchanged', async () => {
    const { c, repo } = await setup('available');
    const mk = (id: string, author: string, createdAt: number, area: string, level: string, needs: string[]): Report => ({
      id,
      incidentId: 'incident01',
      authorUid: author,
      createdAt,
      updatedAt: createdAt,
      area,
      noteRedacted: 'Water inside.',
      photoCount: 0,
      ai: { status: 'done', source: 'on_device', ms: 900, reason: '' },
      triage: { ...JSON.parse(TRIAGE(level)), needs, personalNames: [] },
    });
    await repo.saveReport(mk('t1', 'user-2', 5, 'Oak Avenue', 'destroyed', ['trapped']));
    await repo.saveReport(mk('m1', 'user-1', 1, 'Elm Street', 'major', ['power_dependent_medical']));
    await repo.saveReport(mk('m2', 'user-1', 3, 'Pine Road', 'minor', []));

    fireEvent.click(screen.getByRole('button', { name: /Command/ }));
    const toggle = await screen.findByRole('button', { name: /Preview exactly what the model receives/ });
    expect(document.querySelector('.payload__promise')!.textContent).not.toMatch(/highlighted/);
    fireEvent.click(toggle);
    const pre = document.querySelector('.payload__text')!;
    // Every byte as before: the marks only wrap lines.
    expect(pre.textContent).toBe(c.actions.sitrepPreview()!.request.text);
    const marks = [...pre.querySelectorAll('mark.payload__mine')] as HTMLElement[];
    expect(marks.map((m) => m.dataset.report).sort()).toEqual(['m1', 'm2']);
    for (const m of marks) expect(m.textContent).toMatch(/^R0\d \| /);
    expect(marks.find((m) => m.dataset.report === 'm1')!.textContent).toContain('area: Elm Street');
    expect(marks.find((m) => m.dataset.report === 'm2')!.textContent).toContain('area: Pine Road');
    // Another volunteer's report is in the payload, not marked.
    expect(pre.textContent).toContain('area: Oak Avenue');
    expect(marks.some((m) => m.textContent!.includes('Oak Avenue'))).toBe(false);
    expect(document.querySelector('.payload__promise')!.textContent).toContain('Your reports are highlighted.');
    // Closed again, the key goes with the box.
    fireEvent.click(screen.getByRole('button', { name: /Hide exactly what the model receives/ }));
    expect(document.querySelector('.payload__text')).toBeNull();
    expect(document.querySelector('.payload__promise')!.textContent).not.toMatch(/highlighted/);
  });

  it('Hybrid view: route matrix reacts to going offline and the policy table shows Remote Config keys', async () => {
    const { c } = await setup('unsupported');
    fireEvent.click(screen.getByRole('button', { name: /Hybrid AI/ }));
    expect(await screen.findByText('Routing right now')).toBeTruthy();
    expect(screen.getByText('triage_mode')).toBeTruthy();
    c.actions.setOnline(false);
    await waitFor(() => expect(screen.getAllByText('Save & wait').length).toBeGreaterThan(0));
    expect(screen.getByText('Offline')).toBeTruthy();
  });

  it('enables on-device AI from the Hybrid view (user gesture -> SDK download)', async () => {
    const { c } = await setup('downloadable');
    fireEvent.click(screen.getByRole('button', { name: /Hybrid AI/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Enable on-device AI/ }));
    await waitFor(() => expect(c.state.device.value).toBe('available'));
    expect(await screen.findByText('Gemini Nano ready')).toBeTruthy();
  });
});

describe('photo consent on ui-sdk\'s alert dialog', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('starts on "Keep on device"; Escape answers it (nothing leaves); a press beside the panel does not', async () => {
    expect(await loadUiSdk()).toBe(true);
    const { c, engine } = await setup('unsupported');
    const done = c.actions.assess({ note: 'Roof partly gone', area: 'Oak Ave', photos: [photo] });
    const dialog = await screen.findByRole('alertdialog', { name: 'Send this photo to the cloud?' });
    await tick();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: /Keep on device/ }));
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog);
    await tick();
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape', bubbles: true });
    await done;
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(engine.calls.filter((r) => r.task === 'triage')).toHaveLength(0);
    expect(c.state.reports.value[0].ai.status).toBe('awaiting');
    expect(c.state.ledger.value.photosToCloud).toBe(0);
  });

  it('"Allow for this session" sends this photo and the next one without asking again', async () => {
    expect(await loadUiSdk()).toBe(true);
    const { c } = await setup('unsupported');
    const first = c.actions.assess({ note: 'Roof partly gone', area: 'Oak Ave', photos: [photo] });
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Allow for this session' }));
    await first;
    expect(c.state.sessionConsent.value).toBe('granted');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await c.actions.assess({ note: 'Porch gone', area: 'Elm St', photos: [photo] });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(c.state.ledger.value.photosToCloud).toBe(2);
  });
});
