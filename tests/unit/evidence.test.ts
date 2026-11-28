import { describe, expect, it } from 'vitest';
import { parseTriage } from '../../src/ai/parse';
import { TRIAGE_SCHEMA } from '../../src/ai/schemas';
import { TRIAGE } from '../../src/ai/tasks';
import { keepQuotes, quoteSpans } from '../../src/data/evidence';
import { HAZARDS, NEEDS, type Triage } from '../../src/data/model';
import { redact } from '../../src/data/redact';
import { sanitizeForStorage } from '../../src/data/repoCore';
import { buildTeamResult } from '../../src/data/teamAssess';

/**
 * Run 87: Gemini quotes, for each need and hazard, the words of the note it read them from, and a card marks a
 * quote only where it is in the note the team gets word for word. These answers are written by hand in the
 * shape TRIAGE_SCHEMA asks for: none of them came from a real model (no Firebase project here).
 */
const NOTE = 'Maria (78) on oxygen, smel gas by meter so didnt go in. daughters cell 732-555-0142. water ~2ft up walls in livng rm (60cm?) no power since 6am';
const answer = (evidence: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    damageLevel: 'major',
    structureType: 'single_family',
    hazards: ['gas_leak', 'standing_water'],
    needs: ['power_dependent_medical'],
    waterLineInches: 24,
    occupants: 1,
    summary: 'Major flood damage; a resident on oxygen; gas odor reported.',
    confidence: 'medium',
    personalNames: ['Maria'],
    evidence,
    ...extra,
  });
/** What the card marks, as the note's own words, tag by tag. */
const marked = (note: string, t: Triage) => quoteSpans(note, t).map((s) => [s.tag, note.slice(s.start, s.end)]);

describe('quoted evidence (fake Gemini answers)', () => {
  const redacted = redact(NOTE, ['Maria']).text;

  it('the schema asks for a quote per tag, from the app’s own tags, in the subset both engines accept', () => {
    expect(TRIAGE_SCHEMA.required).toContain('evidence');
    const item = TRIAGE_SCHEMA.properties.evidence.items;
    expect(item.required).toEqual(['tag', 'quote']);
    expect(item.properties.tag.enum).toEqual([...NEEDS, ...HAZARDS]);
    const keys = new Set<string>();
    const walk = (v: unknown) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) (keys.add(k), k !== 'properties' && walk(x));
      if (v && typeof v === 'object' && 'properties' in v) Object.values((v as { properties: object }).properties).forEach(walk);
    };
    walk(TRIAGE_SCHEMA);
    expect([...keys].filter((k) => !['type', 'properties', 'required', 'enum', 'items'].includes(k))).toEqual([]);
    expect(TRIAGE.system).toMatch(/evidence: .*exactly/);
  });

  it('marks each chip’s quote where the redacted note has it word for word, in the note’s own case', () => {
    const t = parseTriage(answer([
      { tag: 'power_dependent_medical', quote: 'on OXYGEN' },
      { tag: 'gas_leak', quote: 'smel gas' },
      { tag: 'standing_water', quote: 'water ~2ft up walls' },
    ]));
    expect(marked(redacted, t)).toEqual([
      ['power_dependent_medical', 'on oxygen'],
      ['gas_leak', 'smel gas'],
      ['standing_water', 'water ~2ft up walls'],
    ]);
    // What is kept (and syncs) is the note's own words.
    expect(keepQuotes(t, redacted).evidence).toEqual([
      { tag: 'power_dependent_medical', quote: 'on oxygen' },
      { tag: 'gas_leak', quote: 'smel gas' },
      { tag: 'standing_water', quote: 'water ~2ft up walls' },
    ]);
  });

  it('shows the note plain for a quote that is not there word for word: a name, a corrected typo, a paraphrase', () => {
    const t = parseTriage(answer([
      { tag: 'power_dependent_medical', quote: 'Maria (78) on oxygen' },
      { tag: 'gas_leak', quote: 'smell gas' },
      { tag: 'standing_water', quote: 'flooding in the living room' },
    ]));
    expect(marked(redacted, t)).toEqual([]);
    expect(keepQuotes(t, redacted)).not.toHaveProperty('evidence');
    // On the note before redaction the name's quote is there, but that note never syncs: the stored one decides.
    expect(marked(NOTE, t)).toEqual([['power_dependent_medical', 'Maria (78) on oxygen']]);
  });

  it('never marks [person] or [phone], even when the quote is the redacted note word for word', () => {
    const t = parseTriage(answer([
      { tag: 'power_dependent_medical', quote: '[person] (78) on oxygen' },
      { tag: 'gas_leak', quote: 'cell [phone]' },
      { tag: 'standing_water', quote: '[phone]. water' },
    ]));
    expect(redacted).toContain('[person] (78) on oxygen');
    expect(marked(redacted, t)).toEqual([]);
  });

  it('marks whole words only: a quote inside a word looks for the next whole one', () => {
    const note = 'drove past the vegas sign. gas smell at the meter';
    const t = { needs: [], hazards: ['gas_leak'], evidence: [{ tag: 'gas_leak', quote: 'gas' }] } as unknown as Triage;
    expect(quoteSpans(note, t)).toEqual([{ tag: 'gas_leak', start: note.indexOf(' gas ') + 1, end: note.indexOf(' gas ') + 4 }]);
    expect(quoteSpans('vegas only', t)).toEqual([]);
  });

  it('only for chips on the card, one span per chip, never two on the same letters', () => {
    const t = parseTriage(answer([
      { tag: 'trapped', quote: 'didnt go in' },
      { tag: 'gas_leak', quote: 'gas' },
      { tag: 'gas_leak', quote: 'meter' },
      { tag: 'standing_water', quote: 'smel gas' },
    ]));
    expect(marked(redacted, t)).toEqual([['gas_leak', 'gas']]);
  });

  it('reads Spanish, accents and case included', () => {
    const note = 'Olor a GAS junto al medidor. [person] usa Oxígeno; agua de 2 pies en la sala';
    const t = parseTriage(answer([
      { tag: 'gas_leak', quote: 'olor a gas' },
      { tag: 'power_dependent_medical', quote: 'usa oxígeno' },
      { tag: 'standing_water', quote: 'agua de 2 pies' },
    ]));
    expect(marked(note, t)).toEqual([
      ['gas_leak', 'Olor a GAS'],
      ['power_dependent_medical', 'usa Oxígeno'],
      ['standing_water', 'agua de 2 pies'],
    ]);
    // Accents are letters: *oxigeno* is not *oxígeno*.
    expect(marked(note, parseTriage(answer([{ tag: 'power_dependent_medical', quote: 'usa oxigeno' }])))).toEqual([]);
  });

  it('a missing, malformed or oversized evidence list never fails a triage: it drops and nothing else does', () => {
    const base = parseTriage(answer(undefined));
    expect(base).not.toHaveProperty('evidence');
    for (const bad of ['gas', 3, null, {}, [null, 3, 'gas', { tag: 'gas_leak' }, { quote: 'gas' }, { tag: 'not_a_tag', quote: 'gas' }, { tag: 'gas_leak', quote: 'g'.repeat(200) }]]) {
      const t = parseTriage(answer(bad));
      expect(t).toEqual(base);
    }
    // The model's own spelling of a tag maps like the lists do.
    expect(parseTriage(answer([{ tag: 'gas leak', quote: 'gas' }])).evidence).toEqual([{ tag: 'gas_leak', quote: 'gas' }]);
  });

  it('syncs only quotes found in the note that syncs with them; a second opinion and a team-laptop file carry none', () => {
    const t = parseTriage(answer([
      { tag: 'gas_leak', quote: 'smel gas' },
      { tag: 'power_dependent_medical', quote: 'Maria (78) on oxygen' },
    ]));
    const stored = sanitizeForStorage({ triage: t, noteRedacted: redacted, secondOpinion: { triage: t, ms: 1, agrees: true } });
    expect(stored.triage!.evidence).toEqual([{ tag: 'gas_leak', quote: 'smel gas' }]);
    expect(stored.secondOpinion!.triage).not.toHaveProperty('evidence');
    // A later patch without the note (a call that verifies the level) keeps what was checked when it was stored.
    expect(sanitizeForStorage({ triage: stored.triage as Triage }).triage!.evidence).toEqual([{ tag: 'gas_leak', quote: 'smel gas' }]);
    const file = buildTeamResult({ incident: { id: 'inc12345', name: 'x' }, reportId: 'r1234567' } as never, t, 10);
    expect(file.triage).not.toHaveProperty('evidence');
  });
});
