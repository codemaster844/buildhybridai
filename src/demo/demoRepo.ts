import type { Incident, Report, Sitrep } from '../data/model';
import { REPORT_WINDOW, byNewest, hydrateTriage, sanitizeForStorage, sitrepForStorage, type Repo, type ReportView } from '../data/repoCore';

/**
 * Demo-mode Repo: stands in for Firestore with no backend.
 *
 * Like Firestore's offline cache, every write lands locally at once as "waiting to sync"; while
 * the app is online it flips to "synced" a moment later, and while offline it waits until the
 * connection returns. The same privacy boundary applies (sanitizeForStorage strips names).
 * State is kept in this browser (localStorage) so a reload doesn't lose the walkthrough.
 */

export interface DemoSnapshot {
  v: 1;
  seededAt: number;
  incident: Incident;
  reports: ReportView[];
  sitreps: Sitrep[];
  /** Whether the scripted teammate report has arrived yet. */
  teammateArrived: boolean;
}

export interface DemoRepoOptions {
  isOnline: () => boolean;
  /** Persist a snapshot (called after every change). */
  save?: (s: DemoSnapshot) => void;
  /** Milliseconds between a write and its simulated server acknowledgement. */
  ackMs?: number;
}

export class DemoRepo implements Repo {
  private reports = new Map<string, ReportView>();
  private sitreps: Sitrep[] = [];
  private watchers = new Set<() => void>();
  private sitrepWatchers = new Set<() => void>();
  private ackTimer: ReturnType<typeof setTimeout> | undefined;
  readonly ackMs: number;

  constructor(
    private snapshot: DemoSnapshot,
    private readonly opts: DemoRepoOptions,
  ) {
    this.ackMs = opts.ackMs ?? 900;
    this.load(snapshot);
  }

  private load(s: DemoSnapshot) {
    this.snapshot = s;
    this.reports = new Map(s.reports.map((r) => [r.id, r]));
    this.sitreps = [...s.sitreps];
  }

  get incident(): Incident {
    return this.snapshot.incident;
  }

  get teammateArrived(): boolean {
    return this.snapshot.teammateArrived;
  }

  /** Replace everything (used by "Reset demo"). */
  replace(s: DemoSnapshot) {
    clearTimeout(this.ackTimer);
    this.load(s);
    this.changed();
    this.sitrepWatchers.forEach((w) => w());
    this.persist();
  }

  private persist() {
    this.snapshot = { ...this.snapshot, reports: [...this.reports.values()], sitreps: this.sitreps };
    this.opts.save?.(this.snapshot);
  }

  private changed() {
    this.watchers.forEach((w) => w());
  }

  /** Simulated server acknowledgement for everything still pending, if we're online. */
  kick(delay = this.ackMs) {
    clearTimeout(this.ackTimer);
    this.ackTimer = setTimeout(() => {
      if (!this.opts.isOnline()) return;
      let any = false;
      for (const [id, r] of this.reports) {
        if (r.sync === 'pending') {
          // Run 54: as Firestore's server time for the write, the first sync is when it reached the team.
          this.reports.set(id, { ...r, sync: 'synced', reachedAt: r.reachedAt ?? Date.now() });
          any = true;
        }
      }
      if (any) {
        this.changed();
        this.persist();
      }
    }, delay);
  }

  /** A teammate's report arriving through the (simulated) realtime listener. */
  receive(report: ReportView) {
    this.reports.set(report.id, { ...report, sync: 'synced' });
    this.snapshot = { ...this.snapshot, teammateArrived: true };
    this.changed();
    this.persist();
  }

  pendingCount(): number {
    let n = 0;
    for (const r of this.reports.values()) if (r.sync === 'pending') n++;
    return n;
  }

  watchReports(incidentId: string, cb: (reports: ReportView[], full: boolean) => void) {
    const emit = () => {
      const all = [...this.reports.values()].filter((r) => r.incidentId === incidentId).sort(byNewest);
      cb(all.slice(0, REPORT_WINDOW), all.length >= REPORT_WINDOW);
    };
    this.watchers.add(emit);
    emit();
    return () => void this.watchers.delete(emit);
  }

  watchOwnReports(incidentId: string, uid: string, cb: (reports: ReportView[]) => void) {
    const emit = () => cb([...this.reports.values()].filter((r) => r.incidentId === incidentId && r.authorUid === uid).sort(byNewest));
    this.watchers.add(emit);
    emit();
    return () => void this.watchers.delete(emit);
  }

  watchSitreps(incidentId: string, cb: (s: Sitrep[]) => void) {
    const emit = () => cb(this.sitreps.filter((s) => s.incidentId === incidentId).sort((a, b) => b.createdAt - a.createdAt));
    this.sitrepWatchers.add(emit);
    emit();
    return () => void this.sitrepWatchers.delete(emit);
  }

  async saveReport(report: Report) {
    const clean = sanitizeForStorage(report);
    this.reports.set(report.id, { ...clean, triage: hydrateTriage(clean.triage), sync: 'pending' });
    this.changed();
    this.persist();
    this.kick();
  }

  async updateReport(_incidentId: string, id: string, patch: Partial<Report>) {
    const cur = this.reports.get(id);
    if (!cur) return;
    const clean = sanitizeForStorage(patch);
    this.reports.set(id, {
      ...cur,
      ...clean,
      triage: hydrateTriage(clean.triage ?? cur.triage),
      secondOpinion: clean.secondOpinion ? { ...clean.secondOpinion, triage: hydrateTriage(clean.secondOpinion.triage)! } : cur.secondOpinion,
      updatedAt: Date.now(),
      sync: 'pending',
    });
    this.changed();
    this.persist();
    this.kick();
  }

  async saveSitrep(s: Sitrep) {
    this.sitreps.push(sitrepForStorage(s));
    this.sitrepWatchers.forEach((w) => w());
    this.persist();
  }

  async getIncident(id: string) {
    return id === this.snapshot.incident.id ? this.snapshot.incident : null;
  }

  async createIncident(i: Incident) {
    this.snapshot = { ...this.snapshot, incident: i };
    this.persist();
  }
}
