// Devpost gallery images (3:2, JPEG) composed from docs/screenshots/*.png.
//   npm run test:demo && npm run screenshots   # refresh the screenshots first (the demo suite writes
//                                              # shot 22, gallery 01's and the thumbnail's, 23 and 24, 05's (24
//                                              # the thumbnail's too), and takeover, 07's; the gallery's clips
//                                              # are set on run 75's shots)
//   npm run gallery                            # writes docs/gallery/*.jpg, docs/devpost-thumbnail.jpg and
//                                              # docs/hybrid-at-a-glance.png (README)
// CHROMIUM_PATH works as in playwright.config.ts.
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { runnerImport } from 'vite';

const ROOT = path.resolve(import.meta.dirname, '..');
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const OUT = path.join(ROOT, 'docs', 'gallery');
const README_IMAGE = path.join(ROOT, 'docs', 'hybrid-at-a-glance.png'); // compact, so the README keeps the text readable
// Devpost's project Thumbnail is its own upload (Step 2, Project overview; 3:2), shown small on the gallery card.
const THUMBNAIL = path.join(ROOT, 'docs', 'devpost-thumbnail.jpg');
mkdirSync(OUT, { recursive: true });

const data = (file, type = 'image/png') => `data:${type};base64,${readFileSync(file).toString('base64')}`;
const shot = (name) => data(path.join(SHOTS, name));
/** A PNG's width and height in pixels, from its IHDR chunk. */
const pngSize = (name) => {
  const head = readFileSync(path.join(SHOTS, name)).subarray(16, 24);
  return { w: head.readUInt32BE(0), h: head.readUInt32BE(4) };
};
const icon = data(path.join(ROOT, 'public', 'icons', 'lantern.svg'), 'image/svg+xml');

// The diagram renderer is TypeScript shared with the video recorder; Vite loads it without a build step.
const { module: glance } = await runnerImport(path.join(ROOT, 'scripts', 'glanceHtml.ts'));
const { glanceHtml, GLANCE_CSS } = glance;
const { module: iconSet } = await runnerImport(path.join(ROOT, 'src', 'ui', 'iconPaths.ts'));
const svgIcon = (name, size) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${iconSet.ICON_PATHS[name]}"/></svg>`;

/**
 * One slide per idea a judge should take away: the "hybrid at a glance" diagram (src/ai/glance.ts, checked against
 * the router), or a 'closeup' slide: the copy, then element shots large enough to read with the slide 640 px wide
 * (runs 71 and 72; the whole-screen desktop-and-phone slides they replace were about 6 px there). `cards`: each a clip
 * in its shot's own pixels, placed by `at` (CSS px from the slide's edges), kept 16 px from the copy, the other cards
 * and the note. Each tag names the device (Laptop, Windows tablet or Phone): a phone never runs the AI.
 */
// Close-up cards' places on the 1,500 × 1,000 slide (the note sits under 888).
const TOP_RIGHT = { right: 64, top: 64 };
const BOTTOM_LEFT = { left: 64, bottom: 112 };
const BOTTOM_RIGHT = { right: 64, bottom: 112 };

const SLIDES = [
  {
    file: '01-lantern-hero',
    kicker: 'Firebase AI Logic · hybrid inference',
    // Run 45: what it is for (who the team reaches first), not the brief's own example (a report from a photo).
    title: 'Who to reach first, from reports made with no signal.',
    // Who it's for, big enough to read when the gallery is a small player (the kicker isn't, at 640 px wide).
    sub: 'For disaster volunteers going door to door.',
    // The hybrid split in the app's own words (the tour's first screen): what stays on the device, then
    // what the cloud gets and why, as two lanes in the route badges' colors.
    lanes: [
      { kind: 'device', head: 'On the device · 0 B sent', body: 'Gemini Nano (in desktop Chrome) reads the photo and the note, even with no signal.' },
      { kind: 'cloud', head: 'To the cloud · de-identified lines', body: 'Gemini turns every team’s lines into the coordinator’s big picture. Photos need a yes.' },
    ],
    // Run 48 (Impact): what changes for the person being helped, in the app's own terms (RICK'S DEFAULT: trapped is always Critical).
    points: ['Someone trapped: Critical on the team’s list the moment the signal returns'],
    // Run 72: the pictures close up, the words as they were (the whole result card and a whole phone had the claims
    // caption 1 makes at about 6 px at 640 wide). Shot 22 is the demo suite's (About's first picture): the film's
    // rescue card at the door, 1440 × 900 at device scale 2. Shot 17 is a phone with no built-in model.
    kind: 'closeup',
    cards: [
      // The card from its header to the note: on the device, 0 B sent; the cloud route not taken; Critical, Destroyed,
      // Person trapped; the note with the name redacted.
      { src: '22-story-at-the-door.png', clip: { x: 0, y: 0, w: 1154, h: 622 }, width: 866, at: TOP_RIGHT, tag: ['Laptop · offline · 0 B sent', 'device'] },
      // Cloud Gemini's report on a phone: its first priority is the rescue (its totals and date, another walk's, are cut).
      { src: '17-mobile-command-sitrep.png', clip: { x: 90, y: 1360, w: 990, h: 430 }, scale: 0.55, pad: 26, at: BOTTOM_RIGHT, tag: ['Phone · in the cloud · de-identified', 'cloud'] },
    ],
  },
  { file: '02-hybrid-at-a-glance', kind: 'glance' },
  {
    // Run 72: close up, like 05 and 06 (the request log at 0.861 had its route badges at about 6 px at 640 wide). No
    // log row or receipt names a street, so James's rescue can't be followed here: these are the screenshot suite's
    // laptop walk (shots 04, 02) and its phone with no built-in model (shot 20, 390 wide at device scale 3).
    file: '03-every-request-explained',
    kind: 'closeup',
    kicker: 'Hybrid AI inspector',
    title: 'Every AI request shows where it ran, and why.',
    points: ['Request log: where each request ran, how fast, bytes sent', 'Each receipt says why it went there'],
    cards: [
      // The log's two newest rows (its tag names it): the situation report in the cloud (2.0 KB sent), photo triage
      // on the device (0 B sent).
      { src: '04-hybrid-inspector.png', clip: { x: 262, y: 2970, w: 920, h: 330 }, scale: 0.9, pad: 26, at: TOP_RIGHT, tag: ['Laptop · Hybrid AI → Request log', 'amber'] },
      // A result's receipt, open: on the device because the model is ready and the photo stays.
      { src: '02-field-on-device-result.png', clip: { x: 1505, y: 1160, w: 815, h: 182 }, scale: 0.93, pad: 26, at: BOTTOM_LEFT, tag: ['Laptop · why on the device', 'device'] },
      // A phone's receipt, open: in the cloud because the browser has no built-in model, after a yes.
      { src: '20-mobile-cloud-receipt.png', clip: { x: 90, y: 975, w: 990, h: 400 }, scale: 0.58, pad: 26, at: BOTTOM_RIGHT, tag: ['Phone · why in the cloud', 'cloud'] },
    ],
  },
  {
    // Run 72: close up (the two dialogs, a laptop's and a phone's, had their words at about 6 px at 640 wide). One
    // dialog, the phone's: a phone never runs the AI, so it is where the question is asked most. Shot 11 is
    // 390 × 844 at device scale 3.
    file: '04-photos-need-a-yes',
    kind: 'closeup',
    kicker: 'Privacy by design',
    title: 'Photos never leave the device without a yes.',
    points: ['No on-device model? Lantern asks first', '"Keep on device" saves the report for later', 'Names, phones and house numbers redacted first'],
    cards: [
      // The dialog from its question (run 89: the lock sits beside it since run 88, so the clip starts higher): what a
      // yes and a no send, why it asks, and the three answers.
      { src: '11-mobile-consent.png', clip: { x: 50, y: 520, w: 1070, h: 1460 }, scale: 0.55, pad: 26, at: TOP_RIGHT, tag: ['Phone · no built-in model', 'amber'] },
    ],
  },
  {
    // Run 71: the film's rescue, read as the film reads it close up (0:28 to 0:42), not the whole Command
    // screen at 0.72 (its de-identified lines were unreadable at 640 wide, and its top row was a seed home).
    // Shots 23 and 24 are the demo suite's (About's pictures): the queue's top row and the cloud report's
    // card with the payload open at the rescue's own line, at 1440 × 900 and device scale 2.
    file: '05-coordinator-sitrep',
    kind: 'closeup',
    kicker: 'For the coordinator',
    title: 'Who to reach first, and what the cloud gets.',
    points: ['The rescue on top: Critical', 'Cloud Gemini gets the need, not the name'],
    cards: [
      // The whole queue card: its heading, then R01 (Critical, Hawthorn Drive, Person trapped, No signal). Run 90: R01 is
      // a panel now, 100 px taller (548 for 448); the clip takes the whole picture, so a fresh 23 isn't cut mid-row.
      { src: '23-story-team-queue.png', clip: { x: 0, y: 0, w: 1240, h: 548 }, width: 866, at: TOP_RIGHT, tag: ['Command · priority queue', 'amber'] },
      // The payload's promise, then the rescue's highlighted line, cut under it. Its lines wrap at the card's width,
      // so the band takes the slide's width: mono at about 13 px at 640 wide. (The link above the promise is left
      // out: its size counts the reports synced when the shot was taken.)
      { src: '24-story-cloud-sitrep.png', clip: { x: 28, y: 310, w: 1072, h: 268 }, scale: 1.24, pad: 26, at: BOTTOM_LEFT, tag: ['Exactly what cloud Gemini receives', 'cloud'] },
    ],
  },
  {
    // Run 71: close up, like 05: the laptop's whole Hybrid AI tab and the tablet's whole screen had nothing readable at
    // 640 wide but the ledger's big numbers. Shot 05 is 1440 × 900 and shot 18 is 820 × 1180, both at device scale 2.
    file: '06-offline-and-spanish',
    kind: 'closeup',
    kicker: 'Works where help is needed',
    title: 'Offline. In English or Español.',
    points: ['No signal: the AI runs on the device, 0\u00a0B\u00a0sent', 'The app and its reports in English or Spanish'],
    cards: [
      // Hybrid AI's routes with the laptop offline: live extraction and photo triage on the device, the second opinion
      // waiting for the cloud.
      { src: '05-hybrid-offline-routes.png', clip: { x: 262, y: 1105, w: 1140, h: 530 }, scale: 0.74, at: TOP_RIGHT, tag: ['Laptop · where each task runs, offline', 'amber'] },
      // The tablet's Spanish result, offline: saved to sync, read on the device (0 B sent), the cloud route not taken,
      // Critical, its hazards. It takes the slide's width, so its route strip reads at about 10 px at 640 wide.
      { src: '18-tablet-offline-spanish.png', clip: { x: 42, y: 716, w: 1556, h: 372 }, scale: 0.88, pad: 26, at: BOTTOM_LEFT, tag: ['Windows tablet · offline, in Spanish', 'device'] },
    ],
  },
  {
    file: '07-built-for-real-hardware',
    // Not "real hardware": the slide's own footnote says these screens ran a simulated Gemini Nano.
    kicker: 'Built for bad days',
    // Run 49: the drill a judge can try (SITREP card): the cloud's stream is cut partway and Gemini Nano
    // on the device redrafts it, which the SDK's own fallback doesn't do for a stream that breaks partway.
    // Run 72: close up, like 05 (the whole card at 1:1 had its strip at about 6 px at 640 wide). The report under the
    // strip is cut off: its R01 is the demo's seed home, and its totals are another walk's. The SDK's part is in
    // caption 7, not a point: no frame shows it.
    kind: 'closeup',
    title: 'The signal drops mid-report. Gemini Nano takes over.',
    points: [
      'Try it: a drill cuts the cloud’s signal while it writes',
      'On the laptop, Gemini Nano redrafts it; nothing else leaves',
      'On a phone, a busy cloud: saved, retried by itself',
    ],
    cards: [
      // The demo suite's take-over shot (1440 × 900 at device scale 2): the drill's line, then the route strip after it
      // (on the device, about 3 s; the cloud's signal lost; redrafted by Gemini Nano) and what was dropped.
      { src: 'demo-desktop-takeover.png', clip: { x: 1530, y: 528, w: 1085, h: 376 }, scale: 0.8, pad: 26, at: TOP_RIGHT, tag: ['Laptop · drill: cloud cut, Gemini Nano redrafts', 'device'] },
      // A phone with no built-in model when the cloud is busy: saved, retried by itself, what the team sees meanwhile,
      // and the volunteer's own call.
      { src: '15-mobile-busy-cloud.png', clip: { x: 80, y: 420, w: 1020, h: 780 }, scale: 0.55, pad: 26, at: BOTTOM_RIGHT, tag: ['Phone · busy cloud (429)', 'cloud'] },
    ],
  },
];

// The app's own face (OFL, bundled in src/styles/fonts), so a slide's words are set as the app sets them.
const FONT_FACE = ['Next', 'Mono']
  .map((f) => `@font-face { font-family: 'Atkinson Hyperlegible ${f}'; font-weight: 200 800; src: url(${data(path.join(ROOT, `src/styles/fonts/AtkinsonHyperlegible${f}-latin.woff2`), 'font/woff2')}) format('woff2'); }`)
  .join('\n');
const css = `
  ${FONT_FACE}
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body {
    width: 1500px; height: 1000px; overflow: hidden;
    font-family: 'Atkinson Hyperlegible Next', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    color: #f3f3f0;
    background: #0f1012;
    -webkit-font-smoothing: antialiased;
  }
  .slide { position: relative; height: 100%; display: grid; grid-template-columns: 470px 1fr; gap: 36px; padding: 64px 0 0 64px; }
  .brand { display: flex; align-items: center; gap: 14px; margin-bottom: 44px; }
  .brand img { width: 52px; height: 52px; border-radius: 12px; background: #f5b83d; padding: 9px; }
  .brand span { font-size: 28px; font-weight: 700; }
  .kicker { margin: 0 0 14px; font-size: 20px; font-weight: 700; color: #f5b83d; }
  h1 { margin: 0 0 30px; font-size: 50px; line-height: 1.07; font-weight: 700; }
  .sub { margin: -12px 0 30px; font-size: 27px; line-height: 1.3; font-weight: 700; color: #f5b83d; text-wrap: balance; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 14px; }
  li { position: relative; padding-left: 28px; font-size: 21px; line-height: 1.38; color: #cdcfd3; }
  li::before { content: ''; position: absolute; left: 2px; top: 10px; width: 10px; height: 10px; border-radius: 2px; background: #4fd69c; }
  .lanes { display: grid; gap: 16px; margin: 0 0 18px; }
  .lane { margin: 0; padding: 2px 0 2px 18px; border-left: 5px solid #4fd69c; font-size: 20px; line-height: 1.36; color: #cdcfd3; }
  .lane b { display: block; margin-bottom: 3px; font-size: 26px; line-height: 1.2; font-weight: 700; color: #4fd69c; }
  .lane.cloud { border-left-color: #93b6ff; }
  .lane.cloud b { color: #93b6ff; }
  /* Run 48: under the lanes, the one line on what changes for the person (was a muted footnote), with the Critical tier's red dot. */
  .lanes + ul li { font-size: 22px; font-weight: 700; color: #f3f3f0; }
  .lanes + ul li::before { top: 11px; background: #ff6b6e; }
  .foot { position: absolute; left: 64px; bottom: 40px; max-width: 1020px; margin: 0; font-size: 15px; line-height: 1.45; color: #a3a7ae; }
  .glance-slide { padding: 46px 56px; }
  /* Run 72: the slide's own type, larger than the film's card and README's PNG (same drawing, untouched): at 640 wide
     the modes and reasons were about 6 and 8 px. Here each is about 9 to 10 px there. */
  .glance-slide .glance { --task: 270px; --lane: 531px; }
  .glance-slide .glance .g-head { margin-bottom: 10px; }
  .glance-slide .glance h1 { font-size: 46px; }
  .glance-slide .glance .g-sub { font-size: 23px; }
  .glance-slide .glance .g-lanehead b { font-size: 25px; }
  .glance-slide .glance .g-lanehead small { font-size: 19px; }
  .glance-slide .glance .g-task b { font-size: 26px; }
  .glance-slide .glance .g-task span { font-size: 20px; line-height: 1.25; }
  .glance-slide .glance .g-node { padding: 10px 14px; min-height: 0; }
  .glance-slide .glance .g-node p { font-size: 22.5px; line-height: 1.3; }
  .glance-slide .glance .g-modes { margin-bottom: 6px; }
  .glance-slide .glance .g-modes code { font-size: 20px; padding: 2px 8px; }
  .glance-slide .glance .g-row { padding: 6px 0; }
  .glance-slide .glance .g-foot { margin-top: 26px; }
  .glance-slide .glance .g-foot div { font-size: 20px; padding: 10px 14px; }
  .glance-slide .glance .g-fine { margin-top: 10px; font-size: 20px; }
  .glance-slide .glance .g-fine code { font-size: 19px; }
  .glance-solo { width: max-content; padding: 40px 44px; }
  .tag.device { color: #4fd69c; background: rgba(79,214,156,.1); border-color: rgba(79,214,156,.5); }
  .tag.cloud { color: #93b6ff; background: rgba(147,182,255,.1); border-color: rgba(147,182,255,.5); }
  /* Runs 71-72: the close-up slide's cards: element shots, large, each in a card with its tag on the top edge. */
  .closeup h1 { text-wrap: balance; }
  .cu { position: absolute; z-index: 2; }
  .cu .frame { overflow: hidden; border-radius: 12px; border: 1px solid rgba(255,255,255,.14); background: #18191c;
    box-shadow: 0 40px 90px rgba(0,0,0,.55); }
  .cu .frame img { display: block; max-width: none; height: auto; }
  .cu > .tag { position: absolute; left: 22px; top: -22px; white-space: nowrap; font-size: 22px; font-weight: 700; padding: 6px 14px;
    border-radius: 8px; color: #f5b83d; background: #1f1a0f; border: 1px solid rgba(245,184,61,.5); box-shadow: 0 8px 24px rgba(0,0,0,.45); }
  .cu > .tag.cloud { color: #93b6ff; background: #141c2c; border-color: rgba(147,182,255,.6); }
  .cu > .tag.device { color: #4fd69c; background: #10241b; border-color: rgba(79,214,156,.6); }
`;

const FOOT =
  '<p class="foot">Screens from the app\'s automated test runs (Gemini Nano simulated in headless Chrome). Gemini Nano runs in desktop Chrome: laptops and Windows tablets. Fictional incident.</p>';

function page(body) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}${GLANCE_CSS}</style></head><body>${body}</body></html>`;
}

function copy(s) {
  return `<div>
      <div class="brand"><img src="${icon}" alt=""><span>Lantern</span></div>
      <p class="kicker">${s.kicker}</p>
      <h1>${s.title}</h1>
      ${s.sub ? `<p class="sub">${s.sub}</p>` : ''}
      ${s.lanes ? `<div class="lanes">${s.lanes.map((l) => `<p class="lane ${l.kind}"><b>${l.head}</b>${l.body}</p>`).join('')}</div>` : ''}
      <ul>${s.points.map((p) => `<li>${p}</li>`).join('')}</ul>
    </div>`;
}

/** One close-up card: the clip (in the shot's own pixels) at `scale`, or fitted to `width`; `pad` (slide px) of the
 *  card's own color above it leaves the tag room where the shot has none. */
function closeup(c) {
  const k = c.scale ?? c.width / c.clip.w;
  const pad = c.pad ?? 0;
  const img = `width:${pngSize(c.src).w * k}px;margin-left:${-c.clip.x * k}px;margin-top:${-c.clip.y * k}px`;
  const at = Object.entries(c.at).map(([side, px]) => `${side}:${px}px`).join(';');
  return `<div class="cu" style="${at}"><div class="frame" style="width:${c.clip.w * k}px;height:${c.clip.h * k + pad}px">${pad ? `<div style="margin-top:${pad}px;height:${c.clip.h * k}px;overflow:hidden">` : ''}<img src="${shot(c.src)}" style="${img}" alt="">${pad ? '</div>' : ''}</div><span class="tag ${c.tag[1]}">${c.tag[0]}</span></div>`;
}

function html(s) {
  if (s.kind === 'closeup') return page(`<div class="slide closeup">${copy(s)}</div>${s.cards.map(closeup).join('')}${FOOT}`);
  if (s.kind === 'glance') return page(`<div class="glance-slide">${glanceHtml({ mark: icon, sub: true, footer: true, fine: true })}</div>`);
  throw new Error(`${s.file}: unknown kind ${s.kind}`);
}

const executablePath = process.env.CHROMIUM_PATH || undefined;
const browser = await chromium.launch({
  executablePath,
  args: executablePath ? ['--no-sandbox', '--no-zygote', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] : [],
});
const tab = await browser.newPage({ viewport: { width: 1500, height: 1000 }, deviceScaleFactor: 2 });
for (const s of SLIDES) {
  await tab.setContent(html(s), { waitUntil: 'load' });
  // Nothing may spill past the 3:2 frame (the body clips it silently).
  const overflow = await tab.evaluate(() => Math.max(...[...document.querySelectorAll('.glance, .slide ul')].map((e) => e.getBoundingClientRect().bottom)) - 1000);
  if (overflow > -20) throw new Error(`${s.file}: content reaches ${Math.round(overflow)} px past the bottom margin`);
  if (s.kind === 'closeup') {
    // Each card (its frame and its tag) clears every block of the copy, the other cards and the note by 16 px.
    const gaps = await tab.evaluate(() => {
      const rect = (e) => e.getBoundingClientRect();
      const union = (rs) => rs.reduce((a, r) => ({ left: Math.min(a.left, r.left), top: Math.min(a.top, r.top), right: Math.max(a.right, r.right), bottom: Math.max(a.bottom, r.bottom) }));
      const copy = [...document.querySelectorAll('.slide .brand, .slide .kicker, .slide h1, .slide .sub, .slide .lanes, .slide ul')].map((e) => [e.className || e.tagName.toLowerCase(), rect(e)]);
      const cards = [...document.querySelectorAll('.cu')].map((c, i) => [`card ${i + 1}`, union([...c.children].map(rect))]);
      const note = ['note', rect(document.querySelector('.foot'))];
      const gap = (a, b) => Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom);
      return cards.flatMap(([name, r], i) => [...copy, ...cards.slice(i + 1), note].map(([other, o]) => [`${name} / ${other}`, gap(r, o)]));
    });
    const tight = gaps.filter(([, v]) => v < 16);
    if (tight.length) throw new Error(`${s.file}: too close: ${tight.map(([k, v]) => `${k} ${Math.round(v)} px`).join(', ')}`);
  }
  const file = path.join(OUT, `${s.file}.jpg`);
  await tab.screenshot({ path: file, type: 'jpeg', quality: 88 });
  console.log('wrote', path.relative(ROOT, file));
}

// The project thumbnail is read at a few hundred pixels wide, where only headline-size words survive: so the name,
// what it is for, and the switch the film opens on, at headline size (run 79): *No signal* → *Back online*, each
// over the same rescue in the app's own words, the laptop's on-device result (shot 22, the film's first card) and
// cloud Gemini's report putting it first (shot 24). Run 46's thumbnail showed only the on-device half, over a queue.
// Bands of one element shot (device scale 2), in the shot's own pixels, stacked in one frame `width` CSS px wide.
function bands(src, x, w, ys, width, gap = 0) {
  const k = width / w;
  const img = `width:${pngSize(src).w * k}px;margin-left:${-x * k}px`;
  return `<div class="fr" style="width:${width}px">${ys
    .map(([y, h], i) => `<div style="height:${h * k}px;overflow:hidden${i ? `;margin-top:${gap}px` : ''}"><img src="${shot(src)}" style="${img};margin-top:${-y * k}px" alt=""></div>`)
    .join('')}</div>`;
}
const THUMB_CSS = `
  /* 112 px in from each side and 104 from the top: a card that crops the 3:2 image to 4:3 or 16:9 keeps every letter. */
  .thumb .lead { position: absolute; left: 112px; top: 104px; }
  .thumb .brand { gap: 26px; margin: 0; }
  .thumb .brand img { width: 112px; height: 112px; border-radius: 25px; padding: 18px; }
  .thumb .brand span { font-size: 104px; }
  .thumb h1 { margin: 36px 0 0; font-size: 66px; line-height: 1.1; width: max-content; }
  .thumb .col { position: absolute; top: 456px; width: 600px; }
  .thumb .col.dev { left: 112px; }
  .thumb .col.cloud { left: 788px; }
  .thumb .col h2 { display: flex; align-items: center; gap: 16px; margin: 0; font-size: 70px; line-height: 1; font-weight: 800; }
  .thumb .col.dev h2 { color: #4fd69c; }
  .thumb .col.cloud h2 { color: #93b6ff; }
  .thumb .col p { margin: 18px 0 30px; font-size: 33px; line-height: 1.2; font-weight: 700; color: #e2e3e0; width: max-content; }
  .thumb .to { position: absolute; left: 712px; top: 458px; width: 76px; text-align: center; font-size: 70px; line-height: 1; font-weight: 800; color: #a3a7ae; }
  .thumb .fr { overflow: hidden; border-radius: 16px; border: 2px solid rgba(255,255,255,.16); background: #18191c; box-shadow: 0 30px 70px rgba(0,0,0,.6); }
  .thumb .fr img { display: block; max-width: none; height: auto; }
  .thumb .foot { left: 112px; bottom: 40px; max-width: 1276px; font-size: 14px; }
`;
await tab.setContent(
  page(`<div class="thumb">
    <div class="lead"><div class="brand"><img src="${icon}" alt=""><span>Lantern</span></div><h1>Tells disaster teams who to reach first</h1></div>
    <div class="col dev"><h2>${svgIcon('wifiOff', 62)}No signal</h2><p>Laptop · Gemini Nano · 0&nbsp;B sent</p>
      ${bands('22-story-at-the-door.png', 0, 1154, [[104, 288]], 600)}</div>
    <div class="to">→</div>
    <div class="col cloud"><h2>${svgIcon('cloud', 62)}Back online</h2><p>Cloud Gemini: the rescue first</p>
      ${bands('24-story-cloud-sitrep.png', 0, 1126, [[1122, 74], [1378, 146]], 600, 8)}</div>
    <p class="foot">Screens from the app's automated test run (Gemini Nano simulated in headless Chrome). Fictional incident.</p>
  </div><style>${THUMB_CSS}</style>`),
  { waitUntil: 'load' },
);
// Each column's words stay in their column, the headline and the columns inside the margins, the columns clear of the
// note.
const clash = await tab.evaluate(() => {
  const r = (e) => e.getBoundingClientRect();
  const q = (s) => document.querySelector(s);
  const out = [];
  for (const col of document.querySelectorAll('.thumb .col')) {
    const c = r(col);
    for (const e of col.querySelectorAll('h2, p, .fr')) if (r(e).right > c.right + 0.5) out.push(`${col.className} ${e.tagName} ${Math.round(r(e).right - c.right)} px wide`);
    if (c.bottom > r(q('.thumb .foot')).top - 24) out.push(`${col.className} ${Math.round(c.bottom - r(q('.thumb .foot')).top)} px into the note`);
  }
  if (r(q('.thumb .col.dev')).right > r(q('.thumb .to')).left || r(q('.thumb .to')).right > r(q('.thumb .col.cloud')).left) out.push('the arrow overlaps a column');
  if (r(q('.thumb h1')).right > 1500 - 112 || r(q('.thumb .col.cloud')).right > 1500 - 112) out.push('past the right margin');
  if (r(q('.thumb h1')).bottom > r(q('.thumb .col')).top - 40) out.push('headline on the columns');
  return out;
});
if (clash.length) throw new Error(`thumbnail: ${clash.join(', ')}`);
await tab.screenshot({ path: THUMBNAIL, type: 'jpeg', quality: 88 });
console.log('wrote', path.relative(ROOT, THUMBNAIL));

// The README's copy of the diagram: compact lanes and no brand (the README has its own title).
await tab.setContent(page(`<div class="glance-solo">${glanceHtml({ footer: true, compact: true })}</div>`), { waitUntil: 'load' });
await tab.locator('.glance-solo').screenshot({ path: README_IMAGE });
console.log('wrote', path.relative(ROOT, README_IMAGE));
await browser.close();
