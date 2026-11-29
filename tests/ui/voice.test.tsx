import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import type { Report } from '../../src/data/model';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { loadUiSdk } from '../../src/ui/sdk/load';
import { setTourView } from '../../src/ui/tourState';
import { appendSpoken, voicePacks } from '../../src/ui/voice';

/** Chrome's SpeechRecognition with its on-device mode: what Lantern asks of it, and words to hear. */
class FakeRecognition extends EventTarget {
  static instances: FakeRecognition[] = [];
  static packs: Record<string, string> = {};
  static installs: { langs: string[]; processLocally: boolean }[] = [];
  static async available(o: { langs: string[]; processLocally: boolean }) {
    return o.processLocally ? (FakeRecognition.packs[o.langs[0]] ?? 'unavailable') : 'available';
  }
  static async install(o: { langs: string[]; processLocally: boolean }) {
    FakeRecognition.installs.push(o);
    for (const l of o.langs) FakeRecognition.packs[l] = 'available';
    return true;
  }
  declare processLocally: boolean;
  lang = '';
  continuous = false;
  interimResults = false;
  state: 'new' | 'listening' | 'stopped' | 'aborted' = 'new';
  track?: FakeTrack;
  constructor() {
    super();
    FakeRecognition.instances.push(this);
  }
  start(track?: FakeTrack) {
    this.track = track;
    this.state = 'listening';
  }
  /** Chrome sends what it heard before it ends. */
  stop() {
    this.state = 'stopped';
    this.hear('and the last words', true);
    this.dispatchEvent(new Event('end'));
  }
  abort() {
    this.state = 'aborted';
    this.dispatchEvent(Object.assign(new Event('error'), { error: 'aborted' }));
    this.dispatchEvent(new Event('end'));
  }
  hear(text: string, isFinal: boolean) {
    const result = Object.assign([{ transcript: text }], { isFinal });
    this.dispatchEvent(Object.assign(new Event('result'), { resultIndex: 0, results: [result] }));
  }
  fail(error: string) {
    this.dispatchEvent(Object.assign(new Event('error'), { error }));
    this.dispatchEvent(new Event('end'));
  }
}
(FakeRecognition.prototype as { processLocally?: boolean }).processLocally = false;

/** The microphone, from getUserMedia; `refuse` answers the permission prompt with a no. */
class FakeTrack {
  stopped = false;
  stop() {
    this.stopped = true;
  }
}
const mic = { tracks: [] as FakeTrack[], refuse: false };
const brand = (name: string) => Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { brands: [{ brand: name, version: '158' }] } });
Object.defineProperty(navigator, 'mediaDevices', {
  configurable: true,
  value: {
    async getUserMedia() {
      if (mic.refuse) throw new DOMException('Permission denied', 'NotAllowedError');
      const t = new FakeTrack();
      mic.tracks.push(t);
      return { getAudioTracks: () => [t], getTracks: () => [t] };
    },
  },
});

const g = globalThis as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
const last = () => FakeRecognition.instances[FakeRecognition.instances.length - 1];
const note = () => screen.getByPlaceholderText(/Water about 2 ft/) as HTMLTextAreaElement;
const speak = () => screen.getByRole('button', { name: 'Speak' });
async function startSpeaking() {
  fireEvent.click(await screen.findByRole('button', { name: 'Speak' }));
  await waitFor(() => expect(last()?.state).toBe('listening'));
  return last();
}

async function open() {
  const engine: InferenceEngine = {
    async deviceAvailability() {
      return 'available';
    },
    async initializeDevice() {},
    async generate(req) {
      if (req.task === 'extract') return { text: JSON.stringify({ occupants: 1, needs: [], hazards: [], personalNames: [] }), source: 'on_device', cloudBytes: 0 };
      return {
        text: JSON.stringify({
          damageLevel: 'major',
          structureType: 'single_family',
          hazards: ['standing_water'],
          needs: [],
          waterLineInches: 24,
          occupants: 1,
          summary: 'Flooded home.',
          confidence: 'high',
          personalNames: [],
        }),
        source: 'on_device',
        cloudBytes: 0,
      };
    },
  };
  const repo = new MemoryRepo();
  const reports: { now: Report[] } = { now: [] };
  let n = 0;
  const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), newId: () => `id${++n}abcdef` });
  c.actions.setOnline(false);
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'user-1' });
  repo.watchReports('incident01', (r) => {
    reports.now = r;
    c.actions.setReports(r);
  });
  setTourView('hidden');
  const view = render(
    <ControllerContext.Provider value={c}>
      <App appCheck="Debug token (local)" projectId="demo-lantern" shareUrl="http://x/?incident=incident01" onNewIncident={() => {}} onJoinIncident={() => {}} />
    </ControllerContext.Provider>,
  );
  return { c, reports, view };
}

beforeAll(async () => {
  expect(await loadUiSdk()).toBe(true);
});

beforeEach(() => {
  FakeRecognition.instances = [];
  FakeRecognition.installs = [];
  mic.tracks = [];
  mic.refuse = false;
  brand('Google Chrome');
  FakeRecognition.packs = { 'en-US': 'available', 'es-US': 'available' };
  voicePacks.value = {};
  g.SpeechRecognition = FakeRecognition;
});

afterEach(() => {
  cleanup();
  delete g.SpeechRecognition;
  delete g.webkitSpeechRecognition;
});

describe('Voice notes: speech to text on the device, with no signal', () => {
  it('Speak listens on the device only, in the note language, and adds what it hears after what was typed', async () => {
    await open();
    fireEvent.input(note(), { target: { value: 'Water in the basement.' } });
    const r = await startSpeaking();
    expect(r).toMatchObject({ processLocally: true, lang: 'en-US', continuous: true, interimResults: true });
    expect(r.track).toBe(mic.tracks[0]);
    await waitFor(() => expect(speak().getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByText(/Listening on this device: no audio is sent or saved/)).toBeTruthy();

    r.hear('spoke with', false);
    await waitFor(() => expect(screen.getByText(/spoke with/, { selector: '.voice-line__heard' })).toBeTruthy());
    expect(note().value).toBe('Water in the basement.');

    r.hear('spoke with the owner, gas smell by the meter', true);
    await waitFor(() => expect(note().value).toBe('Water in the basement. Spoke with the owner, gas smell by the meter'));

    fireEvent.click(speak());
    await waitFor(() => expect(speak().getAttribute('aria-pressed')).toBe('false'));
    expect(r.state).toBe('stopped');
    expect(mic.tracks[0].stopped).toBe(true);
    expect(note().value).toBe('Water in the basement. Spoke with the owner, gas smell by the meter and the last words');
  });

  it('an AI agent can’t turn the microphone on alone: Speak needs a person', async () => {
    const { startAgent } = await import('../../src/ui/sdk/ui-sdk-agent');
    const agent = startAgent({ allow: (step) => !step.confirm });
    await open();
    await screen.findByRole('button', { name: 'Speak' });
    const entry = agent.snapshot().find((e) => e.label === 'Speak');
    expect(entry?.confirm).toMatch(/microphone/);
    const r = await agent.act({ steps: [{ ref: 'Speak', action: 'press' }] });
    expect(r.ok).toBe(false);
    expect(FakeRecognition.instances).toHaveLength(0);
  });

  it('works with no signal: the app is offline and Speak still listens', async () => {
    const { c } = await open();
    expect(c.state.online.value).toBe(false);
    expect((await startSpeaking()).processLocally).toBe(true);
  });

  it('Assess while listening stops first, then sends the report with the last words in it', async () => {
    const { reports } = await open();
    (await startSpeaking()).hear('two feet of water inside', true);
    await waitFor(() => expect(note().value).toBe('Two feet of water inside'));
    fireEvent.click(screen.getByRole('button', { name: /Assess damage/ }));
    await waitFor(() => expect(reports.now[0]?.ai.status).toBe('done'), { timeout: 5000 });
    expect(last().state).toBe('stopped');
    expect(mic.tracks[0].stopped).toBe(true);
    expect(reports.now[0].noteRedacted).toBe('Two feet of water inside and the last words');
  });

  it('switching the note language ends listening; Speak then listens in Spanish', async () => {
    await open();
    const en = await startSpeaking();
    fireEvent.click(screen.getByRole('radio', { name: 'Español' }));
    await waitFor(() => expect(en.state).toBe('aborted'));
    expect(mic.tracks[0].stopped).toBe(true);
    expect(await startSpeaking()).toMatchObject({ lang: 'es-US', processLocally: true });
  });

  it('a blocked microphone says so, and the button is not left pressed', async () => {
    mic.refuse = true;
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Speak' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/microphone is blocked/);
    await waitFor(() => expect(speak().getAttribute('aria-pressed')).toBe('false'));
    expect(FakeRecognition.instances.every((r) => r.state === 'new')).toBe(true);
  });

  it('hearing nothing says so, lets the mic go, and Speak can start again', async () => {
    await open();
    (await startSpeaking()).fail('no-speech');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Didn’t catch anything/);
    await waitFor(() => expect(speak().getAttribute('aria-pressed')).toBe('false'));
    expect(mic.tracks[0].stopped).toBe(true);
    await startSpeaking();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('leaving the Field view stops listening', async () => {
    const { view } = await open();
    const r = await startSpeaking();
    view.unmount();
    expect(r.state).toBe('aborted');
    expect(mic.tracks[0].stopped).toBe(true);
  });

  it('with no speech pack yet: Get voice notes downloads it for the on-device mode, then Speak appears', async () => {
    FakeRecognition.packs['en-US'] = 'downloadable';
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Get voice notes' }));
    await screen.findByRole('button', { name: 'Speak' });
    expect(FakeRecognition.installs).toEqual([{ langs: ['en-US'], processLocally: true }]);
  });

  it('Ready for the field offers the speech packs for both note languages, then says voice notes work with no signal', async () => {
    FakeRecognition.packs = { 'en-US': 'downloadable', 'es-US': 'downloadable' };
    await open();
    await screen.findByText(/speech pack \(English and Spanish\)/);
    const kit = screen.getByText('Get voice notes', { selector: 'strong' });
    fireEvent.click(within(kit.closest('li')!).getByRole('button', { name: 'Download' }));
    await screen.findByText('Voice notes work with no signal');
    expect(FakeRecognition.installs).toEqual([{ langs: ['en-US', 'es-US'], processLocally: true }]);
    expect(screen.getByText(/Press Speak by the note \(English and Spanish\)/)).toBeTruthy();
  });

  it('no button where Chrome can’t recognize on the device, and never the cloud recognizer', async () => {
    delete g.SpeechRecognition;
    g.webkitSpeechRecognition = FakeRecognition;
    await open();
    await screen.findByPlaceholderText(/Water about 2 ft/);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: /Speak|Get voice notes/ })).toBeNull();
    expect(FakeRecognition.instances).toHaveLength(0);
  });

  it('only Google Chrome is asked: plain Chromium crashes the tab on the on-device question', async () => {
    let asked = 0;
    const available = FakeRecognition.available;
    FakeRecognition.available = async (o) => (asked++, available(o));
    try {
      brand('Chromium');
      await open();
      await screen.findByPlaceholderText(/Water about 2 ft/);
      await new Promise((r) => setTimeout(r, 20));
      expect(asked).toBe(0);
      expect(screen.queryByRole('button', { name: /Speak|Get voice notes/ })).toBeNull();
    } finally {
      FakeRecognition.available = available;
    }
  });

  it('a language Chrome can’t do on the device gets no button', async () => {
    FakeRecognition.packs['en-US'] = 'unavailable';
    await open();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: /Speak|Get voice notes/ })).toBeNull();
  });
});

describe('appendSpoken', () => {
  it('starts a sentence with a capital, joins with one space, and keeps what was typed', () => {
    expect(appendSpoken('', 'water in the basement')).toBe('Water in the basement');
    expect(appendSpoken('Water in the basement.', 'gas smell')).toBe('Water in the basement. Gas smell');
    expect(appendSpoken('Water in the', 'basement')).toBe('Water in the basement');
    expect(appendSpoken('Roof gone  ', '  ')).toBe('Roof gone  ');
  });
});
