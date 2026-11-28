// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../../src/ai/policy';
import { planRoute } from '../../src/ai/router';
import { ROUTE_TEXT } from '../../src/ai/routeText';
import type { Consent, DeviceAvailability, RouteContext, RoutePlan, TaskKind } from '../../src/ai/types';
import { DAMAGE_LEVELS, HAZARDS, LABELS, NEEDS, STRUCTURE_TYPES } from '../../src/data/model';
import { count, damageHint, L, label, setUiLang, uiLang } from '../../src/i18n';

const DEVICES: DeviceAvailability[] = ['available', 'downloading', 'downloadable', 'unavailable', 'unsupported'];
const CONSENTS: Consent[] = ['granted', 'denied', 'unknown'];
const KINDS: TaskKind[] = ['triage', 'extract', 'sitrep', 'secondOpinion'];

/** Every plan the router can make: devices × network × consent × policy × overrides × tasks × photo counts. */
function allPlans(lang: 'en' | 'es'): { key: string; plan: RoutePlan }[] {
  const out: { key: string; plan: RoutePlan }[] = [];
  for (const device of DEVICES)
    for (const online of [true, false])
      for (const photoConsent of CONSENTS)
        for (const cloudPhotoPolicy of ['ask', 'allow', 'never'] as const)
          for (const triageMode of ['prefer_on_device', 'only_on_device', 'prefer_in_cloud', 'only_in_cloud'] as const)
            for (const sitrepMode of ['prefer_in_cloud', 'only_on_device'] as const)
              for (const override of ['auto', 'device', 'cloud'] as const)
                for (const liveExtract of [true, false])
                  for (const cloudCallsUsed of [0, 999])
                    for (const kind of KINDS)
                      for (const photos of kind === 'sitrep' || kind === 'extract' ? [0] : [1, 2]) {
                        const ctx: RouteContext = {
                          online,
                          device,
                          photoConsent,
                          override,
                          cloudCallsUsed,
                          lang,
                          policy: { ...DEFAULT_POLICY, cloudPhotoPolicy, triageMode, sitrepMode, liveExtract },
                        };
                        const items = kind === 'sitrep' ? [3, 500] : [undefined];
                        for (const n of items) {
                          const meta = { kind, photos, ...(n !== undefined ? { items: n } : {}) };
                          out.push({ key: JSON.stringify({ ...ctx, policy: undefined, meta }), plan: planRoute(meta, ctx) });
                        }
                      }
  return out;
}

// Words that only appear in the English texts (the Spanish ones keep product names: Gemini, Firebase AI Logic).
const ENGLISH = /\b(the|and|with|photos?|device|cloud|ready|saved|policy|runs?|send|model|offline|report|retried|failed|forced|testing|needs?|you)\b/i;

describe('router reasons in Spanish (routeText.ts)', () => {
  const en = allPlans('en');
  const es = allPlans('es');

  it('covers every branch: the grid yields many distinct reasons', () => {
    expect(new Set(en.map((p) => p.plan.reason)).size).toBeGreaterThan(40);
  });

  it('the language changes only the words, never the decision, mode, fallback or photo rule', () => {
    es.forEach(({ plan }, i) => {
      const { reason: _a, lead: _b, fallback: fa, ...rest } = plan;
      const { reason: _c, lead: _d, fallback: fb, ...restEn } = en[i].plan;
      expect(rest, en[i].key).toEqual(restEn);
      expect(fa && { ...fa, reason: '' }, en[i].key).toEqual(fb && { ...fb, reason: '' });
    });
  });

  it('every Spanish reason (and fallback reason) is in Spanish', () => {
    for (const { key, plan } of es) {
      for (const text of [plan.reason, plan.fallback?.reason].filter(Boolean) as string[]) {
        expect(text, key).not.toMatch(ENGLISH);
        expect(text.trim().length).toBeGreaterThan(8);
      }
    }
  });

  it('a consent plan carries its lead, which the reason starts with, in both languages', () => {
    for (const { key, plan } of [...en, ...es]) {
      if (plan.decision !== 'needs_consent') {
        expect(plan.lead, key).toBeUndefined();
        continue;
      }
      expect(plan.lead, key).toBeTruthy();
      expect(plan.reason.startsWith(`${plan.lead}. `), key).toBe(true);
      // Run 97: a hint, not a question with no button (the dialog asks).
      expect(plan.reason, key).toMatch(/(asks before sending|pregunta antes de enviar) .+\.$/);
      expect(plan.reason, key).not.toMatch(/[?¿]/);
    }
  });

  it('agrees in number: 1 foto se queda, 2 fotos se quedan', () => {
    expect(ROUTE_TEXT.es.stayLocal(1)).toBe(' — 1 foto se queda en este dispositivo');
    expect(ROUTE_TEXT.es.stayLocal(2)).toBe(' — 2 fotos se quedan en este dispositivo');
    expect(ROUTE_TEXT.es.stayLocal(0)).toBe('');
    expect(ROUTE_TEXT.en.stayLocal(1)).toBe(' — 1 photo stays on this device');
  });
});

describe('interface language (src/i18n.ts)', () => {
  afterEach(() => setUiLang('en'));

  it('defaults to English, switches, and remembers the choice', () => {
    expect(uiLang.value).toBe('en');
    expect(L('Field', 'Campo')).toBe('Field');
    setUiLang('es');
    expect(L('Field', 'Campo')).toBe('Campo');
    expect(document.documentElement.lang).toBe('es');
    expect(localStorage.getItem('lantern.uiLang.v1')).toBe('es');
  });

  it('pluralizes', () => {
    setUiLang('es');
    expect(count(1, ['person', 'people'], ['persona', 'personas'])).toBe('1 persona');
    expect(count(3, ['person', 'people'], ['persona', 'personas'])).toBe('3 personas');
  });

  it('has a Spanish name for every damage level, structure, hazard and need, and English stays the stored vocabulary', () => {
    const keys = [...DAMAGE_LEVELS, ...STRUCTURE_TYPES, ...HAZARDS, ...NEEDS];
    for (const k of keys) expect(label(k)).toBe(LABELS[k]);
    setUiLang('es');
    for (const k of keys) {
      expect(label(k), k).toBeTruthy();
      expect(label(k), k).not.toBe(LABELS[k]);
    }
    for (const l of DAMAGE_LEVELS) expect(damageHint(l)).not.toMatch(/\b(the|and|or|damage)\b/i);
  });
});
