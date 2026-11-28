import type { Incident } from '../data/model';
import type { ReportView } from '../data/repoCore';
import { seedReports, teammateReport as teamThreeReport } from '../data/sampleTeam';
import type { DemoSnapshot } from './demoRepo';

/**
 * Seeded, fictional data for the demo: one flood incident with reports from two other volunteer
 * teams (src/data/sampleTeam.ts), already de-identified the way Lantern stores them.
 */

export const DEMO_UID = 'demo-you';
export const DEMO_INCIDENT_ID = 'riverside-demo';

/**
 * Run 113: the report that arrives a reading pause after the visitor's first card is written in Spanish, from a phone with
 * no built-in AI whose volunteer said yes to the cloud: the same read, its English beside it in Command (scripted here, in
 * place of Gemini). Its triage, and so its place in the queue, is the one it always had; the night (night.ts) keeps the
 * English sample.
 */
export function teammateReport(incidentId: string, now: number): ReportView {
  const r = teamThreeReport(incidentId, now);
  return {
    ...r,
    noteLang: 'es',
    noteRedacted: 'Unas 30 pulgadas de agua adentro, ya empieza el moho. [person] necesita la insulina fría y el refrigerador no funciona. Dos perros en el porche.',
    noteEnglish: 'About 30 inches of water inside, and mold is starting. [person] needs the insulin kept cold and the refrigerator is not working. Two dogs on the porch.',
    ai: { status: 'done', source: 'in_cloud', ms: 2140, reason: 'Using the cloud because Gemini Nano is not set up on this device (photo consent given).' },
  };
}

/**
 * Run 112: Mill Street's volunteer wrote in Spanish, and the cloud read it after their yes (its only seeded cloud
 * read), so Command shows the note with its English, scripted here in place of Gemini. Practice copies stay English.
 */
const MILL_STREET_ES = {
  noteLang: 'es',
  noteRedacted: 'Como 3 pies de agua en la planta baja. Familia de 3 arriba, [person] usa silla de ruedas. Llamar a la hija al [phone].',
  noteEnglish: 'About 3 ft of water on the ground floor. Family of 3 upstairs, [person] uses a wheelchair. Call the daughter at [phone].',
} as const;

export function seedSnapshot(now = Date.now()): DemoSnapshot {
  const incident: Incident = {
    id: DEMO_INCIDENT_ID,
    name: `Riverside flood — ${new Date(now).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
    createdAt: now - 3 * 3600_000,
    createdBy: 'team-1',
  };
  return {
    v: 1,
    seededAt: now,
    incident,
    reports: seedReports(incident.id, now).map((r) => (r.area === 'Mill Street' ? { ...r, ...MILL_STREET_ES } : r)),
    sitreps: [],
    teammateArrived: false,
  };
}
