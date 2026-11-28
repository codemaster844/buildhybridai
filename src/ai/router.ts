import { ROUTE_TEXT, type RouteText } from './routeText';
import type { Consent, DeviceAvailability, HybridMode, RouteContext, RoutePlan, TaskKind, TaskMeta } from './types';

/**
 * Lantern's hybrid router.
 *
 * A pure function: (what we want to run, current device/network/policy state) -> a plan.
 * It never performs inference. The plan's `mode` is handed to Firebase AI Logic
 * (`getGenerativeModel(ai, { mode })`), which makes the final on-device/in-cloud call and
 * reports where it actually ran via `response.inferenceSource`.
 *
 * Two invariants the router guarantees (and the tests enforce):
 *  1. Photos never reach the cloud unless the effective consent is "granted". When consent is
 *     missing we use ONLY_ON_DEVICE, never PREFER_ON_DEVICE, because PREFER_ON_DEVICE silently
 *     sends the request to the cloud whenever the device model is not ready.
 *  2. Every plan carries a one-line reason a volunteer can understand, in their interface
 *     language (`ctx.lang`, English by default; texts in routeText.ts).
 */

interface TaskProfile {
  /** Preferred mode, usually from the Remote Config policy. */
  preference: (ctx: RouteContext) => HybridMode;
  /** Persistent work (a saved report) can wait; interactive work cannot. */
  deferrable: boolean;
  enabled?: (ctx: RouteContext) => boolean;
  disabledReason?: (t: RouteText) => string;
  /** Cloud override is ignored for tasks that only make sense locally. */
  ignoreCloudOverride?: boolean;
}

const PROFILES: Record<TaskKind, TaskProfile> = {
  triage: { preference: (c) => c.policy.triageMode, deferrable: true },
  extract: {
    // Runs on every pause in typing: only on-device is fast, free and private enough.
    preference: () => 'only_on_device',
    deferrable: false,
    enabled: (c) => c.policy.liveExtract,
    disabledReason: (t) => t.extractOff,
    ignoreCloudOverride: true,
  },
  sitrep: { preference: (c) => c.policy.sitrepMode, deferrable: false },
  secondOpinion: { preference: () => 'only_in_cloud', deferrable: false },
};

export const DEVICE_MAX_IMAGES = 3;

export function deviceStateText(d: DeviceAvailability, lang: RouteContext['lang'] = 'en'): string {
  return ROUTE_TEXT[lang].device[d];
}

/** Combine the user's choice with the policy. Requests without photos need no consent. */
export function effectiveConsent(ctx: RouteContext, photos: number): Consent {
  if (photos === 0) return 'granted';
  if (ctx.policy.cloudPhotoPolicy === 'never') return 'denied';
  if (ctx.policy.cloudPhotoPolicy === 'allow') return 'granted';
  return ctx.photoConsent;
}

export function planRoute(meta: TaskMeta, ctx: RouteContext): RoutePlan {
  const profile = PROFILES[meta.kind];
  const { policy } = ctx;
  const photos = meta.photos;
  const deviceReady = ctx.device === 'available';
  const underLimit = ctx.cloudCallsUsed < policy.cloudCallsPerSession;
  const cloudOk = ctx.online && underLimit;
  const consent = effectiveConsent(ctx, photos);
  const cloudPermitted = cloudOk && consent === 'granted';
  const cloudNeedsAsk = cloudOk && consent === 'unknown';
  const photosMayLeave = (mode: HybridMode) => photos > 0 && mode !== 'only_on_device';

  const t = ROUTE_TEXT[ctx.lang ?? 'en'];
  const deviceText = t.device[ctx.device];
  const cloudText = !ctx.online ? t.cloud.offline : !underLimit ? t.cloud.limit : t.cloud.available;
  const stayLocal = t.stayLocal(photos);
  // Gemini Nano can still get ready on this device (Chrome has it, not downloaded or downloading).
  const canGetReady = ctx.device === 'downloadable' || ctx.device === 'downloading';

  const notRunnable = (reason: string): RoutePlan => ({
    decision: profile.deferrable ? 'defer' : 'unavailable',
    reason,
    photosMayLeaveDevice: false,
  });
  const askConsent = (lead: string): RoutePlan => ({
    decision: 'needs_consent',
    reason: t.askConsent(lead, photos),
    lead,
    photosMayLeaveDevice: true,
  });
  const consentBlockedReason = policy.cloudPhotoPolicy === 'never' ? t.consentBlocked.policy : t.consentBlocked.user;
  // Who said yes, for the reason's words: under the team's `allow` policy nobody was asked, so never claim the person's consent.
  const photoYes = photos === 0 ? null : policy.cloudPhotoPolicy === 'allow' ? 'team' : 'you';

  if (profile.enabled && !profile.enabled(ctx)) {
    return { decision: 'unavailable', reason: profile.disabledReason?.(t) ?? t.disabled, photosMayLeaveDevice: false };
  }

  // Item budgets (situation report): on-device context is small, so the device budget is tighter.
  const items = meta.items ?? 0;
  const deviceBudget = meta.items !== undefined ? { maxItems: policy.maxDeviceSitrepItems } : { maxImages: DEVICE_MAX_IMAGES };
  const cloudBudget = meta.items !== undefined ? { maxItems: policy.maxCloudSitrepItems } : { maxImages: DEVICE_MAX_IMAGES };
  const fitsDevice = meta.items === undefined || items <= policy.maxDeviceSitrepItems;

  // ---- Testing overrides (Hybrid inspector) ----
  if (ctx.override === 'device') {
    if (!deviceReady) return notRunnable(t.forcedDeviceBut(deviceText));
    return {
      decision: 'run',
      mode: 'only_on_device',
      expected: 'on_device',
      reason: t.forcedDevice(stayLocal),
      budget: deviceBudget,
      photosMayLeaveDevice: false,
    };
  }
  if (ctx.override === 'cloud' && !profile.ignoreCloudOverride) {
    if (!cloudOk) return notRunnable(t.forcedCloudBut(cloudText));
    if (consent === 'unknown') return askConsent(t.forcedCloudLead);
    if (consent === 'denied') return notRunnable(t.forcedCloudBut(consentBlockedReason));
    return {
      decision: 'run',
      mode: 'only_in_cloud',
      expected: 'in_cloud',
      reason: t.forcedCloud,
      budget: cloudBudget,
      photosMayLeaveDevice: photos > 0,
    };
  }

  const pref = profile.preference(ctx);

  switch (pref) {
    case 'only_on_device': {
      if (deviceReady) {
        return {
          decision: 'run',
          mode: 'only_on_device',
          expected: 'on_device',
          reason: meta.kind === 'extract' ? t.extractLive : t.policyDevice(stayLocal),
          budget: deviceBudget,
          photosMayLeaveDevice: false,
        };
      }
      if (meta.kind === 'extract') {
        return {
          decision: 'unavailable',
          reason: t.extractNeeds(deviceText),
          photosMayLeaveDevice: false,
        };
      }
      return notRunnable(t.policyDeviceWait(deviceText));
    }

    case 'prefer_on_device': {
      if (deviceReady) {
        if (cloudPermitted && policy.runtimeFallback) {
          return {
            decision: 'run',
            mode: 'prefer_on_device',
            expected: 'on_device',
            reason: t.deviceReadyRetry(stayLocal),
            budget: deviceBudget,
            fallback: {
              mode: 'only_in_cloud',
              on: 'device_error',
              reason: t.deviceFailedCloud,
              budget: cloudBudget,
            },
            photosMayLeaveDevice: photos > 0,
          };
        }
        return {
          decision: 'run',
          mode: 'only_on_device',
          expected: 'on_device',
          reason: t.deviceReady(stayLocal),
          budget: deviceBudget,
          photosMayLeaveDevice: false,
        };
      }
      if (cloudPermitted) {
        return {
          decision: 'run',
          mode: 'only_in_cloud',
          expected: 'in_cloud',
          reason: t.usingCloud(deviceText, photoYes),
          budget: cloudBudget,
          photosMayLeaveDevice: photosMayLeave('only_in_cloud'),
        };
      }
      if (cloudNeedsAsk) return askConsent(capitalize(deviceText));
      if (cloudOk) return notRunnable(t.blockedSaved(deviceText, consentBlockedReason, canGetReady));
      if (ctx.online || !underLimit) return notRunnable(t.waitOnline(cloudText, deviceText));
      // Offline: say what reconnecting will do, from the consent the online plan above uses (cloudPermitted,
      // cloudNeedsAsk, blockedSaved), so the card's promise and the card after reconnecting agree.
      return notRunnable(
        t.waitOffline(cloudText, deviceText, {
          reconnect: consent === 'granted' ? 'runs' : consent === 'unknown' ? 'asks' : 'blocked',
          photos,
          ready: canGetReady,
          blocked: consentBlockedReason,
        }),
      );
    }

    case 'prefer_in_cloud': {
      if (cloudPermitted) {
        if (deviceReady && fitsDevice) {
          // Cloud first with Lantern's own fallback, not the SDK's PREFER_IN_CLOUD. That one falls
          // back only when the first call throws a network or HTTP error: not on a timeout, nor on
          // a stream that breaks partway. And its failed cloud leg never reaches the app, so the
          // receipt and the ledger couldn't count a request (photos included) that reached the
          // server (tests/integration/firebaseEngine.test.ts, "cloud first").
          return {
            decision: 'run',
            mode: 'only_in_cloud',
            expected: 'in_cloud',
            reason: t.cloudFirst,
            budget: cloudBudget,
            fallback: {
              mode: 'only_on_device',
              on: 'cloud_error',
              reason: t.cloudFailedDevice,
              budget: deviceBudget,
            },
            photosMayLeaveDevice: photos > 0,
          };
        }
        if (deviceReady) {
          return {
            decision: 'run',
            mode: 'only_in_cloud',
            expected: 'in_cloud',
            reason: t.largeInput(items, policy.maxDeviceSitrepItems),
            budget: cloudBudget,
            fallback: {
              mode: 'only_on_device',
              on: 'cloud_error',
              reason: t.cloudFailedRedraft(policy.maxDeviceSitrepItems),
              budget: deviceBudget,
            },
            photosMayLeaveDevice: photos > 0,
          };
        }
        return {
          decision: 'run',
          mode: 'only_in_cloud',
          expected: 'in_cloud',
          reason: t.cloudPlain(deviceText),
          budget: cloudBudget,
          photosMayLeaveDevice: photos > 0,
        };
      }
      if (deviceReady) {
        const why = !cloudOk ? capitalize(cloudText) : capitalize(consentBlockedReason);
        const trimmedTo = meta.items !== undefined && !fitsDevice ? policy.maxDeviceSitrepItems : null;
        return {
          decision: 'run',
          mode: 'only_on_device',
          expected: 'on_device',
          reason: t.draftingOnDevice(why, trimmedTo, stayLocal),
          budget: deviceBudget,
          photosMayLeaveDevice: false,
        };
      }
      if (cloudNeedsAsk) return askConsent(t.cloudPreferredLead);
      return notRunnable(t.bothDown(cloudText, deviceText));
    }

    case 'only_in_cloud': {
      if (cloudPermitted) {
        return {
          decision: 'run',
          mode: 'only_in_cloud',
          expected: 'in_cloud',
          reason: meta.kind === 'secondOpinion' ? t.secondOpinion(photos, photoYes) : t.policyCloud,
          budget: cloudBudget,
          photosMayLeaveDevice: photos > 0,
        };
      }
      if (cloudNeedsAsk) return askConsent(meta.kind === 'secondOpinion' ? t.secondOpinionLead : t.policyCloudLead);
      if (cloudOk) return notRunnable(t.needsCloudBut(consentBlockedReason));
      return notRunnable(t.needsCloudBut(cloudText));
    }
  }
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
