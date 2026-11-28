import { LABELS, type Report } from './model';
import { located, urgencyScore, urgencyTier } from './stats';

export { located };

/** What a waiting report with the volunteer's own call says where the AI's summary goes (run 39). */
export const CALL_NOTE = "Volunteer's call on site; not yet assessed by AI";

/**
 * CSV export for coordinators (spreadsheets, GIS, PDA worksheets). Contains exactly what Firestore
 * holds — redacted notes, no photos, no names — sorted by urgency like the priority queue.
 */
const COLUMNS = [
  'report_id',
  'created_utc',
  'urgency',
  'damage_level',
  'structure_type',
  'area',
  'latitude',
  'longitude',
  'needs',
  'hazards',
  'water_line_in',
  'occupants',
  'ai_confidence',
  'ai_source',
  'verified',
  'ai_level_before_correction',
  'summary',
  'note_redacted',
] as const;

/** RFC 4180 quoting plus a guard against spreadsheet formula injection. */
export function csvCell(value: unknown): string {
  let s = value === undefined || value === null ? '' : String(value);
  // Plain numbers (e.g. a negative longitude) are data, not formulas.
  if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export type ExportColumn = (typeof COLUMNS)[number];
export type ExportRow = Record<ExportColumn, string | number>;

/** Most urgent first, then oldest first: the order of the priority queue and of every export. */
function ranked(reports: Report[]): Report[] {
  return [...reports].sort((a, b) => urgencyScore(b) - urgencyScore(a) || a.createdAt - b.createdAt);
}

/** One flat record per report, shared by CSV, GeoJSON and KML ('' when unknown). */
export function exportRow(r: Report): ExportRow {
      const t = r.triage;
      // Waiting for AI with the volunteer's own call (run 39): ranked and labelled by it, and said so.
      const call = t ? undefined : r.call;
      const score = urgencyScore(r);
      const cells: ExportRow = {
        report_id: r.id,
        created_utc: new Date(r.createdAt).toISOString(),
        urgency: t || call ? urgencyTier(score) : 'awaiting AI',
        damage_level: t ? LABELS[t.damageLevel] : call ? LABELS[call.level] : '',
        structure_type: t ? LABELS[t.structureType] : '',
        area: r.area,
        latitude: r.location?.lat ?? '',
        longitude: r.location?.lng ?? '',
        needs: (t?.needs ?? call?.needs ?? []).map((n) => LABELS[n]).join('; '),
        hazards: t ? t.hazards.map((h) => LABELS[h]).join('; ') : '',
        water_line_in: t && t.waterLineInches > 0 ? t.waterLineInches : '',
        occupants: t && t.occupants >= 0 ? t.occupants : '',
        ai_confidence: t?.confidence ?? '',
        ai_source: r.ai.status === 'done' ? (r.ai.source === 'on_device' ? (r.ai.via === 'team_laptop' ? 'on-device (team laptop)' : 'on-device') : 'cloud') : r.ai.status,
        verified: r.verified ? 'yes' : 'no',
        ai_level_before_correction: r.verified?.aiLevel && t && r.verified.aiLevel !== t.damageLevel ? LABELS[r.verified.aiLevel] : '',
        summary: t?.summary ?? (call ? CALL_NOTE : ''),
        note_redacted: r.noteRedacted,
      };
      return cells;
}

export function reportsToCsv(reports: Report[]): string {
  const rows = ranked(reports).map((r) => {
    const cells = exportRow(r);
    return COLUMNS.map((c) => csvCell(cells[c])).join(',');
  });
  // BOM so Excel opens UTF-8 correctly.
  return `﻿${[COLUMNS.join(','), ...rows].join('\r\n')}\r\n`;
}

export function csvFileName(incidentName: string, now = new Date()): string {
  return exportFileName(incidentName, 'csv', now);
}

export function exportFileName(incidentName: string, ext: string, now = new Date()): string {
  const slug = incidentName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'incident';
  return `lantern-${slug}-${now.toISOString().slice(0, 10)}.${ext}`;
}

// ---------- GIS: GeoJSON (ArcGIS Online, QGIS) and KML (Google Earth, My Maps, ArcGIS) ----------

/**
 * RFC 7946 GeoJSON: one Point per located report ([longitude, latitude], WGS 84), with the CSV's
 * columns as flat properties (unknown values are null), most urgent first.
 */
export function reportsToGeoJson(reports: Report[], incidentName: string, now = new Date()): string {
  const features = ranked(located(reports)).map((r) => {
    const row = exportRow(r);
    const properties = Object.fromEntries(COLUMNS.map((c) => [c, row[c] === '' ? null : row[c]]));
    return { type: 'Feature', id: r.id, geometry: { type: 'Point', coordinates: [r.location!.lng, r.location!.lat] }, properties };
  });
  // `name` and `generated` are foreign members (RFC 7946 §6.1): readers that don't know them ignore them.
  return `${JSON.stringify({ type: 'FeatureCollection', name: `Lantern: ${incidentName}`, generated: now.toISOString(), features }, null, 1)}\n`;
}

/** KML colors are aabbggrr. The app's damage-level fills (light theme): red to sand, Inaccessible and none in grey. */
const KML_COLOR: Record<string, string> = {
  destroyed: 'ff4d48e5', // #e5484d
  major: 'ff3a8cf0', // #f08c3a
  minor: 'ff2ec0eb', // #ebc02e
  affected: 'ff93c1d2', // #d2c193
  inaccessible: 'ffb1999e', // #9e99b1
  no_damage: 'ffb8b2ae', // #aeb2b8
  awaiting: 'ffffffff',
};

function xml(s: unknown): string {
  return String(s ?? '')
    // Characters XML 1.0 does not allow, even escaped.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * KML 2.2: a folder per damage level (each a toggleable layer in Google Earth), a pin colored by
 * level, a readable description, and the CSV's columns as ExtendedData for GIS attribute tables.
 */
export function reportsToKml(reports: Report[], incidentName: string, now = new Date()): string {
  const levelOf = (r: Report) => r.triage?.damageLevel ?? r.call?.level ?? 'awaiting';
  const groups = ['destroyed', 'major', 'minor', 'affected', 'inaccessible', 'no_damage', 'awaiting'] as const;
  const list = ranked(located(reports));
  const styles = groups
    .map((g) => `    <Style id="lvl-${g}"><IconStyle><color>${KML_COLOR[g]}</color><scale>1.1</scale></IconStyle><LabelStyle><scale>0.8</scale></LabelStyle></Style>`)
    .join('\n');
  const placemark = (r: Report) => {
    const row = exportRow(r);
    const t = r.triage;
    const call = t ? undefined : r.call;
    const title = `${t ? LABELS[t.damageLevel] : call ? `${LABELS[call.level]} (volunteer's call)` : 'Awaiting AI'} · ${r.area || 'Unspecified area'}`;
    const desc = [
      t?.summary ?? (call && `${CALL_NOTE}.`),
      row.needs && `Needs: ${row.needs}`,
      row.hazards && `Hazards: ${row.hazards}`,
      `Urgency: ${row.urgency}`,
      r.verified ? 'Verified on site by a volunteer' : 'Not yet verified on site',
      `Reported ${row.created_utc}`,
    ]
      .filter(Boolean)
      .join('\n');
    const data = COLUMNS.map((c) => `<Data name="${c}"><value>${xml(row[c])}</value></Data>`).join('');
    return [
      `      <Placemark id="${xml(r.id)}">`,
      `        <name>${xml(title)}</name>`,
      `        <description>${xml(desc)}</description>`,
      `        <styleUrl>#lvl-${levelOf(r)}</styleUrl>`,
      `        <TimeStamp><when>${row.created_utc}</when></TimeStamp>`,
      `        <ExtendedData>${data}</ExtendedData>`,
      `        <Point><coordinates>${r.location!.lng},${r.location!.lat},0</coordinates></Point>`,
      `      </Placemark>`,
    ].join('\n');
  };
  const folders = groups
    .map((g) => {
      const items = list.filter((r) => levelOf(r) === g);
      if (!items.length) return '';
      const name = g === 'awaiting' ? 'Awaiting AI' : LABELS[g];
      return [`    <Folder>`, `      <name>${xml(name)} (${items.length})</name>`, ...items.map(placemark), `    </Folder>`].join('\n');
    })
    .filter(Boolean)
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '  <Document>',
    `    <name>${xml(`Lantern: ${incidentName}`)}</name>`,
    `    <description>${xml(`Damage assessment, ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC. De-identified: no photos, no names, no house numbers. Damage levels: FEMA's four PDA categories, plus Lantern's own inaccessible and no damage.`)}</description>`,
    styles,
    folders,
    '  </Document>',
    '</kml>',
    '',
  ].join('\n');
}
