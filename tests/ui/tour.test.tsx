import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import type { DeviceAvailability } from '../../src/ai/types';
import { MemoryEvidenceStore, type StoredPhoto } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import type { Report } from '../../src/data/model';
import { setUiLang } from '../../src/i18n';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { NO_FACTS, onSitrepDone, restartTour, setTour, tour, updateFacts } from '../../src/ui/tourState';

const TRIAGE = JSON.stringify({
  damageLevel: 'major',
  structureType: 'single_family',
  hazards: ['gas_leak'],
  needs: ['power_dependent_medical'],
  waterLineInches: 24,
  occupants: 1,
  summary: 'Major damage; a resident relies on oxygen.',
  confidence: 'high',
  personalNames: [],
});

function engineFor(device: DeviceAvailability) {
  const engine: InferenceEngine & { device: DeviceAvailability; downloads: number } = {
    device,
    downloads: 0,
    async deviceAvailability() {
      return engine.device;
    },
    async initializeDevice(p) {
      engine.downloads++;
      p(0.4);
      p(1);
      engine.device = 'available';
    },
    async generate(req) {
      const onDevice = req.mode === 'only_on_device' || (req.mode === 'prefer_on_device' && engine.device === 'available');
      const source = onDevice ? ('on_device' as const) : ('in_cloud' as const);
      let text = TRIAGE;
      if (req.task === 'extract') text = JSON.stringify({ occupants: 1, needs: [], hazards: ['gas_leak'], personalNames: [] });
      if (req.task === 'sitrep') {
        text = '## Situation\nTwo structures assessed.\n## Priority actions (next 12 hours)\n1. Check the gas leak.';
        req.onText?.(text);
      }
      return { text, source, cloudBytes: source === 'in_cloud' ? 2048 : 0 };
    },
  };
  return engine;
}

const photo: StoredPhoto = { blob: new Blob(['x'], { type: 'image/jpeg' }), base64: 'AAAA', mimeType: 'image/jpeg', width: 10, height: 10 };

async function setup(device: DeviceAvailability, storage?: Storage) {
  const engine = engineFor(device);
  const repo = new MemoryRepo();
  let n = 0;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `id${++n}abcdef`, now: () => Date.UTC(2026, 10, 14, 15), storage });
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'user-1' });
  repo.watchReports('incident01', (r) => c.actions.setReports(r));
  render(
    <ControllerContext.Provider value={c}>
      <App appCheck="Debug token (local)" projectId="demo-lantern" shareUrl="" onNewIncident={() => {}} onJoinIncident={() => {}} />
    </ControllerContext.Provider>,
  );
  return { c, engine, repo };
}

const tourRegion = () => screen.getByRole('region', { name: 'Quick tour' });

async function assessTyped(note: string) {
  fireEvent.input(screen.getByPlaceholderText(/Water about 2 ft/), { target: { value: note } });
  fireEvent.click(screen.getByRole('button', { name: /Assess damage/ }));
  await waitFor(() => expect((screen.getByPlaceholderText(/Water about 2 ft/) as HTMLTextAreaElement).value).toBe(''));
}

beforeEach(() => {
  setUiLang('en');
  restartTour();
  history.replaceState(null, '', '#field'); // App opens the view named by the hash
});

describe('quick tour', () => {
  it('walks a first-time visitor through all four steps and checks each one off from what really happened', async () => {
    const { c } = await setup('available');
    let t = tourRegion();
    expect(within(t).getByText('Step 1 of 4')).toBeTruthy();
    expect(within(t).getByText('Gemini Nano on this device')).toBeTruthy();
    expect(within(t).getByRole('button', { name: 'Assess an example' })).toBeTruthy();

    // 1. Assess a home (on-device).
    await assessTyped('Water in the living room, gas smell by the meter.');
    t = tourRegion();
    await waitFor(() => expect(within(t).getByText(/Assessed as Major · on this device · .* · 0 B sent/)).toBeTruthy());
    expect(within(t).getByText('Step 2 of 4')).toBeTruthy();

    // 2. Lose the signal, assess again, bring it back.
    fireEvent.click(within(t).getByRole('button', { name: 'Go offline' }));
    await waitFor(() => expect(c.state.online.value).toBe(false));
    expect(within(tourRegion()).getByRole('button', { name: 'Use another example' })).toBeTruthy();
    await assessTyped('Tree on the roof, power line down in the driveway.');
    t = tourRegion();
    await waitFor(() => expect(within(t).getByText(/No signal, still assessed: Major · on this device/)).toBeTruthy());
    fireEvent.click(within(t).getByRole('button', { name: 'Back online' }));
    await waitFor(() => expect(within(tourRegion()).getByText('Step 3 of 4')).toBeTruthy());
    expect(c.state.online.value).toBe(true);

    // 3. The coordinator's picture.
    fireEvent.click(within(tourRegion()).getByRole('button', { name: 'Open Command' }));
    await screen.findByRole('region', { name: 'Situation report' });
    // Show me opens exactly what the model receives first, the visitor's two reports highlighted in it.
    expect(tourRegion().textContent).toContain('For a fuller picture first, Add practice reports (optional). Then read exactly what the model receives: your reports are highlighted, with no photos and no names, and press Generate.');
    expect(document.querySelector('.payload__text')).toBeNull();
    fireEvent.click(within(tourRegion()).getByRole('button', { name: 'Show me' }));
    await waitFor(() => expect(document.querySelectorAll('.payload__text mark.payload__mine')).toHaveLength(2));
    expect(screen.getByRole('button', { name: /Hide exactly what the model receives/ }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
    await waitFor(() => expect(within(tourRegion()).getByText(/Situation report written in the cloud from 2 de-identified reports/)).toBeTruthy());

    // 4. The receipts.
    fireEvent.click(within(tourRegion()).getByRole('button', { name: 'Open Hybrid AI' }));
    await screen.findByRole('region', { name: 'Privacy ledger' });
    // It lands on the request log with the newest receipt (the SITREP's) open, its Why showing.
    const log = await screen.findByRole('region', { name: 'Request log' });
    const newest = await waitFor(() => {
      const toggle = log.querySelector<HTMLButtonElement>('.receipt__toggle');
      expect(toggle?.getAttribute('aria-expanded')).toBe('true');
      return toggle!;
    });
    expect(document.activeElement).toBe(newest);
    expect(within(log).getByText(/Cloud first for the strongest synthesis/)).toBeTruthy();
    t = tourRegion();
    await waitFor(() => expect(within(t).getByText("That's the whole loop.")).toBeTruthy());
    const recap = within(t).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(recap.slice(-4)).toEqual([
      expect.stringMatching(/^ Assessed as Major · on this device/),
      expect.stringMatching(/Assessed with no signal .* synced when it came back/),
      expect.stringMatching(/Situation report written in the cloud from 2 de-identified reports/),
      expect.stringMatching(/AI requests on this device · 1 in the cloud · 2\.0 KB left the device in all/),
    ]);

    // Close it; the footer link brings back a fresh tour.
    fireEvent.click(within(t).getByRole('button', { name: 'Close the tour' }));
    expect(screen.queryByRole('region', { name: 'Quick tour' })).toBeNull();
    expect(tour.value.view).toBe('hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Quick tour' }));
    expect(within(tourRegion()).getByText('Step 1 of 4')).toBeTruthy();
  });

  it('after a reload before step 4 (receipts are gone, the ledger is saved): lands on the ledger, says why the log is empty, and the recap guesses no place', async () => {
    // What a reload leaves: the tour's facts and the ledger in storage, no receipts, no situation report in memory.
    const saved = { onDeviceRuns: 2, cloudRuns: 1, photosOnDevice: 2, bytesToCloud: 2048 };
    const storage = { getItem: (k: string) => (k === 'lantern.ledger.v1' ? JSON.stringify(saved) : null), setItem() {}, removeItem() {}, clear() {}, key: () => null, length: 0 } as Storage;
    await setup('available', storage);
    updateFacts(() => ({ assessed: true, offlineAssessed: true, backOnline: true, sitrep: true, inspected: false }));
    fireEvent.click(within(await screen.findByRole('region', { name: 'Quick tour' })).getByRole('button', { name: 'Open Hybrid AI' }));
    const ledgerTitle = await screen.findByRole('heading', { name: 'Privacy ledger' });
    await waitFor(() => expect(document.activeElement).toBe(ledgerTitle));
    const log = screen.getByRole('region', { name: 'Request log' });
    expect(log.querySelector('.receipt')).toBeNull();
    expect(within(log).getByText(/Receipts are kept until this page is reloaded or closed; the privacy ledger keeps the totals\./)).toBeTruthy();
    const t = tourRegion();
    await waitFor(() => expect(within(t).getByText("That's the whole loop.")).toBeTruthy());
    const recap = within(t).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(recap).toContainEqual(' Situation report written.');
    expect(recap).toContainEqual(expect.stringMatching(/2 photos analyzed on this device · 0 sent to the cloud · 2\.0 KB left the device in all/));
  });

  it('a fresh visitor sees the plain request log line, without the reload note', async () => {
    await setup('available');
    history.replaceState(null, '', '#hybrid');
    fireEvent(window, new HashChangeEvent('hashchange'));
    const log = await screen.findByRole('region', { name: 'Request log' });
    expect(within(log).getByText(/^Every AI request appears here with where it ran, why, how long it took and what left the device\.$/)).toBeTruthy();
  });

  it('says the offline report synced only once it has: the step ends on the signal, the sync can come later', async () => {
    const { c } = await setup('available');
    await assessTyped('Water in the living room, gas smell by the meter.');
    await waitFor(() => expect(within(tourRegion()).getByText('Step 2 of 4')).toBeTruthy());
    fireEvent.click(within(tourRegion()).getByRole('button', { name: 'Go offline' }));
    await waitFor(() => expect(c.state.online.value).toBe(false));
    await assessTyped('Tree on the roof, power line down in the driveway.');
    await waitFor(() => expect(within(tourRegion()).getByText(/No signal, still assessed/)).toBeTruthy());
    fireEvent.click(within(tourRegion()).getByRole('button', { name: 'Back online' }));
    await waitFor(() => expect(within(tourRegion()).getByText('Step 3 of 4')).toBeTruthy());
    const id = tour.value.facts.offlineReportId;
    const setSync = (sync: 'pending' | 'error' | 'synced') =>
      c.actions.setReports(c.state.reports.value.map((r) => (r.id === id ? { ...r, sync } : r)));

    setSync('pending');
    await waitFor(() => expect(within(tourRegion()).getByText(/Assessed with no signal \(Major · on this device .*\)\. Back online, waiting to sync\./)).toBeTruthy());
    expect(within(tourRegion()).queryByText(/synced when it came back/)).toBeNull();
    setSync('error');
    await waitFor(() => expect(within(tourRegion()).getByText(/Back online, but the sync was rejected\./)).toBeTruthy());
    setSync('synced');
    await waitFor(() => expect(within(tourRegion()).getByText(/Assessed with no signal \(Major · on this device .*\), synced when it came back\./)).toBeTruthy());
  });

  it('minimizes to one row and expands again, keeping progress', async () => {
    await setup('available');
    await assessTyped('Water in the basement only.');
    fireEvent.click(within(tourRegion()).getByRole('button', { name: 'Minimize the tour' }));
    const min = tourRegion();
    expect(within(min).getByText('Step 2 of 4: Lose the signal')).toBeTruthy();
    expect(within(min).queryByRole('button', { name: 'Go offline' })).toBeNull();
    fireEvent.click(within(min).getByRole('button', { name: /Quick tour/ }));
    expect(within(tourRegion()).getByRole('button', { name: 'Go offline' })).toBeTruthy();
  });

  it('a step done out of order still leaves the step at hand named by its own number', async () => {
    await setup('available');
    await assessTyped('Water in the basement only.');
    updateFacts(onSitrepDone);
    fireEvent.click(within(tourRegion()).getByRole('button', { name: 'Minimize the tour' }));
    const min = tourRegion();
    expect(within(min).getByText('Step 2 of 4: Lose the signal')).toBeTruthy();
    // The ring shows steps done as an arc (no count inside it to read against "Step 2 of 4").
    expect(min.querySelector('.tour__ring')?.getAttribute('data-done')).toBe('2');
    expect(within(min).queryByText('2/4')).toBeNull();
  });

  it('on a browser without built-in AI: says so, keeps photos on the device unless asked, then shrinks to a reminder', async () => {
    const { c } = await setup('unsupported');
    expect(within(tourRegion()).getByText(/No built-in AI in this browser/)).toBeTruthy();
    expect(within(tourRegion()).getByText(/Chrome 148 or later/)).toBeTruthy();
    expect(within(tourRegion()).getByText(/Lantern asks before any photo leaves/)).toBeTruthy();
    expect(within(tourRegion()).getAllByText(/asks before/)).toHaveLength(1);
    // A phone gets this state: there CSS shows the short line instead, since the lead has just said
    // Gemini Nano runs in desktop Chrome. Both are in the page; each width shows one.
    expect(tourRegion().querySelector('p > .tour__detail-long')?.textContent).toMatch(/^Open Lantern in Chrome 148 or later/);
    expect(tourRegion().querySelector('p > .tour__detail-short')?.textContent).toBe('Cloud path, photos with your OK.');
    // Its title too (run 15): "No built-in AI here" on a phone.
    expect(tourRegion().querySelector('strong > .tour__detail-long')?.textContent).toBe('No built-in AI in this browser');
    expect(tourRegion().querySelector('strong > .tour__detail-short')?.textContent).toBe('No built-in AI here');
    // On a phone the step's name joins the count line (the h3 stays for screen readers).
    expect(tourRegion().querySelector('.tour__count')?.textContent).toBe('Step 1 of 4: Assess a home');
    expect(tourRegion().querySelector('.tour__count-step')?.getAttribute('aria-hidden')).toBe('true');

    const done = c.actions.assess({ note: 'Roof partly gone', area: 'Oak Ave', photos: [photo] });
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /Keep on device/ }));
    await done;
    const t = tourRegion();
    await waitFor(() => expect(within(t).getByText('Saved on this device, not assessed yet.')).toBeTruthy());
    expect(within(t).getByText(/Cloud path, photos with your OK./)).toBeTruthy();
    expect(within(t).queryByText(/Chrome 148 or later/)).toBeNull();
    expect(t.querySelector('p > .tour__detail-short')).toBeNull(); // the reminder is short at every width
    expect(t.querySelector('strong > .tour__detail-short')?.textContent).toBe('No built-in AI here');
  });

  it.each([
    ['allow', "your team's policy sends photos to the cloud without asking", 'la política de su equipo envía las fotos a la nube sin preguntar'],
    ['never', "your team's policy keeps photos on this device", 'la política de su equipo mantiene las fotos en este dispositivo'],
  ] as const)("under the team's %s policy, no line says Lantern asks before a photo leaves, in either language", async (cloudPhotoPolicy, en, es) => {
    for (const device of ['unsupported', 'downloadable'] as const) {
      document.body.innerHTML = '';
      restartTour();
      setUiLang('en');
      const { c } = await setup(device);
      const p = c.state.policy.value;
      c.actions.setPolicy({ ...p, policy: { ...p.policy, cloudPhotoPolicy } });
      await waitFor(() => expect(tourRegion().textContent).toContain(en));
      if (device === 'unsupported') {
        expect(tourRegion().querySelector('p > .tour__detail-long')?.textContent).toBe(`Open Lantern in Chrome 148 or later on a desktop to run Gemini Nano on-device. Here you will see the cloud path, and ${en}.`);
        expect(tourRegion().querySelector('p > .tour__detail-short')?.textContent).toBe(`Cloud path; ${en}.`);
      } else expect(tourRegion().textContent).toContain(`You can start now: until it is ready, ${en}.`);
      // Field's line on which devices run Gemini Nano, under the tour.
      expect(document.querySelector('.hero__device')?.textContent).toContain(`On a phone, Lantern uses the cloud, and ${en}.`);
      expect(document.body.textContent).not.toMatch(/asks before|photos with your OK/);
      setUiLang('es');
      await waitFor(() => expect(screen.getByRole('region', { name: 'Recorrido rápido' }).textContent).toContain(es));
      expect(document.body.textContent).not.toMatch(/pregunta antes|solo con su permiso/);
      setUiLang('en');
      // The ledger claims no consent when nobody was asked.
      location.hash = '#hybrid';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      const ledger = await screen.findByText(/photos sent to the cloud/);
      if (cloudPhotoPolicy === 'allow') expect(ledger.textContent).toBe('photos sent to the cloud');
      else expect(ledger.textContent).toBe('photos sent to the cloud (with consent)');
      // The session's own photo choice says the team's policy wins over it, and is read with it.
      expect(document.getElementById('consent-rule')?.textContent).toBe(`For now ${en}, so this choice doesn't apply.`);
      expect(document.querySelector('[aria-describedby="consent-rule"]')?.getAttribute('aria-label')).toBe('Photo consent');
      setUiLang('es');
      await waitFor(() => expect(document.getElementById('consent-rule')?.textContent).toBe(`Por ahora ${es}, así que esta elección no se aplica.`));
      setUiLang('en');
      // Back to the default (Remote Config updates live): the session's choice applies again, no note.
      c.actions.setPolicy({ ...p, policy: { ...p.policy, cloudPhotoPolicy: 'ask' } });
      await waitFor(() => expect(document.getElementById('consent-rule')).toBeNull());
      expect(document.querySelector('[aria-describedby]')?.getAttribute('aria-label')).not.toBe('Photo consent');
      history.replaceState(null, '', '#field');
    }
  });

  it("under Hybrid AI's route override, the tour and the device card say where triage goes, in either language", async () => {
    const deviceLine = () => document.querySelector('#device .device__status .muted')?.textContent;
    const hybrid = async () => {
      location.hash = '#hybrid';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await screen.findByText(/photos sent to the cloud/);
    };
    const field = () => {
      location.hash = '#field';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    };
    // Gemini Nano ready, Cloud forced: no "Look for On this device", and the device card doesn't say triage runs here.
    {
      const { c } = await setup('available');
      c.actions.setOverride('cloud');
      await waitFor(() => expect(tourRegion().textContent).toContain('Assess an example note and photo. The result says where it ran and why it ranks.'));
      expect(document.body.textContent).not.toContain('Look for On this device');
      await hybrid();
      expect(deviceLine()).toBe('Gemini Nano is ready. Live extraction runs on this device, even offline; photo triage takes the route shown in Routing right now.');
      setUiLang('es');
      await waitFor(() => expect(deviceLine()).toBe('Gemini Nano está listo. La extracción en vivo corre en este dispositivo, incluso sin conexión; la evaluación de fotos toma la ruta que indica Ruta en este momento.'));
      setUiLang('en');
      // Back to Auto: both say it runs here again.
      c.actions.setOverride('auto');
      await waitFor(() => expect(deviceLine()).toBe('Gemini Nano is ready. Triage and live extraction run on this device, even offline.'));
      field();
      await waitFor(() => expect(tourRegion().textContent).toContain('Look for On this device, 0 B sent and why it ranks.'));
      // A cloud-only triage policy from Remote Config, no override: the same lines, from the same plan.
      const p = c.state.policy.value;
      c.actions.setPolicy({ ...p, policy: { ...p.policy, triageMode: 'only_in_cloud' } });
      await waitFor(() => expect(tourRegion().textContent).not.toContain('Look for On this device'));
      await hybrid();
      expect(deviceLine()).toBe('Gemini Nano is ready. Live extraction runs on this device, even offline; photo triage takes the route shown in Routing right now.');
      c.actions.setPolicy(p);
      field();
    }
    // No built-in AI, On-device forced: no cloud path anywhere.
    document.body.innerHTML = '';
    restartTour();
    {
      const { c } = await setup('unsupported');
      c.actions.setOverride('device');
      const kept = 'The route override keeps AI on this device, so reports are saved until Gemini Nano or a team laptop can assess them.';
      await waitFor(() => expect(tourRegion().querySelector('p > .tour__detail-long')?.textContent).toBe(`Open Lantern in Chrome 148 or later on a desktop to run Gemini Nano on-device. ${kept}`));
      expect(tourRegion().querySelector('p > .tour__detail-short')?.textContent).toBe('On-device only (route override): reports are saved for later.');
      expect(tourRegion().textContent).not.toMatch(/cloud path|Cloud path/);
      setUiLang('es');
      const recorrido = () => screen.getByRole('region', { name: 'Recorrido rápido' });
      await waitFor(() => expect(recorrido().querySelector('p > .tour__detail-short')?.textContent).toBe('Solo en el dispositivo (Forzar ruta): los informes se guardan para después.'));
      expect(recorrido().textContent).not.toMatch(/ruta por la nube/i);
      setUiLang('en');
      await hybrid();
      expect(deviceLine()).toBe('The route override keeps AI on this device, so nothing runs until Gemini Nano is ready here; reports are saved.');
      c.actions.setOverride('cloud');
      await waitFor(() => expect(deviceLine()).toBe('Use desktop Chrome 148 or later for on-device AI; everything else still works via the cloud.'));
      field();
    }
  });

  it("each step's line follows the plan: the Cloud override offline, a situation report with no way to run, Gemini Nano writing it, and the session's own photo choice", async () => {
    const at = async (facts: Partial<typeof NO_FACTS>, hash: '#field' | '#command') => {
      setTour({ v: 1, view: 'open', facts: { ...NO_FACTS, ...facts } });
      location.hash = hash;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await waitFor(() => expect(document.querySelector('.tour__now p')).toBeTruthy());
      return () => document.querySelector('.tour__now p')?.textContent;
    };
    {
      const { c } = await setup('available');
      // Step 2 offline, Cloud forced: it is saved, not run here.
      c.actions.setOverride('cloud');
      await c.actions.setSimulatedOffline(true);
      let body = await at({ assessed: true }, '#field');
      await waitFor(() => expect(body()).toBe('No signal now. Use another example and assess it: Lantern saves it on this device and assesses it when it can.'));
      c.actions.setOverride('auto');
      await waitFor(() => expect(body()).toBe('No signal now. Use another example and assess it: it still runs, on this device.'));
      // Step 3 offline: Gemini Nano writes it here under Auto; under Cloud forced nothing can.
      body = await at({ assessed: true, offlineAssessed: true, backOnline: true }, '#command');
      await waitFor(() => expect(body()).toBe('Press Generate. You are offline, so Gemini Nano writes it on this device instead.'));
      c.actions.setOverride('cloud');
      await waitFor(() => expect(body()).toBe("The situation report can't be written right now: its card says why."));
      // Step 3 from Field with On-device forced: Gemini Nano writes it, not the cloud.
      c.actions.setOverride('device');
      await c.actions.setSimulatedOffline(false);
      body = await at({ assessed: true, offlineAssessed: true, backOnline: true }, '#field');
      await waitFor(() => expect(body()).toMatch(/^Your reports join the team's in one priority queue\. Gemini Nano writes the situation report on this device, from de-identified lines only\./));
      c.actions.setOverride('auto');
      await waitFor(() => expect(body()).toMatch(/Gemini in the cloud writes the situation report/));
    }
    document.body.innerHTML = '';
    restartTour();
    history.replaceState(null, '', '#field');
    {
      // No built-in AI, offline at step 3: no Gemini Nano to write it, so no "press Generate".
      const { c } = await setup('unsupported');
      await c.actions.setSimulatedOffline(true);
      const body = await at({ assessed: true, offlineAssessed: true, backOnline: true }, '#command');
      await waitFor(() => expect(body()).toBe("The situation report can't be written right now: its card says why."));
      await c.actions.setSimulatedOffline(false);
      // The session's own photo choice (Hybrid AI, or the dialog's Allow for this session), in both languages.
      await at({ assessed: true }, '#field');
      const short = () => tourRegion().querySelector('.tour__device p')?.textContent;
      c.actions.setSessionConsent('granted');
      await waitFor(() => expect(short()).toContain('Cloud path; photos go to the cloud without asking this session, as you chose.'));
      c.actions.setSessionConsent('denied');
      await waitFor(() => expect(short()).toContain('Cloud path; photos stay on this device this session, as you chose.'));
      setUiLang('es');
      await waitFor(() => expect(screen.getByRole('region', { name: 'Recorrido rápido' }).textContent).toContain('Ruta por la nube; las fotos se quedan en este dispositivo en esta sesión, como usted eligió.'));
      setUiLang('en');
      c.actions.setSessionConsent('unknown');
      await waitFor(() => expect(short()).toContain('Cloud path, photos with your OK.'));
    }
  });

  it('a photo sent with consent is reported as such', async () => {
    const { c } = await setup('unsupported');
    const done = c.actions.assess({ note: 'Roof partly gone', area: '', photos: [photo] });
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /Send photo once/ }));
    await done;
    await waitFor(() => expect(within(tourRegion()).getByText(/Assessed as Major · in the cloud, with your OK · .* · 2\.0 KB sent/)).toBeTruthy());
  });

  it('offers the Gemini Nano download right in the tour when Chrome has the model but not downloaded', async () => {
    const { engine } = await setup('downloadable');
    const t = tourRegion();
    expect(within(t).getByText(/Gemini Nano is built into this Chrome but not downloaded yet/)).toBeTruthy();
    // The consent promise once: in the setup panel, not again in step 1's text.
    expect(within(t).getAllByText(/asks before a photo goes to the cloud/)).toHaveLength(1);
    expect(within(t).getByText('Assess an example note and photo. The result says where it ran and why it ranks.')).toBeTruthy();
    fireEvent.click(within(t).getByRole('button', { name: 'Download Gemini Nano' }));
    await waitFor(() => expect(within(tourRegion()).getByText('Gemini Nano on this device')).toBeTruthy());
    expect(engine.downloads).toBe(1);
    expect(within(tourRegion()).queryByRole('button', { name: 'Download Gemini Nano' })).toBeNull();
  });

  it('speaks Spanish with the rest of the interface', async () => {
    await setup('available');
    setUiLang('es');
    const t = await screen.findByRole('region', { name: 'Recorrido rápido' });
    expect(within(t).getByText('Paso 1 de 4')).toBeTruthy();
    expect(within(t).getByRole('button', { name: 'Evaluar un ejemplo' })).toBeTruthy();
    expect(within(t).getByText('Evalúe una casa', { selector: 'h3' })).toBeTruthy();
  });
});

describe('first screen', () => {
  it("says where the AI runs once: the pitch card leaves its two halves to the tour's lead, then shows them when the tour steps aside", async () => {
    await setup('available');
    // The lead is the hybrid split: what stays on the device (0 B sent), then what the cloud gets and why.
    const lanes = within(tourRegion()).getByRole('list', { name: 'What stays on the device, and what goes to the cloud' });
    const [device, cloud] = within(lanes).getAllByRole('listitem');
    expect(device.querySelector('strong')?.textContent).toBe('On the device · 0 B sent');
    expect(device.querySelector('.tour__wide')?.textContent).toBe(' Gemini Nano (in desktop Chrome) reads the photo and the note, even with no signal.');
    expect(device.querySelector('.tour__narrow')?.textContent).toBe(': Gemini Nano (in desktop Chrome), even with no signal.');
    expect(cloud.querySelector('strong')?.textContent).toBe('To the cloud · de-identified lines');
    expect(cloud.querySelector('.tour__wide')?.textContent).toBe(
      " Gemini in the cloud reads every team's lines and writes the coordinator's big picture, which no single device has. Photos go only with a yes.",
    );
    expect(cloud.querySelector('.tour__narrow')?.textContent).toBe(": the coordinator's big picture; photos need a yes.");
    expect(tourRegion().querySelector('.tour__what .tour__wide')?.textContent).toBe('With Lantern, someone trapped where there’s no signal is Critical on the team’s list the moment the signal returns. About two minutes.');
    // An empty incident: the phone's line offers the sample queue (run 47).
    expect(tourRegion().querySelector('.tour__what .tour__narrow')?.textContent).toBe('Who to reach first: see a sample queue');
    expect(screen.queryByRole('list', { name: 'Where the AI runs' })).toBeNull();

    fireEvent.click(within(tourRegion()).getByRole('button', { name: 'Minimize the tour' }));
    const split = await screen.findByRole('list', { name: 'Where the AI runs' });
    expect(within(split).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Gemini Nano on the device reads the photos and the note, even with no signal.',
      "Gemini in the cloud writes the team's situation report from de-identified reports.",
    ]);
  });

  it("leads with the outcome on the first look, live: the report the team's queue ranks first, beside the two lanes (run 46)", async () => {
    const { repo } = await setup('available');
    const mk = (id: string, createdAt: number, area: string, damageLevel: string, needs: string[], sample?: true): Report => ({
      id,
      incidentId: 'incident01',
      authorUid: 'user-2',
      createdAt,
      updatedAt: createdAt,
      area,
      noteRedacted: 'Water inside.',
      photoCount: 0,
      ai: { status: 'done', source: 'on_device', ms: 900, reason: '' },
      triage: { ...JSON.parse(TRIAGE), damageLevel, needs, hazards: [] },
      ...(sample && { sample }),
    });
    await repo.saveReport(mk('a1', 2, 'Elm Street', 'major', ['power_dependent_medical']));
    await repo.saveReport(mk('a2', 1, 'Oak Avenue', 'destroyed', ['trapped']));
    // Command's order (Oak Avenue is R01), in words and its tier chip; the street only, as the queue shows it.
    const first = await waitFor(() => tourRegion().querySelector('.tour__first')!);
    expect(first.textContent).toBe('First in the queue now: critical Oak Avenue · someone trapped');
    expect(first.querySelector('.tier.tier--critical')?.textContent).toBe('critical');
    // A phone's one line: the answer in place of the line on who it's for (the street can give way, CSS).
    expect(tourRegion().querySelector('.tour__what .tour__first-line')?.textContent).toBe('Who to reach first: critical Oak Avenue');
    // The two lanes are still the lead's body.
    expect(within(tourRegion()).getByRole('list', { name: 'What stays on the device, and what goes to the cloud' })).toBeTruthy();

    setUiLang('es');
    const esTour = () => screen.getByRole('region', { name: 'Recorrido rápido' });
    await waitFor(() => expect(esTour().querySelector('.tour__first')?.textContent).toBe('Primero en la cola ahora: crítico Oak Avenue · persona atrapada'));
    expect(esTour().querySelector('.tour__first-line')?.textContent).toBe('A quién atender primero: crítico Oak Avenue');
    setUiLang('en');

    // A practice report on top says so.
    await repo.saveReport(mk('s1', 3, 'Birch Lane', 'destroyed', ['trapped', 'medical'], true));
    await waitFor(() => expect(tourRegion().querySelector('.tour__first')?.textContent).toBe('First in the queue now: critical Birch Lane · someone trapped · Sample'));
  });

  it('on an empty incident (a first visit to the hosted app), the first look offers the sample queue: one tap, marked Sample, never uploaded (run 47)', async () => {
    const { c, repo } = await setup('available');
    const offerWide = () => within(tourRegion()).queryByRole('button', { name: 'See who to reach first, with sample reports' });
    expect(offerWide()).toBeTruthy();
    expect(tourRegion().querySelector('.tour__what .tour__first-line')?.textContent).toBe('Who to reach first: see a sample queue');
    // The two lanes are still the lead's body.
    expect(within(tourRegion()).getByRole('list', { name: 'What stays on the device, and what goes to the cloud' })).toBeTruthy();
    setUiLang('es');
    const esTour = () => screen.getByRole('region', { name: 'Recorrido rápido' });
    await waitFor(() => expect(within(esTour()).getByRole('button', { name: 'Vea a quién atender primero, con informes de muestra' })).toBeTruthy());
    expect(esTour().querySelector('.tour__first-line')?.textContent).toBe('A quién atender primero: ver una cola de muestra');
    setUiLang('en');

    fireEvent.click(await waitFor(() => offerWide()!));
    // The queue's top report, as Command ranks the practice reports, marked Sample; the line takes focus.
    await waitFor(() => expect(tourRegion().querySelector('.tour__first')?.textContent).toBe('First in the queue now: critical Oak Avenue · someone trapped · Sample'));
    expect(tourRegion().querySelector('.tour__what .tour__first-line')?.textContent).toBe('First (sample): critical Oak Avenue');
    await waitFor(() => expect(document.activeElement).toBe(tourRegion().querySelector('.tour__top')));
    expect(c.state.practiceCount.value).toBe(9);
    expect(screen.getByText('Added 9 practice reports from two fictional teams. They stay in this browser.')).toBeTruthy();
    // Nothing practice-related reaches the incident's store.
    expect(repo.reports.size).toBe(0);
    expect(offerWide()).toBeNull();

    // Removed again (Command's *Remove them*): the offer comes back.
    c.actions.removePracticeReports();
    await waitFor(() => expect(offerWide()).toBeTruthy());
  });

  it("doesn't offer the sample queue once another team has reported, even before anything is ranked (Command's own gate)", async () => {
    const { repo } = await setup('available');
    await repo.saveReport({
      id: 't1',
      incidentId: 'incident01',
      authorUid: 'user-2',
      createdAt: 1,
      updatedAt: 1,
      area: 'Elm Street',
      noteRedacted: 'Water inside.',
      photoCount: 0,
      ai: { status: 'awaiting', reason: '' },
    });
    await waitFor(() => expect(tourRegion().querySelector('.tour__what .tour__narrow')?.textContent).toBe('Who to reach first, after a disaster.'));
    expect(within(tourRegion()).queryByRole('button', { name: /sample/ })).toBeNull();
    expect(tourRegion().querySelector('.tour__first')).toBeNull();
  });

  it.each(['available', 'downloadable', 'unavailable', 'unsupported'] as const)(
    'the pitch card names the devices that run Gemini Nano (one fact, the same on a %s device; the pill says this one)',
    async (device) => {
      await setup(device);
      const card = document.getElementById('hero')!;
      expect(card.querySelector('.hero__device')?.textContent).toBe(
        'Gemini Nano runs in desktop Chrome, on a laptop or a Windows tablet. On a phone, Lantern uses the cloud and asks before a photo leaves.',
      );
      // Not the device's status: the header and the tour carry that.
      expect(card.textContent).not.toMatch(/ready on this device|Otherwise it uses/);
    },
  );
});
