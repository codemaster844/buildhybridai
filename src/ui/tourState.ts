import { signal } from '@preact/signals';

/**
 * Quick tour: four steps that walk a first-time visitor (a judge, a new volunteer) through the
 * moments that matter, in the real UI, checking each one off from what actually happened:
 *
 *   1. assess   – assess a home (on-device when Gemini Nano is ready)
 *   2. offline  – lose the signal, assess again, then watch it sync when the signal returns
 *   3. command  – the coordinator's situation report, written in the cloud from de-identified lines
 *   4. inspect  – the receipts and the privacy ledger on the Hybrid AI view
 *
 * This file is the pure part (facts → step), so it can be tested without a browser. Tour.tsx
 * renders it and feeds it facts.
 */

export type TourStep = 'assess' | 'offline' | 'command' | 'inspect';
export const TOUR_STEPS: readonly TourStep[] = ['assess', 'offline', 'command', 'inspect'];

export interface TourFacts {
  /** A home was assessed (or saved for later) during the tour. */
  assessed: boolean;
  /** The first such report, for the result line. */
  reportId?: string;
  /** A home was assessed while offline. */
  offlineAssessed: boolean;
  offlineReportId?: string;
  /** The signal came back after that offline assessment. */
  backOnline: boolean;
  /** A situation report finished. */
  sitrep: boolean;
  /** The Hybrid AI view was opened once the first three steps were done. */
  inspected: boolean;
}

/** open: the full card. min: one slim row. hidden: gone until "Quick tour" in the footer. */
export type TourView = 'open' | 'min' | 'hidden';

export interface TourState {
  v: 1;
  view: TourView;
  facts: TourFacts;
}

export const NO_FACTS: TourFacts = { assessed: false, offlineAssessed: false, backOnline: false, sitrep: false, inspected: false };
export const FRESH_TOUR: TourState = { v: 1, view: 'open', facts: NO_FACTS };

export function stepDone(step: TourStep, f: TourFacts): boolean {
  switch (step) {
    case 'assess':
      return f.assessed;
    case 'offline':
      return f.offlineAssessed && f.backOnline;
    case 'command':
      return f.sitrep;
    case 'inspect':
      return f.inspected;
  }
}

/** The first step not done yet, or null when the tour is complete. */
export function currentStep(f: TourFacts): TourStep | null {
  return TOUR_STEPS.find((s) => !stepDone(s, f)) ?? null;
}

export function stepNumber(step: TourStep): number {
  return TOUR_STEPS.indexOf(step) + 1;
}

export function doneCount(f: TourFacts): number {
  return TOUR_STEPS.filter((s) => stepDone(s, f)).length;
}

/** The open tour's first screen, until a step is done, carries its lead: what Lantern is and where its AI runs. */
export function tourLeadShowing(t: TourState = tour.value): boolean {
  return t.view === 'open' && doneCount(t.facts) === 0;
}

/** Step 2 has three moments: go offline, assess with no signal, bring the signal back. */
export type OfflinePhase = 'go' | 'assess' | 'reconnect';
export function offlinePhase(f: TourFacts, online: boolean): OfflinePhase {
  if (f.offlineAssessed) return 'reconnect';
  return online ? 'go' : 'assess';
}

// ---------- fact updates (pure) ----------

/** A report was created; `online` is the connectivity when Assess was pressed. */
export function onAssessed(f: TourFacts, reportId: string, online: boolean): TourFacts {
  const next: TourFacts = f.assessed ? { ...f } : { ...f, assessed: true, reportId };
  if (!online && !f.offlineAssessed) return { ...next, offlineAssessed: true, offlineReportId: reportId, backOnline: false };
  return next;
}

export function onConnectivity(f: TourFacts, online: boolean): TourFacts {
  return online && f.offlineAssessed && !f.backOnline ? { ...f, backOnline: true } : f;
}

export function onSitrepDone(f: TourFacts): TourFacts {
  return f.sitrep ? f : { ...f, sitrep: true };
}

/** Opening Hybrid AI counts once it is the step at hand (its ledger then has something to show). */
export function onView(f: TourFacts, view: string): TourFacts {
  return view === 'hybrid' && currentStep(f) === 'inspect' ? { ...f, inspected: true } : f;
}

// ---------- persistence ----------

const KEY = 'lantern.tour.v1';

function parse(raw: string | null): TourState {
  try {
    const s = JSON.parse(raw ?? 'null') as Partial<TourState> | null;
    if (s && s.v === 1 && (s.view === 'open' || s.view === 'min' || s.view === 'hidden') && s.facts && typeof s.facts === 'object') {
      const f = s.facts;
      return {
        v: 1,
        view: s.view,
        facts: {
          assessed: f.assessed === true,
          reportId: typeof f.reportId === 'string' ? f.reportId : undefined,
          offlineAssessed: f.offlineAssessed === true,
          offlineReportId: typeof f.offlineReportId === 'string' ? f.offlineReportId : undefined,
          backOnline: f.backOnline === true,
          sitrep: f.sitrep === true,
          inspected: f.inspected === true,
        },
      };
    }
  } catch {
    /* fall through */
  }
  return FRESH_TOUR;
}

export function loadTour(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): TourState {
  try {
    return parse(storage?.getItem(KEY) ?? null);
  } catch {
    return FRESH_TOUR; // storage can throw in sandboxed frames
  }
}

function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export const tour = signal<TourState>(loadTour());

export function setTour(next: TourState) {
  tour.value = next;
  try {
    safeStorage()?.setItem(KEY, JSON.stringify(next));
  } catch {
    /* lasts for this visit only */
  }
}

export function updateFacts(fn: (f: TourFacts) => TourFacts) {
  const facts = fn(tour.value.facts);
  if (facts !== tour.value.facts) setTour({ ...tour.value, facts });
}

export function setTourView(view: TourView) {
  if (view !== tour.value.view) setTour({ ...tour.value, view });
}

/** The visitor picked another view from the tab bar: an open card folds to its row, and stays folded (run 59). */
export function leaveTourLanding() {
  if (tour.value.view === 'open') setTourView('min');
}

/** Start over (footer link, demo reset). */
export function restartTour() {
  setTour(FRESH_TOUR);
}
