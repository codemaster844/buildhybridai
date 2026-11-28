import { describe, expect, it } from 'vitest';
import {
  currentStep,
  doneCount,
  FRESH_TOUR,
  loadTour,
  NO_FACTS,
  offlinePhase,
  onAssessed,
  onConnectivity,
  onSitrepDone,
  onView,
  stepDone,
  stepNumber,
  TOUR_STEPS,
  type TourFacts,
} from '../../src/ui/tourState';

/** Replays app events the way Tour.tsx feeds them in. */
function play(events: (['assess', string, boolean] | ['online', boolean] | ['sitrep'] | ['view', string])[], f: TourFacts = NO_FACTS): TourFacts {
  for (const e of events) {
    if (e[0] === 'assess') f = onAssessed(f, e[1], e[2]);
    else if (e[0] === 'online') f = onConnectivity(f, e[1]);
    else if (e[0] === 'sitrep') f = onSitrepDone(f);
    else f = onView(f, e[1]);
  }
  return f;
}

describe('quick tour', () => {
  it('starts at step 1 with nothing done', () => {
    expect(currentStep(NO_FACTS)).toBe('assess');
    expect(doneCount(NO_FACTS)).toBe(0);
    expect(TOUR_STEPS.map((s) => stepDone(s, NO_FACTS))).toEqual([false, false, false, false]);
  });

  it('walks the intended path: assess, offline + back, SITREP, Hybrid AI', () => {
    let f = play([['assess', 'r1', true]]);
    expect(f).toMatchObject({ assessed: true, reportId: 'r1', offlineAssessed: false });
    expect(currentStep(f)).toBe('offline');
    expect(offlinePhase(f, true)).toBe('go');
    expect(offlinePhase(f, false)).toBe('assess');

    f = play([['online', false], ['assess', 'r2', false]], f);
    expect(f).toMatchObject({ reportId: 'r1', offlineAssessed: true, offlineReportId: 'r2', backOnline: false });
    expect(offlinePhase(f, false)).toBe('reconnect');
    expect(currentStep(f)).toBe('offline'); // not done until the signal is back

    f = play([['online', true]], f);
    expect(stepDone('offline', f)).toBe(true);
    expect(currentStep(f)).toBe('command');

    f = play([['sitrep']], f);
    expect(currentStep(f)).toBe('inspect');
    f = play([['view', 'hybrid']], f);
    expect(currentStep(f)).toBeNull();
    expect(doneCount(f)).toBe(4);
  });

  it('names the step at hand by its place, even when a later step was done first', () => {
    const f = play([['assess', 'r1', true], ['view', 'command'], ['sitrep']]);
    expect(doneCount(f)).toBe(2);
    expect(currentStep(f)).toBe('offline');
    expect(stepNumber(currentStep(f)!)).toBe(2);
    expect(TOUR_STEPS.map(stepNumber)).toEqual([1, 2, 3, 4]);
  });

  it('a first assessment made with no signal counts for steps 1 and 2 at once', () => {
    const f = play([['assess', 'r1', false]]);
    expect(f).toMatchObject({ assessed: true, reportId: 'r1', offlineAssessed: true, offlineReportId: 'r1' });
    expect(currentStep(f)).toBe('offline');
    expect(currentStep(play([['online', true]], f))).toBe('command');
  });

  it('only a reconnect after an offline assessment completes step 2', () => {
    const f = play([['assess', 'r1', true], ['online', true], ['online', false], ['online', true]]);
    expect(f.backOnline).toBe(false);
    expect(currentStep(f)).toBe('offline');
  });

  it('later assessments never replace the reports the result lines point at', () => {
    const f = play([['assess', 'r1', true], ['assess', 'r2', false], ['online', true], ['assess', 'r3', false]]);
    expect(f).toMatchObject({ reportId: 'r1', offlineReportId: 'r2', backOnline: true });
  });

  it('opening Hybrid AI counts only once it is the step at hand', () => {
    expect(play([['view', 'hybrid']]).inspected).toBe(false);
    expect(play([['assess', 'r1', true], ['view', 'hybrid']]).inspected).toBe(false);
    expect(play([['view', 'command'], ['sitrep']]).sitrep).toBe(true); // a SITREP done early still counts
  });

  it('returns the same object when nothing changed (no needless writes)', () => {
    const f = play([['assess', 'r1', true]]);
    expect(onConnectivity(f, true)).toBe(f);
    expect(onView(f, 'field')).toBe(f);
    const s = onSitrepDone(f);
    expect(onSitrepDone(s)).toBe(s);
  });

  it('loads saved progress and falls back to a fresh tour on anything odd', () => {
    const store = (v: string | null) => ({ getItem: () => v });
    expect(loadTour(store(null))).toEqual(FRESH_TOUR);
    expect(loadTour(store('{not json'))).toEqual(FRESH_TOUR);
    expect(loadTour(store(JSON.stringify({ v: 2, view: 'open', facts: {} })))).toEqual(FRESH_TOUR);
    expect(loadTour(store(JSON.stringify({ v: 1, view: 'sideways', facts: {} })))).toEqual(FRESH_TOUR);
    expect(
      loadTour({
        getItem: () => {
          throw new Error('SecurityError'); // sandboxed frame
        },
      }),
    ).toEqual(FRESH_TOUR);

    const saved = loadTour(store(JSON.stringify({ v: 1, view: 'min', facts: { assessed: true, reportId: 'r1', sitrep: 'yes', extra: 1 } })));
    expect(saved).toEqual({ v: 1, view: 'min', facts: { ...NO_FACTS, assessed: true, reportId: 'r1' } });
  });
});
