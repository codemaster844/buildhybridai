import { describe, expect, it, vi } from 'vitest';
import { createController } from '../../src/app/controller';
import { deviceProbeOptions, probeDevice, textLanguages } from '../../src/ai/device';
import type { EngineRequest, InferenceEngine } from '../../src/ai/engine';
import { hybridParamsFor } from '../../src/ai/firebaseEngine';
import { EXTRACT, SECOND_OPINION, TRIAGE } from '../../src/ai/tasks';
import type { DeviceAvailability, NoteLanguage } from '../../src/ai/types';
import { MemoryEvidenceStore, type StoredPhoto } from '../../src/data/photos';
import { redact } from '../../src/data/redact';
import { MemoryRepo } from '../../src/data/repoCore';
import { urgencyScore } from '../../src/data/stats';
import { SAMPLE_NOTES_ES, scriptedRespond } from '../../src/demo/scripted';

/**
 * Spanish field notes. Gemini Nano takes Spanish input in current Chrome, but whether a device can
 * is only known by asking LanguageModel.availability() with the same createOptions the request
 * will use (that is exactly what Firebase AI Logic does to choose on-device vs cloud). So the
 * device probe and every request must declare the same languages, or a photo could silently go to
 * the cloud. Output stays English for the coordinator.
 */

describe('declared languages', () => {
  it('requests declare English, plus Spanish only for Spanish notes; output is always English', () => {
    for (const spec of [TRIAGE, SECOND_OPINION, EXTRACT]) {
      for (const lang of ['en', 'es'] as NoteLanguage[]) {
        const p = hybridParamsFor({ task: spec.kind, mode: 'prefer_on_device', system: spec.system, schema: spec.schema, cloudModel: 'gemini-3.5-flash-lite', inputLanguage: lang });
        const opts = p.onDeviceParams!.createOptions!;
        const text = opts.expectedInputs!.find((i) => i.type === 'text');
        expect(text?.languages).toEqual(lang === 'es' ? ['en', 'es'] : ['en']);
        expect(opts.expectedOutputs).toEqual([{ type: 'text', languages: ['en'] }]);
      }
    }
    // Default (no inputLanguage) is exactly the English configuration the app shipped with.
    const plain = hybridParamsFor({ task: 'triage', mode: 'prefer_on_device', system: TRIAGE.system, schema: TRIAGE.schema, cloudModel: 'm' });
    expect(plain.onDeviceParams!.createOptions!.expectedInputs).toEqual([{ type: 'text', languages: ['en'] }, { type: 'image' }]);
    expect(plain.inCloudParams).toMatchObject({ systemInstruction: TRIAGE.system, generationConfig: { responseJsonSchema: TRIAGE.schema } });
    // Run 112: a Spanish note's cloud side alone asks for the note in English; its device side is the English one's.
    for (const spec of [TRIAGE, SECOND_OPINION]) {
      const es = hybridParamsFor({ task: spec.kind, mode: 'prefer_on_device', system: spec.system, schema: spec.schema, cloud: spec.cloudEs, cloudModel: 'm', inputLanguage: 'es' });
      expect(JSON.stringify(es.onDeviceParams)).not.toContain('noteEnglish');
      expect(es.onDeviceParams!.createOptions!.initialPrompts).toEqual([{ role: 'system', content: [{ type: 'text', value: spec.system }] }]);
      expect(es.inCloudParams!.systemInstruction).toContain('- noteEnglish:');
      expect(JSON.stringify(es.inCloudParams!.generationConfig)).toContain('noteEnglish');
    }
  });

  it('the device probe asks about exactly what a photo request will declare', () => {
    for (const lang of ['en', 'es'] as NoteLanguage[]) {
      const triage = hybridParamsFor({ task: 'triage', mode: 'only_on_device', system: TRIAGE.system, schema: TRIAGE.schema, cloudModel: 'm', inputLanguage: lang });
      const probe = deviceProbeOptions(lang);
      expect(probe.expectedInputs).toEqual(triage.onDeviceParams!.createOptions!.expectedInputs);
      expect(probe.expectedOutputs).toEqual(triage.onDeviceParams!.createOptions!.expectedOutputs);
      expect(textLanguages(lang)).toContain('en'); // the system prompt itself is English
    }
  });

  it('probeDevice passes the Spanish options to LanguageModel.availability', async () => {
    const calls: unknown[] = [];
    const g = {
      LanguageModel: {
        availability: async (o: unknown) => {
          calls.push(o);
          return 'unavailable';
        },
      },
    };
    expect(await probeDevice(g, 'es')).toBe('unavailable');
    expect(calls[0]).toEqual(deviceProbeOptions('es'));
  });
});

describe('redaction of Spanish notes', () => {
  it('honorifics, accented names and "Name (age)"', () => {
    const r = redact('Doña Rosa (78) usa oxígeno. La Sra. Peña vive con Ángel Muñoz (9). Llamar al Sr. Ramírez.');
    expect(r.text).not.toMatch(/Rosa|Peña|Ángel|Muñoz|Ramírez/);
    expect(r.text).toContain('[person] (78) usa oxígeno');
    expect(r.counts.name).toBeGreaterThanOrEqual(4);
  });

  it('names found by the model, with accents, including each part', () => {
    const r = redact('José Álvarez dice que José no puede caminar.', ['José Álvarez']);
    expect(r.text).toBe('[person] dice que [person] no puede caminar.');
  });

  it('Spanish house numbers come after the street', () => {
    expect(redact('Calle Olmo 412, segundo piso').text).toBe('Calle Olmo #, segundo piso');
    expect(redact('en la Avenida del Parque n.º 18').text).toBe('en la Avenida del Parque n.º #');
    expect(redact('Camino Real 1200B').text).toBe('Camino Real #');
    // Not a street: numbers elsewhere stay.
    expect(redact('3 personas adentro, agua de 2 pies').text).toBe('3 personas adentro, agua de 2 pies');
  });

  it('leaves English redaction as it was', () => {
    expect(redact('Maria (78) at 412 Elm Street, call 732-555-0142').text).toBe('[person] (78) at # Elm Street, call [phone]');
    expect(redact("Don't go in; Mr. Smith is fine").text).toBe("Don't go in; [person] is fine");
  });
});

describe('scripted demo model reads Spanish notes and answers in English', () => {
  const triage = (note: string) => JSON.parse(scriptedRespond(TRIAGE.system, `Field note: ${note}\nArea: (not given)\nPhotos attached: 1\nReturn the JSON assessment.`));

  it('flood note', () => {
    const t = triage(SAMPLE_NOTES_ES.flood);
    expect(t).toMatchObject({ damageLevel: 'major', waterLineInches: 24, personalNames: ['Doña Rosa'] });
    // Run 112: English for the note only when the cloud side's rule asks (the device's prompt never does).
    expect(t.noteEnglish).toBeUndefined();
    const cloud = (note: string) => JSON.parse(scriptedRespond(TRIAGE.cloudEs!.system, `Field note: ${redact(note).text}\nArea: (not given)\nPhotos attached: 1\nReturn the JSON assessment.`));
    expect(cloud(SAMPLE_NOTES_ES.flood).noteEnglish).toBe('Water about 2 ft in the living room. [person] (78) uses an oxygen concentrator and there is no power. Gas smell by the meter.');
    // Every Spanish sample the demo can send has its English, whole; an edited note gets none (its row says why).
    const hurried = 'Doña Rosa (78) con oxigeno, huele a gas x el medidor asi q no entramos. cel d la hija 732-555-0142. agua ~2 pies en la sala (60cm?) sin luz desde 6am';
    for (const note of [hurried, SAMPLE_NOTES_ES.tree, SAMPLE_NOTES_ES.shingles]) expect(cloud(note).noteEnglish).toMatch(/^[A-Z[]/);
    expect(cloud(SAMPLE_NOTES_ES.flood.replace('78', '80')).noteEnglish).toBeUndefined();
    expect(cloud(SAMPLE_NOTES_ES.shingles.replace('dos ventanas', 'una ventana')).noteEnglish).toBeUndefined();
    expect(t.needs).toContain('power_dependent_medical');
    expect(t.hazards).toEqual(expect.arrayContaining(['gas_leak', 'standing_water']));
    expect(t.summary).toMatch(/^Major damage to a single-family home/);
  });

  it('tree and shingles notes', () => {
    const tree = triage(SAMPLE_NOTES_ES.tree);
    expect(tree).toMatchObject({ damageLevel: 'major', occupants: 3 });
    expect(tree.needs).toContain('mobility_assistance');
    expect(tree.hazards).toEqual(expect.arrayContaining(['downed_power_lines', 'debris']));
    const roof = triage(SAMPLE_NOTES_ES.shingles);
    expect(roof).toMatchObject({ damageLevel: 'minor', occupants: 4 });
  });
});

describe('controller: note language', () => {
  const photo: StoredPhoto = { blob: new Blob(['x'], { type: 'image/jpeg' }), base64: 'AAAA', mimeType: 'image/jpeg', width: 10, height: 10 };

  // `cloudReply`: what the cloud answers in place of the scripted model (run 112: a reply that rewrites a name).
  function setup(byLang: Record<NoteLanguage, DeviceAvailability>, cloudReply?: (scripted: Record<string, unknown>) => Record<string, unknown>) {
    const asked: (NoteLanguage | undefined)[] = [];
    const requests: EngineRequest[] = [];
    const engine: InferenceEngine = {
      async deviceAvailability(lang) {
        asked.push(lang);
        return byLang[lang ?? 'en'];
      },
      async initializeDevice() {},
      async generate(req) {
        requests.push(req);
        const source = req.mode === 'only_in_cloud' ? 'in_cloud' : 'on_device';
        const text = scriptedRespond(source === 'in_cloud' && req.cloud ? req.cloud.system : req.system, req.text);
        return { text: source === 'in_cloud' && cloudReply ? JSON.stringify(cloudReply(JSON.parse(text))) : text, source, cloudBytes: 0 };
      },
    };
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } as unknown as Storage;
    const repo = new MemoryRepo();
    const c = createController({ engine, repo, evidence: new MemoryEvidenceStore(), storage });
    c.actions.setOnline(true); // Node's global navigator has no onLine
    c.actions.setUser('u1');
    c.actions.setIncident({ id: 'inc1', name: 'Test', createdAt: 0, createdBy: 'u1' });
    repo.watchReports('inc1', (r) => c.actions.setReports(r));
    return { c, asked, requests, store };
  }

  it('switching to Spanish re-checks the device for Spanish and is remembered', async () => {
    const { c, asked, store } = setup({ en: 'available', es: 'available' });
    await c.actions.refreshDevice();
    await c.actions.setNoteLanguage('es');
    expect(asked).toEqual(['en', 'es']);
    expect(store.get('lantern.noteLanguage')).toBe('es');
  });

  it('a Spanish photo assessment declares Spanish and runs on-device; a second opinion after a yes adds the English', async () => {
    // A cloud reply that misses a name the device's read found, and writes it in its English.
    const { c, requests } = setup({ en: 'available', es: 'available' }, (t) => ({ ...t, personalNames: [], noteEnglish: 'Rosa uses an oxygen concentrator and has no power.' }));
    await c.actions.setNoteLanguage('es');
    const id = await c.actions.assess({ photos: [photo], note: SAMPLE_NOTES_ES.flood, area: 'Calle Olmo 412' });
    const r = c.state.reports.value.find((x) => x.id === id)!;
    expect(r.triage?.summary).toMatch(/^Major damage/);
    expect(r.noteRedacted).not.toContain('Rosa');
    expect(r.area).toBe('Calle Olmo'); // the cut number's "#" stays in a note, not in a street label
    const triageReq = requests.find((q) => q.task === 'triage')!;
    expect(triageReq.inputLanguage).toBe('es');
    expect(triageReq.mode).not.toBe('only_in_cloud');
    // Run 112: no yes was given, so not even the request's cloud side asks for English, and the report has none.
    expect(triageReq.cloud).toBeUndefined();
    expect(r).toMatchObject({ noteLang: 'es' });
    expect(r.noteEnglish).toBeUndefined();

    // The cloud second opinion, after a yes, asks for the English; the device's names stay out of it.
    const second = c.actions.secondOpinion(id!);
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    c.state.consentRequest.value!.resolve('once');
    await second;
    expect(requests.find((q) => q.task === 'secondOpinion')!.cloud?.system).toContain('- noteEnglish:');
    expect(c.state.reports.value.find((x) => x.id === id)!.noteEnglish).toBe('[person] uses an oxygen concentrator and has no power.');
  });

  it("if the device can't take Spanish, a photo is not sent without consent; after a yes the cloud's English is kept, redacted, never ranked", async () => {
    // A cloud reply whose English writes a name the regex can't see differently from the note ("Abuela Carmen" as "Grandma Carmen").
    const { c, requests } = setup({ en: 'available', es: 'unavailable' }, (t) => ({ ...t, personalNames: ['Abuela Carmen'], noteEnglish: 'Grandma Carmen uses a wheelchair; call 732-555-0142.' }));
    await c.actions.setNoteLanguage('es');
    expect(c.state.device.value).toBe('unavailable');
    const running = c.actions.assess({ photos: [photo], note: SAMPLE_NOTES_ES.tree, area: '' });
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    expect(c.state.consentRequest.value!.photos).toBe(1); // the volunteer is asked first
    expect(requests.filter((q) => q.images.length > 0)).toHaveLength(0);
    c.state.consentRequest.value!.resolve('deny');
    const id = await running;
    expect(c.state.reports.value.find((r) => r.id === id)?.ai.status).toBe('awaiting');
    expect(requests.filter((q) => q.images.length > 0)).toHaveLength(0);
    // Run 112: waiting, the report says its note is Spanish and holds no note and no English.
    expect(c.state.reports.value.find((r) => r.id === id)).toMatchObject({ noteLang: 'es', noteRedacted: '' });

    const again = c.actions.retry(id!);
    await vi.waitFor(() => expect(c.state.consentRequest.value).not.toBeNull());
    c.state.consentRequest.value!.resolve('once');
    expect(await again).toBe(true);
    const r = c.state.reports.value.find((x) => x.id === id)!;
    expect(r.ai).toMatchObject({ status: 'done', source: 'in_cloud' });
    expect(r.noteEnglish).toBe('Grandma [person] uses a wheelchair; call [phone].');
    expect(r.triage).not.toHaveProperty('noteEnglish');
    const bare = { ...r };
    delete bare.noteLang;
    delete bare.noteEnglish;
    expect(urgencyScore(r)).toBe(urgencyScore(bare)); // the queue's order never reads the note or its English

    // A note with no photo goes to the cloud with no yes asked: no English is asked for, and none kept.
    const noteOnly = await c.actions.assess({ photos: [], note: SAMPLE_NOTES_ES.shingles, area: '' });
    const n = c.state.reports.value.find((x) => x.id === noteOnly)!;
    expect(n.ai).toMatchObject({ status: 'done', source: 'in_cloud' });
    expect(requests.at(-1)!.cloud).toBeUndefined();
    expect(n.noteEnglish).toBeUndefined();
  });
});
