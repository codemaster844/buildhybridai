import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
  type Query,
} from 'firebase/firestore';
import type { Incident, Report, Sitrep } from './model';
import { REPORT_WINDOW, byNewest, hydrateTriage, sanitizeForStorage, sitrepForStorage, type ReportView } from './repoCore';

export { MemoryRepo, hydrateTriage, sanitizeForStorage, type Repo, type ReportView } from './repoCore';
import type { Repo } from './repoCore';

export class FirestoreRepo implements Repo {
  private errors = new Map<string, string>();
  private listeners = new Set<() => void>();

  constructor(private readonly db: Firestore) {}

  private reportsCol(incidentId: string) {
    return collection(this.db, 'incidents', incidentId, 'reports');
  }

  watchReports(incidentId: string, cb: (reports: ReportView[], full: boolean) => void): () => void {
    const q = query(this.reportsCol(incidentId), orderBy('createdAt', 'desc'), limit(REPORT_WINDOW));
    return this.watch(q, 'reports', (reports) => cb(reports, reports.length >= REPORT_WINDOW));
  }

  /** An equality filter alone, so Firestore's automatic single-field index serves it (no composite index to deploy); sorted here. */
  watchOwnReports(incidentId: string, uid: string, cb: (reports: ReportView[]) => void): () => void {
    const q = query(this.reportsCol(incidentId), where('authorUid', '==', uid));
    return this.watch(q, 'own reports', (reports) => cb(reports.sort(byNewest)), () => cb([]));
  }

  private watch(q: Query, name: string, cb: (reports: ReportView[]) => void, onError?: () => void): () => void {
    let latest: ReportView[] = [];
    const emit = () => cb(latest.map((r) => (this.errors.has(r.id) ? { ...r, sync: 'error' as const } : r)));
    this.listeners.add(emit);
    const unsub = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snap) => {
        latest = snap.docs.map((d) => {
          const data = d.data() as Report & { serverCreatedAt?: { toMillis(): number } | null };
          // Run 54: when it reached the team. Null while the write waits on this device (Firestore's
          // default for an unresolved server timestamp), so a waiting report hasn't arrived yet.
          const reachedAt = data.serverCreatedAt?.toMillis?.();
          return {
            ...data,
            ...(reachedAt !== undefined ? { reachedAt } : {}),
            id: d.id,
            triage: hydrateTriage(data.triage),
            secondOpinion: data.secondOpinion ? { ...data.secondOpinion, triage: hydrateTriage(data.secondOpinion.triage)! } : undefined,
            sync: d.metadata.hasPendingWrites ? 'pending' : 'synced',
          } satisfies ReportView;
        });
        emit();
      },
      (err) => {
        console.warn(`[lantern] ${name} listener error`, err.code);
        onError?.();
      },
    );
    return () => {
      unsub();
      this.listeners.delete(emit);
    };
  }

  watchSitreps(incidentId: string, cb: (sitreps: Sitrep[]) => void): () => void {
    return onSnapshot(
      query(collection(this.db, 'incidents', incidentId, 'sitreps'), orderBy('createdAt', 'desc'), limit(20)),
      (snap) => cb(snap.docs.map((d) => ({ ...(d.data() as Sitrep), id: d.id }))),
      (err) => console.warn('[lantern] sitreps listener error', err.code),
    );
  }

  private track(id: string, p: Promise<unknown>) {
    // Don't await server acknowledgement (it never comes while offline); surface rule failures.
    p.then(() => {
      if (this.errors.delete(id)) this.listeners.forEach((l) => l());
    }).catch((e: { code?: string }) => {
      this.errors.set(id, e?.code ?? 'error');
      this.listeners.forEach((l) => l());
    });
  }

  async saveReport(report: Report): Promise<void> {
    const ref = doc(this.reportsCol(report.incidentId), report.id);
    this.track(report.id, setDoc(ref, { ...sanitizeForStorage(report), serverCreatedAt: serverTimestamp() }));
  }

  async updateReport(incidentId: string, id: string, patch: Partial<Report>): Promise<void> {
    const ref = doc(this.reportsCol(incidentId), id);
    this.track(id, updateDoc(ref, { ...sanitizeForStorage(patch), updatedAt: Date.now() }));
  }

  async saveSitrep(sitrep: Sitrep): Promise<void> {
    const ref = doc(this.db, 'incidents', sitrep.incidentId, 'sitreps', sitrep.id);
    setDoc(ref, sitrepForStorage(sitrep)).catch((e) => console.warn('[lantern] sitrep save failed', e?.code));
  }

  async getIncident(id: string): Promise<Incident | null> {
    try {
      const snap = await getDoc(doc(this.db, 'incidents', id));
      return snap.exists() ? ({ ...(snap.data() as Incident), id: snap.id } as Incident) : null;
    } catch {
      return null;
    }
  }

  async createIncident(incident: Incident): Promise<void> {
    setDoc(doc(this.db, 'incidents', incident.id), incident).catch((e) => console.warn('[lantern] incident save failed', e?.code));
  }
}
