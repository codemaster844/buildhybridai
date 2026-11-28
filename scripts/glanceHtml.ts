import { GLANCE_FOOTER, GLANCE_LANES, GLANCE_ROWS, GLANCE_SUB, GLANCE_TITLE, inferenceModeName, type GlanceLink, type GlanceRow, type Lane } from '../src/ai/glance';
import type { TaskKind } from '../src/ai/types';
import { ICON_PATHS, type IconName } from '../src/ui/iconPaths';

/**
 * Draws "hybrid at a glance" (src/ai/glance.ts) as self-contained HTML + scoped CSS, for the Devpost
 * gallery and the README image (scripts/gallery.mjs) and a card in the walkthrough video
 * (video/walkthrough.spec.ts). Everything is under `.glance`, so it can be dropped into the running
 * app without touching it.
 */
export interface GlanceOptions {
  /** Data URL of the Lantern mark; adds the brand line above the title. */
  mark?: string;
  /** The one-line subtitle under the title. */
  sub?: boolean;
  /** The band about what crosses the network, Remote Config and Firestore. */
  footer?: boolean;
  /** The fine print saying a unit test checks the picture against the router. */
  fine?: boolean;
  /** Narrower lanes (1106 px instead of 1388), so the text stays large where the image is shown small. */
  compact?: boolean;
  /**
   * The film's card (run 77): 938 px wide, so it fits the 1024 × 576 page unscaled, and only what reads in
   * a 640 px player in 10 s: each task, its InferenceMode where it runs, and a few words in the other lane.
   * The other options are ignored.
   */
  film?: boolean;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const icon = (name: IconName, size = 20) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON_PATHS[name]}"/></svg>`;

const LINK_ICON: Record<GlanceLink, IconName> = { never: 'x', consent: 'lock', offline: 'wifiOff' };
const LANE_ICON: Record<Lane, IconName> = { device: 'chip', cloud: 'cloud' };

/** The film's dashed boxes: words cut from each row's `other.text` (src/ai/glance.ts). */
const FILM_OTHER: Record<TaskKind, string> = {
  extract: 'Never sent',
  triage: 'Only after a yes',
  secondOpinion: 'Asks first',
  sitrep: 'No signal? Drafted on-device',
};

function solid(row: GlanceRow, film = false): string {
  const modes = row.modes.map((m) => `<code>${inferenceModeName(m)}</code>`).join('');
  return `<div class="g-node g-solid g-${row.home}"><div class="g-modes">${modes}</div>${film ? '' : `<p>${esc(row.why)}</p>`}</div>`;
}

function ghost(row: GlanceRow, film = false): string {
  const lane: Lane = row.home === 'device' ? 'cloud' : 'device';
  return `<div class="g-node g-ghost g-${lane} g-${row.other.link}"><p>${esc(film ? FILM_OTHER[row.kind] : row.other.text)}</p></div>`;
}

/** The dashed link across the network line. Photos only ever move toward the cloud after a yes; the SITREP falls back toward the device. */
function link(row: GlanceRow): string {
  const dir = row.other.link === 'never' ? 'none' : row.other.link === 'consent' ? 'right' : 'left';
  return `<div class="g-link g-${row.other.link}" data-dir="${dir}"><i></i><span>${icon(LINK_ICON[row.other.link], 18)}</span></div>`;
}

function rowHtml(row: GlanceRow, film = false): string {
  const [left, right] = row.home === 'device' ? [solid(row, film), ghost(row, film)] : [ghost(row, film), solid(row, film)];
  return `<div class="g-row"><div class="g-task"><b>${esc(row.task)}</b>${film ? '' : `<span>${esc(row.io)}</span>`}</div><div class="g-cell">${left}</div><div class="g-cell">${right}</div>${link(row)}</div>`;
}

/** The film's card: the title, the two lanes (each named with its model), and the four rows. */
function filmHtml(): string {
  const lane = (l: Lane) =>
    `<div class="g-lanehead g-${l}"><span class="g-lic">${icon(LANE_ICON[l], 21)}</span><div><b>${GLANCE_LANES[l].name}</b><small>${GLANCE_LANES[l].sub.split(' · ')[0]}</small></div></div>`;
  return `<div class="glance g-film">
  <header class="g-head"><h1>${esc(GLANCE_TITLE)}</h1></header>
  <div class="g-grid">
    <div class="g-bg g-device"></div><div class="g-bg g-cloud"></div><div class="g-net"></div>
    <div class="g-row g-heads"><div></div>${lane('device')}${lane('cloud')}</div>
    ${GLANCE_ROWS.map((r) => rowHtml(r, true)).join('\n    ')}
  </div>
</div>`;
}

export function glanceHtml(o: GlanceOptions = {}): string {
  if (o.film) return filmHtml();
  const lane = (l: Lane) =>
    `<div class="g-lanehead g-${l}"><span class="g-lic">${icon(LANE_ICON[l], 23)}</span><div><b>${GLANCE_LANES[l].name}</b><small>${GLANCE_LANES[l].sub.replace(/ · /g, '\u00a0· ')}</small></div></div>`;
  return `<div class="glance${o.compact ? ' g-compact' : ''}">
  <header class="g-head">
    ${o.mark ? `<div class="g-brand"><img src="${o.mark}" alt=""><span>Lantern</span><em>Hybrid at a glance</em></div>` : '<p class="g-kicker">Hybrid at a glance</p>'}
    <h1>${esc(GLANCE_TITLE)}</h1>
    ${o.sub ? `<p class="g-sub">${esc(GLANCE_SUB)}</p>` : ''}
  </header>
  <div class="g-grid">
    <div class="g-bg g-device"></div><div class="g-bg g-cloud"></div><div class="g-net"><span>network</span></div>
    <div class="g-row g-heads"><div></div>${lane('device')}${lane('cloud')}</div>
    ${GLANCE_ROWS.map((r) => rowHtml(r)).join('\n    ')}
  </div>
  ${o.footer ? `<div class="g-foot">${GLANCE_FOOTER.map((f) => `<div>${icon(f.icon, 21)}<span>${esc(f.text)}</span></div>`).join('')}</div>` : ''}
  ${o.fine ? '<p class="g-fine">Default routing policy. A unit test checks every route in this picture against Lantern’s router (<code>planRoute</code>).</p>' : ''}
</div>`;
}

/**
 * Layout from three variables: the task column, each lane, and the gap that holds the network line.
 * Wide: 300 + 2 × 516 + 2 × 28 = 1388 px. Compact: 236 + 2 × 407 + 2 × 28 = 1106 px.
 */
export const GLANCE_CSS = `
.glance { --task: 300px; --lane: 516px; --gap: 28px; --pad: 16px;
  --dev: #4fd69c; --dev-t: rgba(79,214,156,.075); --dev-b: rgba(79,214,156,.32); --cld: #93b6ff; --cld-t: rgba(147,182,255,.085); --cld-b: rgba(147,182,255,.34);
  --amber: #f5b83d; --ink: #f3f3f0; --muted: #a3a7ae; --dim: #8b9098;
  width: calc(var(--task) + 2 * var(--lane) + 2 * var(--gap)); color: var(--ink); text-align: left; text-wrap: pretty;
  font-family: 'Atkinson Hyperlegible Next', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; -webkit-font-smoothing: antialiased; }
.glance.g-compact { --task: 236px; --lane: 407px; --pad: 12px; }
.glance * { box-sizing: border-box; }
.glance code { font-family: 'Atkinson Hyperlegible Mono', ui-monospace, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace; }
.glance .g-head { margin-bottom: 24px; }
.glance .g-brand { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
.glance .g-brand img { width: 40px; height: 40px; border-radius: 10px; padding: 7px; background: #f5b83d; }
.glance .g-brand span { font-size: 22px; font-weight: 700; }
.glance .g-brand em, .glance .g-kicker { font-style: normal; font-size: 17px; font-weight: 700; color: var(--amber); }
.glance .g-brand em { margin-left: 10px; padding-left: 14px; border-left: 1px solid rgba(255,255,255,.18); }
.glance .g-kicker { margin: 0 0 10px; }
.glance h1 { margin: 0; font-size: 44px; line-height: 1.08; font-weight: 700; }
.glance .g-sub { margin: 10px 0 0; font-size: 20px; color: var(--muted); }
.glance .g-grid { position: relative; }
.glance .g-bg { position: absolute; top: 0; bottom: 0; width: var(--lane); border-radius: 12px; }
.glance .g-bg.g-device { left: calc(var(--task) + var(--gap)); background: var(--dev-t); border: 1px solid var(--dev-b); }
.glance .g-bg.g-cloud { left: calc(var(--task) + 2 * var(--gap) + var(--lane)); background: var(--cld-t); border: 1px solid var(--cld-b); }
.glance .g-net { position: absolute; top: 8px; bottom: 8px; left: calc(var(--task) + var(--lane) + 1.5 * var(--gap) - 1px); width: 2px;
  background: repeating-linear-gradient(to bottom, rgba(255,255,255,.28) 0 7px, transparent 7px 13px); }
.glance .g-net span { position: absolute; bottom: -2px; left: 50%; transform: translate(-50%, 100%); font-size: 13px; font-weight: 700; color: var(--dim); white-space: nowrap; }
.glance .g-row { position: relative; display: grid; grid-template-columns: var(--task) var(--lane) var(--lane); column-gap: var(--gap); align-items: stretch; padding: 8px 0; }
.glance .g-heads { padding: 18px 0 6px; }
.glance .g-lanehead { display: flex; gap: 12px; align-items: center; padding: 0 calc(var(--pad) + 6px); }
.glance .g-lanehead b { display: block; font-size: 23px; letter-spacing: -.01em; }
.glance .g-lanehead small { display: block; margin-top: 2px; font-size: 15.5px; line-height: 1.3; color: var(--muted); }
.glance .g-lic { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 12px; flex: none; }
.glance .g-lanehead.g-device .g-lic { color: var(--dev); background: rgba(52,211,153,.14); }
.glance .g-lanehead.g-cloud .g-lic { color: var(--cld); background: rgba(96,165,250,.16); }
.glance .g-task { display: flex; flex-direction: column; justify-content: center; padding-right: 10px; }
.glance .g-task b { font-size: 24px; letter-spacing: -.01em; }
.glance .g-task span { margin-top: 5px; font-size: 17px; line-height: 1.35; color: var(--muted); }
.glance .g-cell { padding: 0 var(--pad); display: flex; }
.glance .g-node { flex: 1; border-radius: 14px; padding: 13px 17px; min-height: 112px; display: flex; flex-direction: column; justify-content: center; }
.glance .g-node p { margin: 0; font-size: 18.5px; line-height: 1.36; }
.glance .g-solid { background: #121920; box-shadow: 0 10px 28px rgba(0,0,0,.35); }
.glance .g-solid.g-device { border: 1.5px solid rgba(52,211,153,.55); }
.glance .g-solid.g-cloud { border: 1.5px solid rgba(96,165,250,.6); }
.glance .g-solid p { color: #dbe2e9; }
.glance .g-modes { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.glance .g-modes code { font-size: 14.5px; font-weight: 700; letter-spacing: .02em; padding: 3px 8px; border-radius: 7px; }
.glance .g-device .g-modes code { color: #7ef0c3; background: rgba(52,211,153,.14); }
.glance .g-cloud .g-modes code { color: #a9c9ff; background: rgba(96,165,250,.17); }
.glance .g-ghost { border: 1.5px dashed rgba(255,255,255,.2); background: rgba(11,15,19,.35); }
.glance .g-ghost p { color: var(--muted); }
.glance .g-link { position: absolute; top: 50%; left: calc(var(--task) + var(--gap) + var(--lane) - var(--pad)); width: calc(var(--gap) + 2 * var(--pad)); height: 0; pointer-events: none; }
.glance .g-link i { position: absolute; left: 0; right: 0; top: -1px; border-top: 2px dashed rgba(246,183,60,.75); }
.glance .g-link.g-never i { border-top-color: rgba(241,153,153,.6); }
.glance .g-link[data-dir="right"] i::after, .glance .g-link[data-dir="left"] i::after { content: ''; position: absolute; top: -7px; border: 6px solid transparent; }
.glance .g-link[data-dir="right"] i::after { right: -4px; border-left: 9px solid rgba(246,183,60,.9); border-right: 0; }
.glance .g-link[data-dir="left"] i::after { left: -4px; border-right: 9px solid rgba(246,183,60,.9); border-left: 0; }
.glance .g-link span { position: absolute; left: 50%; top: 0; transform: translate(-50%, -50%); display: grid; place-items: center; width: 34px; height: 34px; border-radius: 50%; background: #1a1408; border: 1.5px solid rgba(246,183,60,.8); color: var(--amber); }
.glance .g-link.g-never span { background: #1d1012; border-color: rgba(241,153,153,.7); color: #f19999; }
.glance .g-foot { display: grid; grid-template-columns: 1.25fr 1fr 1fr; gap: 14px; margin-top: 40px; }
.glance .g-foot div { display: flex; align-items: center; gap: 12px; padding: 13px 16px; border-radius: 14px; background: rgba(255,255,255,.035); border: 1px solid rgba(255,255,255,.09); font-size: 17.5px; line-height: 1.35; color: #d5dde5; }
.glance .g-foot svg { flex: none; color: var(--amber); }
.glance .g-fine { margin: 14px 0 0; font-size: 14.5px; color: var(--dim); }
.glance .g-fine code { font-size: 13.5px; color: var(--muted); }
.glance.g-film { --task: 226px; --lane: 328px; --gap: 28px; --pad: 10px; }
.glance.g-film .g-head { margin-bottom: 14px; }
.glance.g-film h1 { font-size: 38px; }
.glance.g-film .g-heads { padding: 14px 0 4px; }
.glance.g-film .g-lanehead { gap: 10px; padding: 0 calc(var(--pad) + 4px); }
.glance.g-film .g-lanehead b { font-size: 26px; }
.glance.g-film .g-lanehead small { font-size: 17px; }
.glance.g-film .g-lic { width: 38px; height: 38px; border-radius: 10px; }
.glance.g-film .g-row { padding: 7px 0; }
.glance.g-film .g-task b { font-size: 26px; line-height: 1.15; }
.glance.g-film .g-node { min-height: 74px; padding: 10px 14px; border-radius: 12px; }
.glance.g-film .g-modes { margin: 0; }
.glance.g-film .g-modes code { font-size: 18px; }
.glance.g-film .g-ghost p { font-size: 20px; line-height: 1.3; }
.glance.g-film .g-link span { width: 32px; height: 32px; }
`;
