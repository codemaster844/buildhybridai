import { describe, expect, it } from 'vitest';
import { reportsToKml } from '../../src/data/export';
import type { Report } from '../../src/data/model';
import { practiceReports } from '../../src/data/sampleTeam';

/** KML is XML: checked with a real XML parser (jsdom's DOMParser). */
describe('KML export', () => {
  const reports: Report[] = practiceReports('i', Date.UTC(2026, 10, 14, 15));
  it('is well-formed KML 2.2: a folder per level, pins styled by level, [lng,lat] coordinates', () => {
    const doc = new DOMParser().parseFromString(reportsToKml(reports, 'Riverside & "North" <test>'), 'application/xml');
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.documentElement.namespaceURI).toBe('http://www.opengis.net/kml/2.2');
    expect(doc.querySelector('Document > name')?.textContent).toBe('Lantern: Riverside & "North" <test>');
    const folders = [...doc.querySelectorAll('Folder > name')].map((n) => n.textContent);
    expect(folders).toEqual(['Destroyed (2)', 'Major (3)', 'Minor (2)', 'Affected (1)', 'Inaccessible (1)']);
    const pins = [...doc.querySelectorAll('Placemark')];
    expect(pins).toHaveLength(9);
    const oak = pins.find((p) => p.querySelector('name')?.textContent === 'Destroyed · Oak Avenue')!;
    expect(oak.querySelector('styleUrl')?.textContent).toBe('#lvl-destroyed');
    const [lng, lat] = oak.querySelector('coordinates')!.textContent!.split(',').map(Number);
    expect(lat).toBeGreaterThan(40);
    expect(lng).toBeLessThan(-74);
    expect(oak.querySelector('Data[name="needs"] > value')?.textContent).toBe('Person trapped');
    expect(oak.querySelector('description')?.textContent).toContain('Needs: Person trapped');
  });
  it('strips characters XML forbids and escapes markup in free text', () => {
    const evil: Report = { ...reports[0], area: 'Elm\u0001 Street <script>alert(1)</script>', id: 'x"1' };
    const doc = new DOMParser().parseFromString(reportsToKml([evil], 'x'), 'application/xml');
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.querySelector('Placemark name')?.textContent).toContain('Elm Street <script>');
    expect(doc.querySelector('script')).toBeNull();
  });
});
