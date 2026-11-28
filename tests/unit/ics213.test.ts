import { describe, expect, it } from 'vitest';
import { exportFileName, located, reportsToGeoJson } from '../../src/data/export';
import { icsDate, icsTime, ics213Body, ics213Text, smsSummary } from '../../src/data/ics213';
import type { Report, Triage } from '../../src/data/model';
import { practiceReports } from '../../src/data/sampleTeam';

const tri = (over: Partial<Triage> = {}): Triage => ({
  damageLevel: 'minor', structureType: 'single_family', hazards: [], needs: [], waterLineInches: 0, occupants: -1,
  summary: 'Shingles missing.', confidence: 'high', personalNames: [], ...over,
});
const rep = (id: string, t: Triage | undefined, over: Partial<Report> = {}): Report => ({
  id, incidentId: 'i', authorUid: 'u', createdAt: Date.UTC(2026, 10, 14, 15), updatedAt: 0, area: 'Elm Street',
  noteRedacted: '', photoCount: 1, triage: t,
  ai: t ? { status: 'done', source: 'on_device', ms: 900, reason: '' } : { status: 'awaiting', reason: 'offline' }, ...over,
});
const NOW = new Date(2026, 10, 14, 15, 7); // local time
const REPORTS = [
  rep('a', tri({ damageLevel: 'destroyed', needs: ['trapped'], hazards: ['gas_leak'], occupants: 1 }), { area: 'Oak Avenue', location: { lat: 40.854, lng: -74.1425 }, verified: { by: 'u', at: 1 } }),
  rep('b', tri({ damageLevel: 'major', needs: ['power_dependent_medical'], occupants: 2 }), { area: 'Elm Street' }),
  rep('c', tri({ damageLevel: 'major', hazards: ['downed_power_lines'] }), { area: 'Elm Street' }),
  rep('d', tri()),
  rep('e', undefined, { area: 'Pine Road' }),
];

describe('ICS 213 general message', () => {
  it('ICS date and time: month/day/year, 24-hour clock', () => {
    expect(icsDate(NOW)).toBe('11/14/2026');
    expect(icsTime(NOW)).toBe('1507');
  });

  it('numbers the ICS 213 fields and gives exact totals', () => {
    const text = ics213Text({ incidentName: 'Riverside flood', reports: REPORTS, to: 'EOC Planning Section', from: 'R. Diaz, CERT Team 2 leader', now: NOW });
    const lines = text.split('\n');
    expect(lines.slice(0, 8)).toEqual([
      'GENERAL MESSAGE (ICS 213)',
      '1. Incident Name: Riverside flood',
      '2. To (Name and Position): EOC Planning Section',
      '3. From (Name and Position): R. Diaz, CERT Team 2 leader',
      '4. Subject: Damage assessment, 4 structures (1 destroyed, 2 major)',
      '5. Date: 11/14/2026',
      '6. Time: 1507',
      '7. Message:',
    ]);
    expect(text).toContain('Structures reported: 5. Assessed: 4. Awaiting assessment: 1.');
    expect(text).toContain('Destroyed 1, Major 2, Minor 1, Affected 0, Inaccessible 0, No visible damage 0.');
    expect(text).toContain('Verified on site by a volunteer: 1 of 4.');
    expect(text).toContain('People reported on site: 3. Needs: Person trapped 1, Power-dependent medical 1.');
    expect(text).toContain('Hazards: Downed power lines 1, Gas leak 1.');
    // The most urgent first, with its GPS fix for responders.
    expect(text).toContain('Most urgent:\n1. Oak Avenue (40.85400, -74.14250): Destroyed; person trapped, gas leak.\n2. Elm Street: Major; power-dependent medical.');
    expect(text).toContain('By street: Elm Street 3, Oak Avenue 1.');
    expect(lines.at(-2)).toBe('8. Approved by: Name: ____  Signature: ____  Position/Title: ____');
  });

  it('blank To/From leave a line to fill in; practice is marked in the subject and first line', () => {
    const text = ics213Text({ incidentName: 'Drill', reports: REPORTS, to: ' ', from: '', now: NOW, practice: true });
    expect(text).toContain('2. To (Name and Position): ____');
    expect(text).toContain('4. Subject: PRACTICE: Damage assessment');
    expect(text).toContain('7. Message:\nPRACTICE: includes fictional sample reports. Not a real incident.');
  });

  it('with nothing assessed yet it still says what is known', () => {
    const body = ics213Body({ incidentName: 'x', reports: [rep('e', undefined)], now: NOW });
    expect(body).toContain('Structures reported: 1. Assessed: 0. Awaiting assessment: 1.');
    expect(body).not.toContain('Most urgent');
  });

  it('a busy incident lists 6 streets and folds the rest into "other"', () => {
    const many = practiceReports('i', Date.now());
    const body = ics213Body({ incidentName: 'x', reports: many, now: NOW });
    expect(body).toMatch(/By street: .+, other \d+\./);
    expect(body).not.toMatch(/\[person\]|\[phone\]/);
  });
});

describe('one-text summary', () => {
  it('fits in one SMS (160 characters) and carries the counts that matter', () => {
    const sms = smsSummary({ incidentName: 'Riverside flood', reports: REPORTS, now: NOW });
    expect(sms).toBe('Riverside flood 11/14 1507: 4 assessed: DES 1 MAJ 2 MIN 1 AFF 0. trapped 1, medical 1. gas 1, lines down 1.');
    expect(sms.length).toBeLessThanOrEqual(160);
  });
  it('counts a site with both medical needs once, as "trapped" counts sites', () => {
    const both = [rep('m', tri({ needs: ['medical', 'power_dependent_medical'], occupants: 2 }))];
    expect(smsSummary({ incidentName: 'x', reports: both, now: NOW })).toContain('medical 1.');
  });
  it('a long incident name gives way first', () => {
    const sms = smsSummary({ incidentName: 'Hurricane Maria response, Barrio Obrero and Santurce sector seven, second operational period', reports: practiceReports('i', Date.now()), now: NOW, practice: true });
    expect(sms.length).toBeLessThanOrEqual(160);
    expect(sms).toMatch(/PRACTICE 11\/14 1507: 9 assessed: DES 2 MAJ 3/);
  });
});

describe('GeoJSON', () => {
  it('RFC 7946 points in [longitude, latitude], CSV columns as properties, only located reports', () => {
    const g = JSON.parse(reportsToGeoJson(REPORTS, 'Riverside flood', NOW));
    expect(g.type).toBe('FeatureCollection');
    expect(g.features).toHaveLength(located(REPORTS).length);
    const f = g.features[0];
    expect(f).toMatchObject({ type: 'Feature', id: 'a', geometry: { type: 'Point', coordinates: [-74.1425, 40.854] } });
    expect(f.properties).toMatchObject({ damage_level: 'Destroyed', urgency: 'critical', latitude: 40.854, longitude: -74.1425, verified: 'yes', water_line_in: null });
    expect(exportFileName('Riverside flood', 'geojson', new Date(Date.UTC(2026, 10, 14)))).toBe('lantern-riverside-flood-2026-11-14.geojson');
  });
});
