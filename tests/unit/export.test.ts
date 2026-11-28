import { describe, expect, it } from 'vitest';
import { csvCell, csvFileName, reportsToCsv } from '../../src/data/export';
import type { Report, Triage } from '../../src/data/model';

const tri = (over: Partial<Triage> = {}): Triage => ({
  damageLevel: 'minor',
  structureType: 'single_family',
  hazards: [],
  needs: [],
  waterLineInches: 0,
  occupants: -1,
  summary: 'Shingles missing.',
  confidence: 'high',
  personalNames: [],
  ...over,
});
const rep = (id: string, t: Triage | undefined, over: Partial<Report> = {}): Report => ({
  id,
  incidentId: 'i',
  authorUid: 'u',
  createdAt: Date.UTC(2026, 10, 14, 15),
  updatedAt: 0,
  area: 'Elm Street',
  noteRedacted: '[person] (78) uses oxygen',
  photoCount: 1,
  ai: t ? { status: 'done', source: 'on_device', ms: 900, reason: '' } : { status: 'awaiting', reason: 'offline' },
  triage: t,
  ...over,
});

describe('CSV export', () => {
  it('quotes per RFC 4180 and neutralizes spreadsheet formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a, "b"\nc')).toBe('"a, ""b""\nc"');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1 555')).toBe("'+1 555");
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(-74.13)).toBe('-74.13');
    expect(csvCell('-1 bad')).toBe("'-1 bad");
  });

  it('ranks like the priority queue and carries only redacted fields', () => {
    const csv = reportsToCsv([
      rep('low', tri()),
      rep('high', tri({ damageLevel: 'major', needs: ['power_dependent_medical'], hazards: ['gas_leak'], waterLineInches: 24, occupants: 2 }), {
        location: { lat: 40.85, lng: -74.13 },
        verified: { by: 'u2', at: 1, aiLevel: 'minor' },
      }),
      rep('wait', undefined),
    ]);
    const lines = csv.replace(/^﻿/, '').trimEnd().split('\r\n');
    expect(lines[0].split(',')).toContain('note_redacted');
    expect(lines[1]).toMatch(/^high,2026-11-14T15:00:00.000Z,critical,Major,Single-family home,Elm Street,40.85,-74.13,Power-dependent medical,Gas leak,24,2,high,on-device,yes,Minor,/);
    expect(lines[2]).toMatch(/^low,/);
    expect(lines[3]).toMatch(/^wait,.*,awaiting AI,/);
    expect(csv).not.toMatch(/personal|base64|photo/i);
  });

  it('builds a safe file name', () => {
    expect(csvFileName('Riverside flood — Nov 14', new Date(Date.UTC(2026, 10, 14)))).toBe('lantern-riverside-flood-nov-14-2026-11-14.csv');
  });
});
