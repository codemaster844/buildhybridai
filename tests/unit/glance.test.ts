import { describe, expect, it } from 'vitest';
import { GLANCE_ROWS, inferenceModeName, type GlanceCheck, type GlanceRow } from '../../src/ai/glance';
import { DEFAULT_POLICY } from '../../src/ai/policy';
import { planRoute } from '../../src/ai/router';
import type { Consent, DeviceAvailability, RouteContext, TaskMeta } from '../../src/ai/types';

/**
 * The "hybrid at a glance" picture (gallery, README, video) must say what the router does.
 * Every claim is run through planRoute() with the default Remote Config policy.
 */
const meta = (row: GlanceRow): TaskMeta =>
  row.kind === 'sitrep' ? { kind: 'sitrep', photos: 0, items: 5 } : { kind: row.kind, photos: row.kind === 'extract' ? 0 : 1 };

const ctx = (c: Pick<GlanceCheck, 'device' | 'online' | 'consent'>): RouteContext => ({
  online: c.online,
  device: c.device === 'ready' ? 'available' : 'unsupported',
  photoConsent: c.consent ?? 'unknown',
  override: 'auto',
  cloudCallsUsed: 0,
  policy: DEFAULT_POLICY,
});

describe('hybrid at a glance (src/ai/glance.ts) matches the router', () => {
  it('covers each AI task exactly once', () => {
    expect(GLANCE_ROWS.map((r) => r.kind).sort()).toEqual(['extract', 'secondOpinion', 'sitrep', 'triage']);
  });

  for (const row of GLANCE_ROWS) {
    describe(row.task, () => {
      it.each(row.checks.map((c) => [`${c.device}, ${c.online ? 'online' : 'offline'}, consent ${c.consent ?? 'unknown'}`, c] as const))(
        '%s',
        (_label, check) => {
          const plan = planRoute(meta(row), ctx(check));
          expect(plan.decision).toBe(check.plan.decision);
          expect(plan.mode).toBe(check.plan.mode);
          expect(plan.fallback?.mode).toBe(check.plan.fallback);
        },
      );

      it('the solid box is where it runs with the model ready and a signal', () => {
        const normal = row.checks.find((c) => c.device === 'ready' && c.online && c.plan.decision === 'run');
        const plan = planRoute(meta(row), ctx(normal ?? { device: 'ready', online: true, consent: 'granted' }));
        expect(plan.expected).toBe(row.home === 'device' ? 'on_device' : 'in_cloud');
      });

      it('every InferenceMode drawn on the box is one the router plans for this task', () => {
        const planned = new Set(row.checks.map((c) => c.plan.mode));
        for (const m of row.modes) expect(planned, inferenceModeName(m)).toContain(m);
      });
    });
  }

  it('"never" means never: no state sends live extraction anywhere but the device', () => {
    const row = GLANCE_ROWS.find((r) => r.other.link === 'never')!;
    const devices: DeviceAvailability[] = ['available', 'downloading', 'downloadable', 'unavailable', 'unsupported'];
    const consents: Consent[] = ['granted', 'denied', 'unknown'];
    for (const device of devices)
      for (const online of [true, false])
        for (const photoConsent of consents)
          for (const override of ['auto', 'device', 'cloud'] as const)
            for (const cloudPhotoPolicy of ['ask', 'allow', 'never'] as const) {
              const plan = planRoute(meta(row), { ...ctx({ device: 'ready', online }), device, photoConsent, override, policy: { ...DEFAULT_POLICY, cloudPhotoPolicy } });
              if (plan.decision === 'run') expect(plan.mode).toBe('only_on_device');
              expect(plan.fallback).toBeUndefined();
            }
  });

  it('"consent" rows never plan photos to the cloud before a yes', () => {
    for (const row of GLANCE_ROWS.filter((r) => r.other.link === 'consent'))
      for (const device of ['ready', 'none'] as const)
        for (const online of [true, false]) {
          const plan = planRoute(meta(row), ctx({ device, online, consent: 'unknown' }));
          expect(plan.photosMayLeaveDevice && plan.decision === 'run', `${row.task} ${device} ${online}`).toBe(false);
        }
  });

  it('"offline" rows still run with no signal when the model is ready', () => {
    for (const row of GLANCE_ROWS.filter((r) => r.other.link === 'offline')) {
      const plan = planRoute(meta(row), ctx({ device: 'ready', online: false }));
      expect(plan).toMatchObject({ decision: 'run', expected: 'on_device' });
    }
  });

  it('writes modes the way the SDK names them', () => {
    expect(inferenceModeName('prefer_on_device')).toBe('PREFER_ON_DEVICE');
    expect(inferenceModeName('only_in_cloud')).toBe('ONLY_IN_CLOUD');
  });
});
