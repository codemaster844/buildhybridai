import type { Incident, Report, Sitrep, SyncState, Triage } from './model';
import { keepQuotes, withoutQuotes } from './evidence';

/**
 * Storage boundary shared by every backend (no Firebase imports here, so the static demo build
 * can use it without bundling Firestore).
 */

/** A report plus where it is in the sync pipeline. */
export interface ReportView extends Report {
  sync: SyncState;
  /**
   * When the report reached the team (run 54): Firestore's server time for the write (`serverCreatedAt`,
   * which resolves when an offline write syncs), or the demo's simulated sync. Never written by a client,
   * and absent on seeded, sample and handed-off reports, so nothing fictional counts as having arrived.
   */
  reachedAt?: number;
  /** A practice report from the fictional sample teams: only in this browser, never uploaded. */
  sample?: boolean;
  /** Imported from a hand-off file: read-only here, never uploaded from this device. */
  handoff?: boolean;
}

/**
 * The incident's latest reports that each device lists and counts (Command, the situation report).
 * A device's own reports outside it come from `watchOwnReports`, so a report still waiting on this
 * device never drops out of My reports or the background pass when the team files more than this.
 */
export const REPORT_WINDOW = 500;

/** Newest first. */
export const byNewest = (a: { createdAt: number }, b: { createdAt: number }) => b.createdAt - a.createdAt;

export interface Repo {
  /** The incident's latest `REPORT_WINDOW` reports, newest first; `full` when there may be older ones. */
  watchReports(incidentId: string, cb: (reports: ReportView[], full: boolean) => void): () => void;
  /** This user's own reports in the incident, older ones included, newest first. Calls back `[]` if it can't listen. */
  watchOwnReports(incidentId: string, uid: string, cb: (reports: ReportView[]) => void): () => void;
  watchSitreps(incidentId: string, cb: (sitreps: Sitrep[]) => void): () => void;
  /** Resolves once written to the local cache; server sync happens in the background. */
  saveReport(report: Report): Promise<void>;
  updateReport(incidentId: string, id: string, patch: Partial<Report>): Promise<void>;
  saveSitrep(sitrep: Sitrep): Promise<void>;
  getIncident(id: string): Promise<Incident | null>;
  createIncident(incident: Incident): Promise<void>;
}

function stripNames(t: Triage | undefined): Omit<Triage, 'personalNames'> | undefined {
  if (!t) return undefined;
  const { personalNames: _drop, ...rest } = t;
  void _drop;
  return rest;
}

/**
 * The longest text firestore.rules accepts (`isStr(…, n)`; a unit test reads them from the rules).
 * Nothing in the UI limits what a volunteer types, and redaction makes a note longer ("Al" becomes
 * "[person]"), so every write is cut to fit here rather than refused by the rules after the fact.
 */
export const STORED_MAX = { area: 200, noteRedacted: 4000, noteEnglish: 4000, sitrepMarkdown: 20000 } as const;

/** At most `max` UTF-16 units, cut between characters and marked with "…" when cut. */
export function fitText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--; // never split an emoji's surrogate pair
  return `${text.slice(0, end).trimEnd()}…`;
}

/**
 * The privacy boundary for storage: personal names (used only for local redaction) never reach
 * Firestore, and text fits the rules' limits. Applied to every write.
 */
export function sanitizeForStorage<T extends Partial<Report>>(r: T): T {
  const out: Record<string, unknown> = { ...r };
  // The server's time (run 54), read back from `serverCreatedAt`: a client never writes it.
  delete out.reachedAt;
  const note = typeof r.noteRedacted === 'string' ? fitText(r.noteRedacted, STORED_MAX.noteRedacted) : undefined;
  if (note !== undefined) out.noteRedacted = note;
  if (typeof r.noteEnglish === 'string') out.noteEnglish = fitText(r.noteEnglish, STORED_MAX.noteEnglish);
  // Run 87: a quote goes only with the note it is in, word for word (src/data/evidence.ts). A patch without the
  // note keeps the quotes checked when the note was stored; a second opinion's are never shown, so never kept.
  if (r.triage) out.triage = stripNames(note === undefined ? r.triage : keepQuotes(r.triage, note));
  if (r.secondOpinion) out.secondOpinion = { ...r.secondOpinion, triage: stripNames(withoutQuotes(r.secondOpinion.triage)) };
  if (typeof r.area === 'string') out.area = fitText(r.area, STORED_MAX.area);
  return out as T;
}

/** A situation report as stored: its text fits the rules' limit (the model's length isn't capped). */
export function sitrepForStorage(s: Sitrep): Sitrep {
  return { ...s, markdown: fitText(s.markdown, STORED_MAX.sitrepMarkdown) };
}

export function hydrateTriage(t: Partial<Triage> | undefined): Triage | undefined {
  return t ? ({ personalNames: [], ...t } as Triage) : undefined;
}

/** In-memory repo for UI tests and the e2e harness's offline paths. */
export class MemoryRepo implements Repo {
  reports = new Map<string, ReportView>();
  sitreps: Sitrep[] = [];
  incidents = new Map<string, Incident>();
  private watchers = new Set<() => void>();
  private sitrepWatchers = new Set<() => void>();

  /** `window`: how many of the incident's latest reports `watchReports` gives (tests use a small one). */
  constructor(private readonly window = REPORT_WINDOW) {}

  watchReports(incidentId: string, cb: (reports: ReportView[], full: boolean) => void) {
    const emit = () => {
      const all = [...this.reports.values()].filter((r) => r.incidentId === incidentId).sort(byNewest);
      cb(all.slice(0, this.window), all.length >= this.window);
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
    this.reports.set(report.id, { ...(sanitizeForStorage(report) as Report), triage: hydrateTriage(sanitizeForStorage(report).triage), sync: 'synced', reachedAt: Date.now() });
    this.watchers.forEach((w) => w());
  }
  async updateReport(_incidentId: string, id: string, patch: Partial<Report>) {
    const cur = this.reports.get(id);
    if (!cur) return;
    const clean = sanitizeForStorage(patch);
    this.reports.set(id, { ...cur, ...clean, triage: hydrateTriage(clean.triage ?? cur.triage), updatedAt: Date.now() });
    this.watchers.forEach((w) => w());
  }
  async saveSitrep(s: Sitrep) {
    this.sitreps.push(sitrepForStorage(s));
    this.sitrepWatchers.forEach((w) => w());
  }
  async getIncident(id: string) {
    return this.incidents.get(id) ?? null;
  }
  async createIncident(i: Incident) {
    this.incidents.set(i.id, i);
  }
}
