import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../../src/ai/policy';
import { effectiveConsent, planRoute } from '../../src/ai/router';
import type { Consent, DeviceAvailability, RouteContext, RoutingPolicy, TaskMeta } from '../../src/ai/types';

function ctx(over: Omit<Partial<RouteContext>, 'policy'> & { policy?: Partial<RoutingPolicy> } = {}): RouteContext {
  return {
    online: true,
    device: 'available',
    photoConsent: 'unknown',
    override: 'auto',
    cloudCallsUsed: 0,
    ...over,
    policy: { ...DEFAULT_POLICY, ...(over.policy ?? {}) },
  };
}

const triage = (photos = 2): TaskMeta => ({ kind: 'triage', photos });
const DEVICE_STATES: DeviceAvailability[] = ['available', 'downloading', 'downloadable', 'unavailable', 'unsupported'];
const CONSENTS: Consent[] = ['granted', 'denied', 'unknown'];

describe('router: photo privacy invariant', () => {
  it('never plans a mode that can reach the cloud with photos unless consent is effectively granted', () => {
    for (const device of DEVICE_STATES)
      for (const online of [true, false])
        for (const photoConsent of CONSENTS)
          for (const cloudPhotoPolicy of ['ask', 'allow', 'never'] as const)
            for (const triageMode of ['prefer_on_device', 'only_on_device', 'prefer_in_cloud', 'only_in_cloud'] as const)
              for (const override of ['auto', 'device', 'cloud'] as const)
                for (const kind of ['triage', 'secondOpinion'] as const) {
                  const c = ctx({ device, online, photoConsent, override, policy: { cloudPhotoPolicy, triageMode } });
                  const plan = planRoute({ kind, photos: 2 }, c);
                  const consent = effectiveConsent(c, 2);
                  if (plan.decision === 'run' && consent !== 'granted') {
                    expect(plan.mode, JSON.stringify({ device, online, photoConsent, cloudPhotoPolicy, triageMode, override, kind })).toBe(
                      'only_on_device',
                    );
                    expect(plan.fallback).toBeUndefined();
                    expect(plan.photosMayLeaveDevice).toBe(false);
                  }
                }
  });

  it("says whose yes sent the photos: under the team's allow policy never the person's consent, under ask the person's", () => {
    const personal = { en: /photo consent given|with your consent/, es: /con permiso para las fotos|con su permiso/ };
    const team = { en: /the team's policy allows photos|allowed by the team's policy/, es: /la política del equipo permite las fotos|permitida por la política del equipo/ };
    let teamSaid = 0;
    let personSaid = 0;
    for (const device of DEVICE_STATES)
      for (const photoConsent of CONSENTS)
        for (const cloudPhotoPolicy of ['ask', 'allow', 'never'] as const)
          for (const triageMode of ['prefer_on_device', 'only_on_device', 'prefer_in_cloud', 'only_in_cloud'] as const)
            for (const kind of ['triage', 'secondOpinion'] as const)
              for (const photos of [0, 1, 2])
                for (const lang of ['en', 'es'] as const) {
                  const plan = planRoute({ kind, photos }, ctx({ device, photoConsent, lang, policy: { cloudPhotoPolicy, triageMode } }));
                  const why = JSON.stringify({ device, photoConsent, cloudPhotoPolicy, triageMode, kind, photos, lang, reason: plan.reason });
                  if (cloudPhotoPolicy === 'allow') expect(plan.reason, why).not.toMatch(personal[lang]);
                  else expect(plan.reason, why).not.toMatch(team[lang]);
                  if (photos === 0) expect(plan.reason, why).not.toMatch(cloudPhotoPolicy === 'allow' ? team[lang] : personal[lang]);
                  if (team[lang].test(plan.reason)) teamSaid++;
                  if (personal[lang].test(plan.reason)) personSaid++;
                }
    // Both wordings are reached, so the checks above aren't vacuous.
    expect(teamSaid).toBeGreaterThan(0);
    expect(personSaid).toBeGreaterThan(0);
    expect(planRoute(triage(1), ctx({ device: 'unsupported', policy: { cloudPhotoPolicy: 'allow' } })).reason).toBe(
      "Using the cloud because this browser has no built-in model (the team's policy allows photos).",
    );
    expect(planRoute(triage(1), ctx({ device: 'unsupported', photoConsent: 'granted' })).reason).toBe('Using the cloud because this browser has no built-in model (photo consent given).');
  });

  it("never hands the SDK PREFER_IN_CLOUD, whose failed cloud leg the app can't see: cloud first is ONLY_IN_CLOUD with Lantern's own fallback", () => {
    let cloudFirst = 0;
    for (const device of DEVICE_STATES)
      for (const online of [true, false])
        for (const photoConsent of CONSENTS)
          for (const mode of ['prefer_on_device', 'only_on_device', 'prefer_in_cloud', 'only_in_cloud'] as const)
            for (const override of ['auto', 'device', 'cloud'] as const)
              for (const kind of ['triage', 'extract', 'sitrep', 'secondOpinion'] as const)
                for (const items of [3, 85]) {
                  const c = ctx({ device, online, photoConsent, override, policy: { triageMode: mode, sitrepMode: mode } });
                  const plan = planRoute({ kind, photos: kind === 'sitrep' || kind === 'extract' ? 0 : 1, items: kind === 'sitrep' ? items : undefined }, c);
                  expect(plan.mode).not.toBe('prefer_in_cloud');
                  expect(plan.fallback?.mode).not.toBe('prefer_in_cloud');
                  if ((kind === 'triage' || kind === 'sitrep') && mode === 'prefer_in_cloud' && override === 'auto' && device === 'available' && plan.decision === 'run' && plan.mode === 'only_in_cloud') {
                    expect(plan.fallback?.mode).toBe('only_on_device');
                    cloudFirst++;
                  }
                }
    expect(cloudFirst).toBeGreaterThan(0);
  });

  it('every plan carries a reason', () => {
    for (const device of DEVICE_STATES)
      for (const online of [true, false])
        for (const kind of ['triage', 'extract', 'sitrep', 'secondOpinion'] as const) {
          const plan = planRoute({ kind, photos: kind === 'sitrep' || kind === 'extract' ? 0 : 1, items: kind === 'sitrep' ? 10 : undefined }, ctx({ device, online }));
          expect(plan.reason.length).toBeGreaterThan(10);
        }
  });
});

describe('router: triage (prefer on-device)', () => {
  it('runs ONLY_ON_DEVICE when the model is ready and consent is unknown — photos stay local', () => {
    const plan = planRoute(triage(), ctx());
    expect(plan).toMatchObject({ decision: 'run', mode: 'only_on_device', expected: 'on_device', photosMayLeaveDevice: false });
    expect(plan.reason).toMatch(/2 photos stay on this device/);
    expect(planRoute(triage(1), ctx()).reason).toMatch(/1 photo stays on this device/);
  });

  it('uses PREFER_ON_DEVICE with a cloud fallback only after consent', () => {
    const plan = planRoute(triage(), ctx({ photoConsent: 'granted' }));
    expect(plan.mode).toBe('prefer_on_device');
    expect(plan.fallback).toMatchObject({ mode: 'only_in_cloud', on: 'device_error' });
  });

  it('drops the cloud fallback when runtime fallback is disabled by Remote Config', () => {
    const plan = planRoute(triage(), ctx({ photoConsent: 'granted', policy: { runtimeFallback: false } }));
    expect(plan.mode).toBe('only_on_device');
    expect(plan.fallback).toBeUndefined();
  });

  it('asks for consent when the model is not ready and the cloud is reachable', () => {
    const plan = planRoute(triage(1), ctx({ device: 'downloadable' }));
    expect(plan.decision).toBe('needs_consent');
    expect(plan.reason).toMatch(/not downloaded yet.*Lantern asks before sending 1 photo to Gemini in the cloud\.$/);
  });

  it('runs in the cloud once consent is granted', () => {
    const plan = planRoute(triage(1), ctx({ device: 'unsupported', photoConsent: 'granted' }));
    expect(plan).toMatchObject({ decision: 'run', mode: 'only_in_cloud', expected: 'in_cloud', photosMayLeaveDevice: true });
  });

  it('defers (saves for later) when offline and the model is not ready', () => {
    const plan = planRoute(triage(), ctx({ device: 'downloading', online: false }));
    expect(plan.decision).toBe('defer');
    expect(plan.reason).toMatch(/Offline and on-device model still downloading/);
  });

  it('defers when consent is denied and the model is not ready', () => {
    const plan = planRoute(triage(), ctx({ device: 'downloadable', photoConsent: 'denied' }));
    expect(plan.decision).toBe('defer');
  });

  it('respects cloud_photo_policy=never even if the user said yes', () => {
    const plan = planRoute(triage(), ctx({ device: 'unsupported', photoConsent: 'granted', policy: { cloudPhotoPolicy: 'never' } }));
    expect(plan.decision).toBe('defer');
    expect(plan.reason).toMatch(/policy keeps photos on device/);
  });

  it('cloud_photo_policy=allow skips the question', () => {
    const plan = planRoute(triage(), ctx({ device: 'unsupported', policy: { cloudPhotoPolicy: 'allow' } }));
    expect(plan).toMatchObject({ decision: 'run', mode: 'only_in_cloud' });
  });

  it('works offline on-device (the core promise)', () => {
    const plan = planRoute(triage(), ctx({ online: false, photoConsent: 'granted' }));
    expect(plan).toMatchObject({ decision: 'run', mode: 'only_on_device', expected: 'on_device' });
  });

  it('a note-only report needs no consent', () => {
    const plan = planRoute(triage(0), ctx({ device: 'unsupported' }));
    expect(plan).toMatchObject({ decision: 'run', mode: 'only_in_cloud' });
  });

  it('stops using the cloud at the session cap', () => {
    const plan = planRoute(triage(0), ctx({ device: 'unsupported', cloudCallsUsed: 60 }));
    expect(plan.decision).toBe('defer');
    expect(plan.reason).toMatch(/Session cloud limit reached.*next session/);
  });

  it('honours a Remote Config switch to only_on_device', () => {
    const plan = planRoute(triage(), ctx({ device: 'downloadable', photoConsent: 'granted', policy: { triageMode: 'only_on_device' } }));
    expect(plan.decision).toBe('defer');
  });
});

describe('router: an offline save says what reconnecting will do', () => {
  // The card's promise while offline must match the plan made for the same report once online: the
  // background pass after a reconnect uses that plan, and the card then shows its sentence instead.
  it('for every device that is not ready, consent, photo policy and photo count, in both languages', () => {
    for (const device of DEVICE_STATES.filter((d) => d !== 'available'))
      for (const photoConsent of CONSENTS)
        for (const cloudPhotoPolicy of ['ask', 'allow', 'never'] as const)
          for (const photos of [0, 1, 2])
            for (const lang of ['en', 'es'] as const) {
              const offline = planRoute(triage(photos), ctx({ device, online: false, photoConsent, lang, policy: { cloudPhotoPolicy } }));
              const online = planRoute(triage(photos), ctx({ device, online: true, photoConsent, lang, policy: { cloudPhotoPolicy } }));
              const why = JSON.stringify({ device, photoConsent, cloudPhotoPolicy, photos, lang, reason: offline.reason });
              expect(offline.decision, why).toBe('defer');
              const runs = lang === 'en' ? /AI runs automatically when you reconnect/ : /la IA se ejecuta sola al reconectar/;
              const asks = lang === 'en' ? /once you reconnect, sending the photos? to the cloud needs your yes: press Try now\./ : /al reconectar, enviar (la foto|las fotos) a la nube requiere su sí: pulse Intentar ahora\./;
              if (online.decision === 'run') expect(offline.reason, why).toMatch(runs);
              else if (online.decision === 'needs_consent') expect(offline.reason, why).toMatch(asks);
              else {
                expect(online.decision, why).toBe('defer');
                expect(offline.reason, why).not.toMatch(lang === 'en' ? /reconnect/ : /reconectar/);
              }
              // Gemini Nano can still get ready here only while it is downloadable or downloading.
              const ready = lang === 'en' ? /or the model is ready|once Gemini Nano is ready/ : /o cuando el modelo esté listo|cuando Gemini Nano esté listo/;
              if (device === 'downloadable' || device === 'downloading') expect(offline.reason, why).toMatch(ready);
              else expect(offline.reason, why).not.toMatch(ready);
            }
  });

  it('a photo kept on the device where no model can get ready points to the team laptop, online or not; where one can, to Gemini Nano', () => {
    for (const online of [true, false]) {
      const kept = planRoute(triage(1), ctx({ device: 'unsupported', online, photoConsent: 'denied' }));
      expect(kept.reason).toMatch(/Saved — (you chose to keep photos on this device, so )?to assess it without the cloud, use a team laptop\.$/);
      expect(kept.reason).not.toMatch(/model is ready|reconnect/);
      expect(planRoute(triage(1), ctx({ device: 'unavailable', online, photoConsent: 'denied', lang: 'es' })).reason).toMatch(/para evaluarlo sin la nube, use una laptop del equipo\.$/);
    }
    expect(planRoute(triage(1), ctx({ device: 'downloadable', photoConsent: 'denied' })).reason).toMatch(/Saved — analyzes on-device when the model is ready\.$/);
  });

  it('a photo after a one-time yes (consent unknown again): needs a yes once online, said in the same words', () => {
    expect(planRoute(triage(1), ctx({ device: 'downloadable', online: false })).reason).toBe(
      'Offline and on-device model not downloaded yet. Saved — once you reconnect, sending the photo to the cloud needs your yes: press Try now. Or Lantern assesses it here once Gemini Nano is ready.',
    );
    expect(planRoute(triage(2), ctx({ device: 'unsupported', online: false, lang: 'es' })).reason).toBe(
      'Sin conexión y este navegador no tiene un modelo integrado. Guardado: al reconectar, enviar las fotos a la nube requiere su sí: pulse Intentar ahora.',
    );
    expect(planRoute(triage(1), ctx({ device: 'unsupported', online: false, photoConsent: 'granted' })).reason).toBe(
      'Offline and this browser has no built-in model. Saved — AI runs automatically when you reconnect.',
    );
  });
});

describe('router: live extraction (device only)', () => {
  it('runs on-device only', () => {
    expect(planRoute({ kind: 'extract', photos: 0 }, ctx())).toMatchObject({ decision: 'run', mode: 'only_on_device' });
  });
  it('is unavailable without the model — never goes to the cloud per keystroke', () => {
    const plan = planRoute({ kind: 'extract', photos: 0 }, ctx({ device: 'unsupported', override: 'cloud' }));
    expect(plan.decision).toBe('unavailable');
  });
  it('can be switched off by Remote Config', () => {
    expect(planRoute({ kind: 'extract', photos: 0 }, ctx({ policy: { liveExtract: false } })).decision).toBe('unavailable');
  });
});

describe('router: situation report (prefer cloud)', () => {
  const sitrep = (items: number): TaskMeta => ({ kind: 'sitrep', photos: 0, items });

  it("runs cloud first as ONLY_IN_CLOUD with its own on-device fallback (not the SDK's PREFER_IN_CLOUD) when the input fits the device", () => {
    const plan = planRoute(sitrep(12), ctx());
    expect(plan).toMatchObject({ decision: 'run', mode: 'only_in_cloud', expected: 'in_cloud' });
    expect(plan.budget?.maxItems).toBe(200);
    expect(plan.fallback).toMatchObject({ mode: 'only_on_device', on: 'cloud_error', budget: { maxItems: 30 } });
  });

  it('sends large inputs to the cloud in full with an explicit trimmed on-device fallback', () => {
    const plan = planRoute(sitrep(85), ctx());
    expect(plan.mode).toBe('only_in_cloud');
    expect(plan.budget?.maxItems).toBe(200);
    expect(plan.fallback).toMatchObject({ mode: 'only_on_device', on: 'cloud_error', budget: { maxItems: 30 } });
  });

  it('drafts on-device when offline', () => {
    const plan = planRoute(sitrep(85), ctx({ online: false }));
    expect(plan).toMatchObject({ decision: 'run', mode: 'only_on_device' });
    expect(plan.reason).toMatch(/Offline — drafting on-device from the 30 most urgent/);
  });

  it('is unavailable offline without a model', () => {
    expect(planRoute(sitrep(5), ctx({ online: false, device: 'unsupported' })).decision).toBe('unavailable');
  });

  it('uses ONLY_IN_CLOUD when no model is present', () => {
    expect(planRoute(sitrep(5), ctx({ device: 'unavailable' }))).toMatchObject({ mode: 'only_in_cloud' });
  });

  it('can be flipped to prefer on-device by Remote Config', () => {
    const plan = planRoute(sitrep(5), ctx({ policy: { sitrepMode: 'prefer_on_device' } }));
    expect(plan).toMatchObject({ mode: 'prefer_on_device', fallback: { mode: 'only_in_cloud', on: 'device_error' } });
  });
});

describe('router: second opinion & overrides', () => {
  it('second opinion asks before sending photos', () => {
    expect(planRoute({ kind: 'secondOpinion', photos: 2 }, ctx()).decision).toBe('needs_consent');
    expect(planRoute({ kind: 'secondOpinion', photos: 2 }, ctx({ photoConsent: 'granted' }))).toMatchObject({ mode: 'only_in_cloud' });
  });
  it('second opinion is unavailable offline', () => {
    expect(planRoute({ kind: 'secondOpinion', photos: 2 }, ctx({ online: false, photoConsent: 'granted' })).decision).toBe('unavailable');
  });
  it('forced device override requires a ready model', () => {
    expect(planRoute(triage(), ctx({ override: 'device', device: 'downloadable' })).decision).toBe('defer');
    expect(planRoute(triage(), ctx({ override: 'device' }))).toMatchObject({ mode: 'only_on_device' });
  });
  it('forced cloud override still asks for photo consent', () => {
    expect(planRoute(triage(), ctx({ override: 'cloud' })).decision).toBe('needs_consent');
    expect(planRoute(triage(), ctx({ override: 'cloud', photoConsent: 'granted' }))).toMatchObject({ mode: 'only_in_cloud' });
  });
});
