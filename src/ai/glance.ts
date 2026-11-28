import type { Consent, HybridMode, RoutePlan, TaskKind } from './types';

/**
 * "Hybrid at a glance": Lantern's four AI tasks and where each one runs, in words a judge can take
 * in at once. It is drawn in the Devpost gallery (docs/gallery/02-hybrid-at-a-glance.jpg, which the
 * README also shows) and as a card in the walkthrough video (scripts/glanceHtml.ts renders it).
 *
 * Pure data, not used by the app at runtime. tests/unit/glance.test.ts runs every `checks` entry
 * through planRoute() with the default Remote Config policy, so the picture cannot drift from the
 * router: if a route changes, the test fails until the words here change too.
 */

export type Lane = 'device' | 'cloud';

/** How the other lane relates to the task: never used, only after the volunteer's yes, or when the signal is gone. */
export type GlanceLink = 'never' | 'consent' | 'offline';

export interface GlanceCheck {
  /** `ready`: Gemini Nano is downloaded and available. `none`: this browser has no built-in model. */
  device: 'ready' | 'none';
  online: boolean;
  /** The volunteer's answer for photos (default: not asked yet). */
  consent?: Consent;
  /** What the router must plan. `fallback` is the planned runtime fallback's mode, if any. */
  plan: { decision: RoutePlan['decision']; mode?: HybridMode; fallback?: HybridMode };
}

export interface GlanceRow {
  kind: TaskKind;
  task: string;
  /** Input → output, short. */
  io: string;
  /** Where the task normally runs (the solid box). */
  home: Lane;
  /** `InferenceMode`s drawn on the solid box, in order. */
  modes: HybridMode[];
  /** One line on the solid box: why it runs there. */
  why: string;
  /** The other lane (the dashed box) and how the task gets there, if ever. */
  other: { link: GlanceLink; text: string };
  checks: GlanceCheck[];
}

export const GLANCE_TITLE = 'Four AI tasks. Each one runs where it should.';
export const GLANCE_SUB = 'One Firebase AI Logic model per task. Lantern’s router picks its InferenceMode for every request.';

export const GLANCE_LANES: Record<Lane, { name: string; sub: string }> = {
  device: { name: 'On this device', sub: 'Gemini Nano in desktop Chrome · offline · private · free' },
  cloud: { name: 'In the cloud', sub: 'Gemini via Firebase AI Logic · bigger model · App Check' },
};

export const GLANCE_ROWS: GlanceRow[] = [
  {
    kind: 'extract',
    task: 'Live extraction',
    io: 'note → people, needs, hazards, names, while you type',
    home: 'device',
    modes: ['only_on_device'],
    why: 'Every pause in typing. Only on-device is instant, free and private enough.',
    other: { link: 'never', text: 'Never sent. No model? The hints just stay hidden.' },
    checks: [
      { device: 'ready', online: true, plan: { decision: 'run', mode: 'only_on_device' } },
      { device: 'ready', online: false, plan: { decision: 'run', mode: 'only_on_device' } },
      { device: 'none', online: true, plan: { decision: 'unavailable' } },
    ],
  },
  {
    kind: 'triage',
    task: 'Photo triage',
    io: 'photos + note → FEMA damage report (JSON)',
    home: 'device',
    modes: ['prefer_on_device', 'only_on_device'],
    why: 'Private, works with no signal. ONLY_ON_DEVICE until the volunteer says yes.',
    other: { link: 'consent', text: 'Cloud fallback only after a yes. Otherwise saved: assessed here later, or on a team laptop.' },
    checks: [
      { device: 'ready', online: true, plan: { decision: 'run', mode: 'only_on_device' } },
      { device: 'ready', online: true, consent: 'granted', plan: { decision: 'run', mode: 'prefer_on_device', fallback: 'only_in_cloud' } },
      { device: 'ready', online: false, plan: { decision: 'run', mode: 'only_on_device' } },
      { device: 'none', online: true, plan: { decision: 'needs_consent' } },
      { device: 'none', online: true, consent: 'granted', plan: { decision: 'run', mode: 'only_in_cloud' } },
      { device: 'none', online: true, consent: 'denied', plan: { decision: 'defer' } },
      { device: 'none', online: false, plan: { decision: 'defer' } },
    ],
  },
  {
    kind: 'secondOpinion',
    task: 'Second opinion',
    io: 'same photos → a bigger model, when confidence is low',
    home: 'cloud',
    modes: ['only_in_cloud'],
    why: 'A larger model for the cases Gemini Nano is unsure about.',
    other: { link: 'consent', text: 'Asks first. Photos stay here until the volunteer agrees.' },
    checks: [
      { device: 'ready', online: true, plan: { decision: 'needs_consent' } },
      { device: 'ready', online: true, consent: 'granted', plan: { decision: 'run', mode: 'only_in_cloud' } },
      { device: 'ready', online: false, consent: 'granted', plan: { decision: 'unavailable' } },
    ],
  },
  {
    kind: 'sitrep',
    task: 'Situation report',
    io: 'de-identified lines → streamed SITREP for the coordinator',
    home: 'cloud',
    modes: ['only_in_cloud'],
    why: 'The big picture needs the bigger model and longer context.',
    other: { link: 'offline', text: 'No signal, or the cloud fails? Drafted on-device, from fewer lines.' },
    checks: [
      { device: 'ready', online: true, plan: { decision: 'run', mode: 'only_in_cloud', fallback: 'only_on_device' } },
      { device: 'ready', online: false, plan: { decision: 'run', mode: 'only_on_device' } },
      { device: 'none', online: true, plan: { decision: 'run', mode: 'only_in_cloud' } },
    ],
  },
];

/** What crosses the network, and the Firebase pieces around the router. */
export const GLANCE_FOOTER = [
  { icon: 'shield', text: 'Crossing to the cloud: de-identified lines, and photos only with a yes' },
  { icon: 'layers', text: 'Remote Config tunes every route live, no redeploy' },
  { icon: 'sync', text: 'Firestore syncs redacted reports when the signal returns' },
] as const;

/** Firebase AI Logic's own name for a mode, as written in code (`InferenceMode.PREFER_ON_DEVICE`). */
export const inferenceModeName = (m: HybridMode) => m.toUpperCase();
