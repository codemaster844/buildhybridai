import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY, parsePolicy, policyDefaultsForRemoteConfig, POLICY_KEYS, rawValues } from '../../src/ai/policy';
import { extractJsonObject, ParseError, parseExtraction, parseTriage } from '../../src/ai/parse';
import { redact, redactArea } from '../../src/data/redact';
import { buildSitrepPayload, computeStats, latestArrival, payloadOpensAt, payloadPieces, reportsSince, urgencyFactors, urgencyScore, urgencyTier } from '../../src/data/stats';
import { sanitizeForStorage } from '../../src/data/repoCore';
import { practiceReports } from '../../src/data/sampleTeam';
import { DAMAGE_LEVELS, HAZARDS, NEEDS, type Report, type Triage } from '../../src/data/model';
import { formatBytes, median } from '../../src/ai/ledger';
import remoteTemplate from '../../remoteconfig.template.json';
import samplesManifest from '../../public/samples/manifest.json';

describe('policy (Remote Config)', () => {
  it('uses defaults when nothing is fetched', () => {
    const p = parsePolicy({});
    expect(p.policy).toEqual(DEFAULT_POLICY);
    expect(Object.values(p.sources).every((s) => s === 'default')).toBe(true);
  });

  it('applies valid remote values and records their source', () => {
    const p = parsePolicy(
      rawValues({ triage_mode: 'only_on_device', cloud_photo_policy: 'never', live_extract_enabled: 'false', max_device_sitrep_items: '12', cloud_model: 'gemini-3.6-flash' }),
    );
    expect(p.policy).toMatchObject({ triageMode: 'only_on_device', cloudPhotoPolicy: 'never', liveExtract: false, maxDeviceSitrepItems: 12, cloudModel: 'gemini-3.6-flash' });
    expect(p.sources.triageMode).toBe('remote');
    expect(p.rejected).toEqual([]);
  });

  it('takes a newer or preview model id for either cloud model, so a model change needs no rebuild', () => {
    for (const id of ['gemini-3.8-flash', 'gemini-3.5-flash-preview-09-2026', 'gemini-4-flash-lite']) {
      const p = parsePolicy(rawValues({ cloud_model: id, sitrep_cloud_model: id }));
      expect(p.policy).toMatchObject({ cloudModel: id, sitrepCloudModel: id });
      expect(p.rejected).toEqual([]);
    }
  });

  it('rejects invalid remote values without breaking routing', () => {
    const p = parsePolicy(rawValues({ triage_mode: 'teleport', cloud_model: 'https://evil.example/x', max_device_sitrep_items: 'lots' }));
    expect(p.policy.triageMode).toBe(DEFAULT_POLICY.triageMode);
    expect(p.policy.cloudModel).toBe(DEFAULT_POLICY.cloudModel);
    expect(p.rejected.sort()).toEqual(['cloudModel', 'maxDeviceSitrepItems', 'triageMode']);
  });

  it('clamps numbers', () => {
    expect(parsePolicy(rawValues({ max_device_sitrep_items: '9999' })).policy.maxDeviceSitrepItems).toBe(80);
    expect(parsePolicy(rawValues({ extract_debounce_ms: '5' })).policy.extractDebounceMs).toBe(200);
  });

  it('the Remote Config template matches the code defaults and keys', () => {
    const params = (remoteTemplate as { parameters: Record<string, { defaultValue: { value: string } }> }).parameters;
    const defaults = policyDefaultsForRemoteConfig();
    expect(Object.keys(params).sort()).toEqual(Object.values(POLICY_KEYS).sort());
    for (const [k, v] of Object.entries(defaults)) expect(params[k].defaultValue.value).toBe(String(v));
  });
});

describe('parse', () => {
  it('extracts JSON from fences and prose', () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJsonObject('Here you go: {"a": {"b": "}"}} thanks')).toEqual({ a: { b: '}' } });
    expect(extractJsonObject('{"a":[1,2,],}')).toEqual({ a: [1, 2] });
    expect(() => extractJsonObject('no json')).toThrow(ParseError);
  });

  it('parses a clean triage', () => {
    const t = parseTriage(
      JSON.stringify({ damageLevel: 'minor', structureType: 'single_family', hazards: ['debris'], needs: [], waterLineInches: 0, occupants: -1, summary: 'Shingles missing.', confidence: 'high', personalNames: [] }),
    );
    expect(t).toMatchObject({ damageLevel: 'minor', confidence: 'high', hazards: ['debris'] });
  });

  it('repairs synonyms, dedupes, clamps and lowers confidence when it had to guess', () => {
    const t = parseTriage(
      JSON.stringify({ damageLevel: 'Severe', structureType: 'house', hazards: ['Gas', 'gas_leak', 'aliens'], needs: 'oxygen, wheelchair', waterLineInches: 9999, occupants: '3', summary: '', confidence: 'high', personalNames: ['Ana Ruiz', 'x'] }),
    );
    expect(t.damageLevel).toBe('major');
    expect(t.structureType).toBe('single_family');
    expect(t.hazards).toEqual(['gas_leak']);
    expect(t.needs).toEqual(['power_dependent_medical', 'mobility_assistance']);
    expect(t.waterLineInches).toBe(240);
    expect(t.occupants).toBe(3);
    expect(t.confidence).toBe('medium');
    expect(t.personalNames).toEqual(['Ana Ruiz']);
  });

  it('redacts the summary as it does the note: the names the model found, a name with an age, a house number', () => {
    const t = parseTriage(
      JSON.stringify({ damageLevel: 'major', structureType: 'single_family', hazards: [], needs: ['power_dependent_medical'], summary: 'Maria, 78, at 412 Elm Street uses an oxygen concentrator; Sr. Peña (80) is with her.', confidence: 'high', personalNames: ['Maria'] }),
    );
    expect(t.summary).toBe('[person], 78, at # Elm Street uses an oxygen concentrator; [person] (80) is with her.');
    // The names stay in the result for the note's own redaction on this device.
    expect(t.personalNames).toEqual(['Maria']);
    expect(parseTriage('{"damageLevel":"minor","summary":"Shingles missing."}').summary).toBe('Shingles missing.');
  });

  it('falls back to inaccessible/low on a missing damage level', () => {
    const t = parseTriage('{"summary":"blurry photo"}');
    expect(t).toMatchObject({ damageLevel: 'inaccessible', confidence: 'low', occupants: -1 });
  });

  it('parses extraction', () => {
    expect(parseExtraction('{"occupants":2,"needs":["medical","bogus"],"hazards":["fire"],"personalNames":["Joe"]}')).toEqual({
      occupants: 2,
      needs: ['medical'],
      hazards: ['fire_or_smoke'],
      personalNames: ['Joe'],
    });
  });
});

describe('redact', () => {
  it('removes phones, emails, ids and house numbers', () => {
    const r = redact('Call (732) 555-0142 or 732.555.0199, email ana@example.org, SSN 123-45-6789. House at 412 Elm Street and 7 N. Oak Rd, also 300 5th Ave.');
    expect(r.text).toBe('Call [phone] or [phone], email [email], SSN [id]. House at # Elm Street and # N. Oak Rd, also # 5th Ave.');
    expect(r.counts).toMatchObject({ phone: 2, email: 1, id: 1, houseNumber: 3 });
  });

  it('removes names found by the on-device model plus honorifics', () => {
    const r = redact('Maria Lopez (72) lives here with Mr. Okafor; Maria needs oxygen.', ['Maria Lopez']);
    expect(r.text).toBe('[person] (72) lives here with [person]; [person] needs oxygen.');
    expect(r.counts.name).toBeGreaterThanOrEqual(3);
  });

  it('redacts the "Name (age)" field convention even without the on-device model', () => {
    expect(redact('Water 2 ft. Maria (78) uses oxygen; James Okafor (64) upstairs. Call (732) 555-0142.').text).toBe(
      'Water 2 ft. [person] (78) uses oxygen; [person] (64) upstairs. Call [phone].',
    );
  });

  it('does not touch ordinary numbers', () => {
    expect(redact('Water about 24 inches, 3 people, 2 dogs.').text).toBe('Water about 24 inches, 3 people, 2 dogs.');
  });

  it('cleans an area field', () => {
    expect(redactArea('412 Elm Street')).toBe('Elm Street');
    // A Spanish street puts the number last; the label keeps no stray "#" either way.
    expect(redactArea('Calle Olmo 412')).toBe('Calle Olmo');
    expect(redactArea('Calle Olmo 412, segundo piso')).toBe('Calle Olmo, segundo piso');
    expect(redactArea('near 12 Oak Street and 14 Pine Avenue')).toBe('near Oak Street and Pine Avenue');
    expect(redactArea('Apt #3, Elm Street')).toBe('Apt #3, Elm Street'); // a "#" that isn't a cut number stays
  });

  it('cuts the house number from every bundled sample\'s street, leaving the street', () => {
    // The samples fill the street with the note, so the queue and the cloud payload show it cut.
    expect(samplesManifest.samples).toHaveLength(3);
    for (const s of samplesManifest.samples as { area?: string }[]) {
      expect(s.area, 'every sample has a street').toMatch(/^\d+ [A-Z][a-z]+ [A-Z][a-z]+$/);
      expect(redactArea(s.area!)).toBe(s.area!.replace(/^\d+ /, ''));
    }
  });
});

function rep(id: string, t: Partial<Triage>, over: Partial<Report> = {}): Report {
  return {
    id,
    incidentId: 'i',
    authorUid: 'u',
    createdAt: 1,
    updatedAt: 1,
    area: 'Elm St',
    noteRedacted: '',
    photoCount: 1,
    ai: { status: 'done', source: 'on_device', ms: 900, reason: '' },
    triage: { damageLevel: 'minor', structureType: 'single_family', hazards: [], needs: [], waterLineInches: 0, occupants: -1, summary: 's', confidence: 'high', personalNames: [], ...t },
    ...over,
  };
}

describe('stats', () => {
  // Run 54: the queue's row for the latest report to reach the team, from its own record.
  describe('latestArrival', () => {
    const at = (id: string, createdAt: number, extra: Record<string, unknown> = {}) => ({ ...rep(id, { damageLevel: 'major' }), createdAt, sync: 'synced', ...extra });
    const seeded = [at('s1', 100), at('s2', 200), at('s3', 300)];

    it('counts the ranked reports that reached the team before it, and says if it was made with no signal', () => {
      expect(latestArrival([...seeded, at('mine', 50, { reachedAt: 400, madeOffline: true })])).toEqual({ id: 'mine', before: 3, noSignal: true });
      // Made at the door before every seeded one, but it reached the team after them: arrival is what counts.
      expect(latestArrival([...seeded, at('mine', 50, { reachedAt: 250 })])).toEqual({ id: 'mine', before: 2, noSignal: false });
    });

    it('is the latest to arrive, and only a report that has a time it reached the team', () => {
      const r = latestArrival([...seeded, at('a', 10, { reachedAt: 400 }), at('b', 20, { reachedAt: 500 })]);
      expect(r).toEqual({ id: 'b', before: 4, noSignal: false });
      expect(latestArrival(seeded)).toBeUndefined(); // seeded reports have none: nothing fictional arrives
      for (const flag of ['sample', 'handoff']) expect(latestArrival([...seeded, at('x', 10, { reachedAt: 400, [flag]: true })])).toBeUndefined();
    });

    it("doesn't count a report still waiting on its device, or one the team can't rank yet", () => {
      const waiting = at('w', 150, { sync: 'pending' });
      const unranked = { ...at('u', 150), triage: undefined };
      expect(latestArrival([...seeded, waiting, unranked, at('mine', 10, { reachedAt: 400 })])?.before).toBe(3);
    });

    it("practice reports count from when they were added, not their fictional times", () => {
      const added = practiceReports('i', 1_000).map((r) => ({ ...r, sync: 'synced' as const }));
      expect(added.every((r) => r.reachedAt === 1_000 && r.createdAt < 1_000)).toBe(true);
      expect(latestArrival([...added, at('mine', 900, { reachedAt: 950 })])).toBeUndefined(); // reached the team before they were added
      expect(latestArrival([...added, at('mine', 900, { reachedAt: 1_050 })])?.before).toBe(added.length);
    });

    it('says nothing when no report was in the queue before it', () => {
      expect(latestArrival([at('mine', 10, { reachedAt: 400 })])).toBeUndefined();
    });

    it('is never written by a client: storage drops it', () => {
      expect(sanitizeForStorage({ id: 'x', reachedAt: 5, madeOffline: true } as Partial<Report> & { reachedAt: number })).toEqual({ id: 'x', madeOffline: true });
    });
  });

  // Next 17 (run 58): the situation report says how many ranked reports came in after it was written.
  describe('reportsSince', () => {
    const three = [rep('a', {}), rep('b', {}), rep('c', {})];

    it("is 0 right after Generate: the payload's total counts the same reports", () => {
      expect(reportsSince(three, buildSitrepPayload('Flood', three, 200).total, false)).toBe(0);
    });

    it('counts ranked reports that came in since, not ones the team cannot rank yet', () => {
      const unranked = { ...rep('u', {}), triage: undefined };
      expect(reportsSince([...three, rep('d', {}), unranked], 3, false)).toBe(1);
      expect(reportsSince(three.slice(0, 2), 3, false)).toBe(0); // fewer now: nothing to say
      expect(reportsSince(three, undefined, false)).toBe(0);
    });

    it("doesn't count the sample teams against a real report, but does for a practice one", () => {
      const samples = practiceReports('i', 1_000);
      expect(reportsSince([...three, ...samples], 3, false)).toBe(0);
      const practice = [...three, ...samples];
      expect(reportsSince([...practice, rep('d', {})], buildSitrepPayload('Flood', practice, 200).total, true)).toBe(1);
    });
  });

  it('scores urgency: trapped person beats a destroyed empty house', () => {
    const trapped = urgencyScore(rep('a', { damageLevel: 'minor', needs: ['trapped'] }));
    const destroyed = urgencyScore(rep('b', { damageLevel: 'destroyed' }));
    expect(trapped).toBeGreaterThan(destroyed);
    expect(urgencyTier(trapped)).toBe('critical');
    expect(urgencyTier(destroyed)).toBe('medium');
  });

  it('someone trapped weighs most: no damage level, other need or hazard adds as much on its own (Command and README say so)', () => {
    const base = urgencyScore(rep('n', { damageLevel: 'no_damage' }));
    // Trapped's own weight, measured on a site already critical (9) so the critical floor can't inflate it.
    const high = { damageLevel: 'destroyed' as const, hazards: ['fire_or_smoke' as const] };
    expect(urgencyTier(urgencyScore(rep('h', high)))).toBe('critical');
    const trapped = urgencyScore(rep('t', { ...high, needs: ['trapped'] })) - urgencyScore(rep('h', high));
    for (const damageLevel of DAMAGE_LEVELS) expect(urgencyScore(rep('l', { damageLevel })) - base).toBeLessThan(trapped);
    for (const n of NEEDS.filter((x) => x !== 'trapped')) expect(urgencyScore(rep('n', { damageLevel: 'no_damage', needs: [n] })) - base).toBeLessThan(trapped);
    for (const h of HAZARDS) expect(urgencyScore(rep('h', { damageLevel: 'no_damage', hazards: [h] })) - base).toBeLessThan(trapped);
  });

  it('someone trapped is always critical, even in a home with little or no damage (the queue says so)', () => {
    for (const damageLevel of ['affected', 'no_damage'] as const) {
      expect(urgencyTier(urgencyScore(rep('t', { damageLevel, needs: ['trapped'] })))).toBe('critical');
      expect(urgencyTier(urgencyScore(rep('n', { damageLevel, needs: ['medical'] })))).not.toBe('critical'); // the floor is for trapped only
    }
    // Still ranked by the sum above the floor: trapped in a destroyed home with gas outranks trapped in an affected one.
    expect(urgencyScore(rep('a', { damageLevel: 'destroyed', needs: ['trapped'], hazards: ['gas_leak'] }))).toBeGreaterThan(urgencyScore(rep('b', { damageLevel: 'affected', needs: ['trapped'] })));
    // The card's *Why* line names the score's heaviest parts, heaviest first; nothing that adds 0.
    expect(urgencyFactors(rep('a', { damageLevel: 'destroyed', needs: ['trapped', 'pets'], hazards: ['gas_leak', 'debris'] }).triage!)).toEqual(['trapped', 'destroyed', 'gas_leak']);
    expect(urgencyFactors(rep('n', { damageLevel: 'no_damage' }).triage!)).toEqual([]);
  });

  it('counts a site with both medical needs once (Command\'s "medical at N sites")', () => {
    const s = computeStats([
      rep('a', { needs: ['medical', 'power_dependent_medical'], occupants: 3 }),
      rep('b', { needs: ['power_dependent_medical'] }),
      rep('c', { needs: ['trapped'] }),
    ]);
    expect(s.withMedical).toBe(2);
    expect(s.byNeed.medical + s.byNeed.power_dependent_medical).toBe(3); // the old sum, which counted site a twice
  });

  it('computes stats including AI source split and corrections', () => {
    const s = computeStats([
      rep('a', { damageLevel: 'major', needs: ['medical'], occupants: 2 }, { verified: { by: 'u', at: 1, aiLevel: 'minor' } }),
      rep('b', { damageLevel: 'major' }, { ai: { status: 'done', source: 'in_cloud', ms: 2000, reason: '' } }),
      { ...rep('c', {}), triage: undefined, ai: { status: 'awaiting', reason: 'offline' } },
    ]);
    expect(s).toMatchObject({ total: 3, assessed: 2, awaitingAi: 1, peopleReported: 2, onDevice: 1, inCloud: 1, verified: 1, corrected: 1 });
    expect(s.byLevel.major).toBe(2);
  });

  it('builds a de-identified sitrep payload with all counts but only the top-N detail lines', () => {
    const reports = [
      rep('a', { damageLevel: 'affected', summary: 'Yard debris.' }),
      rep('b', { damageLevel: 'major', needs: ['trapped'], summary: 'Person trapped upstairs.' }),
      rep('c', { damageLevel: 'destroyed', summary: 'Collapsed.' }),
    ];
    const p = buildSitrepPayload('Riverside Flood', reports, 2, Date.UTC(2026, 10, 14, 12, 0));
    expect(p.included).toBe(2);
    expect(p.total).toBe(3);
    expect(p.text).toContain('By damage level: Destroyed: 1, Major: 1, Affected: 1');
    expect(p.text).toContain('the 2 most urgent of 3');
    expect(p.text).toMatch(/R01 \| major .*needs: trapped/);
    expect(p.text).not.toContain('Yard debris');
    expect(p.bytes).toBeGreaterThan(100);
  });

  it('names the detail lines in words a model reads right: all N reports, or the one report', () => {
    const now = Date.UTC(2026, 10, 14, 12, 0);
    const two = [rep('a', { damageLevel: 'major' }), rep('b', { damageLevel: 'minor' })];
    expect(buildSitrepPayload('Riverside Flood', two, 30, now).text).toContain('Detail lines: all 2 reports.');
    expect(buildSitrepPayload('Riverside Flood', two.slice(0, 1), 30, now).text).toContain('Detail lines: the one report.');
  });

  it('names the report behind each detail line, in order, and none past the cut', () => {
    const reports = [rep('a', { damageLevel: 'affected' }), rep('b', { damageLevel: 'major', needs: ['trapped'] }), rep('c', { damageLevel: 'destroyed' })];
    const p = buildSitrepPayload('Riverside Flood', reports, 2, Date.UTC(2026, 10, 14, 12, 0));
    expect(p.ids).toEqual(['b', 'c']);
    expect(p.text.split('\n\n')[1].split('\n')).toHaveLength(p.ids.length);
  });

  it('splits the request into pieces that join back to the same bytes, the viewer\'s lines marked', () => {
    const reports = [rep('a', { damageLevel: 'affected' }), rep('b', { damageLevel: 'major', needs: ['trapped'] }), rep('c', { damageLevel: 'destroyed' })];
    const p = buildSitrepPayload('Riverside Flood', reports, 30, Date.UTC(2026, 10, 14, 12, 0));
    const request = `${p.text}\n\nWrite the SITREP now.`;
    const pieces = payloadPieces(request, p.ids, (id) => id !== 'b');
    expect(pieces.map((x) => x.text).join('')).toBe(request);
    const marked = pieces.filter((x) => x.id !== undefined);
    expect(marked.map((x) => x.id)).toEqual(p.ids.filter((id) => id !== 'b'));
    // Each marked piece is one whole detail line: no newline in it, and it is that report's line.
    for (const x of marked) {
      expect(x.text).not.toContain('\n');
      expect(x.text).toMatch(new RegExp(`^R0${p.ids.indexOf(x.id!) + 1} \\|`));
    }
    // The header and the request's last line are never marked.
    expect(pieces[0].id).toBeUndefined();
    expect(pieces[0].text.startsWith('Incident: Riverside Flood')).toBe(true);
    expect(pieces.at(-1)!.text.endsWith('Write the SITREP now.')).toBe(true);
    expect(pieces.at(-1)!.id).toBeUndefined();
    // Neighbouring unmarked text stays in one piece.
    expect(payloadPieces(request, p.ids, () => false)).toEqual([{ text: request }]);
  });

  it('opens the payload at the newest own report whose note lost a name, else the newest (run 38)', () => {
    const r = (id: string, createdAt: number, noteRedacted: string) => ({ id, createdAt, noteRedacted });
    // The tour: Elm Street (a name taken out), then the tree on the roof offline (no name in it).
    const elm = r('elm', 1, 'Water about 2 ft in the living room. [person] (78) uses an oxygen concentrator.');
    const tree = r('tree', 2, 'Large oak fell on the roof. 3 people inside, one uses a wheelchair.');
    expect(payloadOpensAt([elm, tree], ['x', 'tree', 'elm'])).toBe('elm');
    // The newest of those that lost a name, in Spanish too.
    const rosa = r('rosa', 3, 'Agua de unos 2 pies en la sala. [person] (78) usa un concentrador de oxígeno.');
    expect(payloadOpensAt([elm, tree, rosa], ['elm', 'tree', 'rosa'])).toBe('rosa');
    // None lost a name: the newest, as before.
    const shingles = r('shingles', 4, 'Shingles missing on the north side.');
    expect(payloadOpensAt([tree, shingles], ['tree', 'shingles'])).toBe('shingles');
    // Only reports in the payload count; none there, nothing to open at.
    expect(payloadOpensAt([elm, tree], ['tree'])).toBe('tree');
    expect(payloadOpensAt([elm, tree], ['x'])).toBeUndefined();
    expect(payloadOpensAt([], ['x'])).toBeUndefined();
  });

  it('marks nothing, and keeps every byte, when the lines and the ids do not line up', () => {
    const reports = [rep('a', { damageLevel: 'major' }), rep('b', { damageLevel: 'minor' })];
    const p = buildSitrepPayload('Riverside Flood', reports, 30, Date.UTC(2026, 10, 14, 12, 0));
    expect(payloadPieces(p.text, ['a'], () => true)).toEqual([{ text: p.text }]);
    expect(payloadPieces(p.text, [], () => true)).toEqual([{ text: p.text }]);
    expect(payloadPieces('no blank line here', ['a'], () => true)).toEqual([{ text: 'no blank line here' }]);
    // With no suffix, the last detail line ends the text.
    const all = payloadPieces(p.text, p.ids, () => true);
    expect(all.map((x) => x.text).join('')).toBe(p.text);
    expect(all.at(-1)!.id).toBe(p.ids.at(-1));
  });
});

describe('ledger helpers', () => {
  it('median & bytes', () => {
    expect(median([])).toBeUndefined();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(3);
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
  });
});
