import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, collection, getDocs } from 'firebase/firestore';

/**
 * Security rules tests. Run with the Firestore emulator:
 *   npm run test:rules
 */
let env: RulesTestEnvironment;

const report = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  incidentId: 'incident01',
  authorUid: 'alice',
  createdAt: 1,
  updatedAt: 1,
  area: 'Elm Street',
  noteRedacted: '[person] needs oxygen',
  photoCount: 1,
  ai: { status: 'done', source: 'on_device', ms: 900, reason: 'x' },
  triage: { damageLevel: 'major', structureType: 'single_family', hazards: [], needs: ['medical'], waterLineInches: 0, occupants: 1, summary: 's', confidence: 'high' },
  ...over,
});

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-lantern',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
afterAll(async () => env?.cleanup());
beforeEach(async () => env.clearFirestore());

describe('firestore.rules', () => {
  it('requires sign-in for everything', async () => {
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'incidents/incident01')));
    await assertFails(setDoc(doc(anon, 'incidents/incident01/reports/r1'), report()));
  });

  it('lets a signed-in volunteer create an incident as themselves, but nobody can list incidents', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    await assertSucceeds(setDoc(doc(alice, 'incidents/incident01'), { id: 'incident01', name: 'Flood', createdAt: 1, createdBy: 'alice' }));
    await assertFails(setDoc(doc(alice, 'incidents/incident02'), { id: 'incident02', name: 'Flood', createdAt: 1, createdBy: 'bob' }));
    await assertFails(getDocs(collection(alice, 'incidents')));
    await assertSucceeds(getDoc(doc(alice, 'incidents/incident01')));
  });

  it('accepts a clean report authored by the caller', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    await assertSucceeds(setDoc(doc(alice, 'incidents/incident01/reports/r1'), report()));
    // Run 112: a note in Spanish and its English from the cloud, within the note's own limit.
    const es = { noteLang: 'es', noteRedacted: '[person] usa oxígeno', noteEnglish: '[person] uses oxygen' };
    await assertSucceeds(setDoc(doc(alice, 'incidents/incident01/reports/r2'), report({ id: 'r2', ...es })));
    await assertFails(setDoc(doc(alice, 'incidents/incident01/reports/r3'), report({ id: 'r3', ...es, noteEnglish: 'x'.repeat(4001) })));
    await assertFails(setDoc(doc(alice, 'incidents/incident01/reports/r4'), report({ id: 'r4', ...es, noteLang: 'fr' })));
  });

  it('rejects reports that carry photos, raw notes or personal names', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(alice, 'incidents/incident01/reports/r1'), report({ photos: ['data:image/jpeg;base64,AAAA'] })));
    await assertFails(setDoc(doc(alice, 'incidents/incident01/reports/r1'), report({ note: 'Maria Lopez 732-555-0142' })));
    await assertFails(
      setDoc(doc(alice, 'incidents/incident01/reports/r1'), report({ triage: { ...report().triage, personalNames: ['Maria Lopez'] } })),
    );
  });

  it('accepts a team-laptop result on an awaiting report (ai.via, the assessment, the redacted note), never its names', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    const ref = doc(alice, 'incidents/incident01/reports/r1');
    // Saved with "Keep on device": the place and its status only.
    const { triage: _none, ...awaiting } = report({ noteRedacted: '', ai: { status: 'awaiting', reason: 'Saved on this device' } });
    void _none;
    await assertSucceeds(setDoc(ref, awaiting));
    // The result from the team laptop, as sanitizeForStorage writes it (no personalNames).
    const ai = { status: 'done', source: 'on_device', ms: 1100, reason: 'Gemini Nano on a team laptop. The photos went there by file, never to the cloud.', via: 'team_laptop' };
    await assertSucceeds(updateDoc(ref, { triage: report().triage, noteRedacted: 'Water about 2 ft in the living room. [person] (78) uses an oxygen concentrator.', ai, updatedAt: 2 }));
    await assertFails(updateDoc(ref, { triage: { ...report().triage, personalNames: ['Maria'] }, updatedAt: 3 }));
  });

  it("accepts the volunteer's call on an awaiting report (a level and needs), never free text with it (run 39)", async () => {
    const alice = env.authenticatedContext('alice').firestore();
    const ref = doc(alice, 'incidents/incident01/reports/r1');
    const { triage: _none, ...awaiting } = report({ noteRedacted: '', ai: { status: 'awaiting', reason: 'Saved on this device' } });
    void _none;
    await assertSucceeds(setDoc(ref, awaiting));
    const call = { level: 'major', needs: ['trapped', 'mobility_assistance'], by: 'alice', at: 2 };
    await assertSucceeds(updateDoc(ref, { call, updatedAt: 2 }));
    await assertFails(updateDoc(ref, { call: { ...call, note: 'Maria Lopez is upstairs' }, updatedAt: 3 }));
    await assertFails(updateDoc(ref, { call: { ...call, level: 'x'.repeat(40) }, updatedAt: 3 }));
    await assertFails(updateDoc(ref, { call: 'major, trapped', updatedAt: 3 }));
    // Only the app's own words: a name can't ride in as a level or a need.
    await assertFails(updateDoc(ref, { call: { ...call, level: 'Maria Lopez' }, updatedAt: 3 }));
    await assertFails(updateDoc(ref, { call: { ...call, needs: ['trapped', 'Maria is upstairs'] }, updatedAt: 3 }));
    await assertFails(updateDoc(ref, { call: { ...call, by: 'Maria Lopez' }, updatedAt: 3 }));
  });

  it('rejects impersonation and cross-incident writes', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(alice, 'incidents/incident01/reports/r1'), report({ authorUid: 'bob' })));
    await assertFails(setDoc(doc(alice, 'incidents/incident01/reports/r1'), report({ incidentId: 'other' })));
    await assertFails(setDoc(doc(alice, 'incidents/incident01/reports/r2'), report()));
  });

  it('lets a teammate verify a report but not take authorship', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => setDoc(doc(ctx.firestore(), 'incidents/incident01/reports/r1'), report()));
    const bob = env.authenticatedContext('bob').firestore();
    await assertSucceeds(updateDoc(doc(bob, 'incidents/incident01/reports/r1'), { verified: { by: 'bob', at: 2, aiLevel: 'major' }, updatedAt: 2 }));
    await assertFails(updateDoc(doc(bob, 'incidents/incident01/reports/r1'), { authorUid: 'bob' }));
  });

  it('allows situation reports for the incident, never edits', async () => {
    const alice = env.authenticatedContext('alice').firestore();
    const s = { id: 's1', incidentId: 'incident01', createdAt: 1, markdown: '## Situation', source: 'in_cloud', reportCount: 1, includedCount: 1, ms: 1 };
    await assertSucceeds(setDoc(doc(alice, 'incidents/incident01/sitreps/s1'), s));
    await assertFails(updateDoc(doc(alice, 'incidents/incident01/sitreps/s1'), { markdown: 'edited' }));
  });
});
