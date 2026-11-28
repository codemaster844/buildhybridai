import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { OFF_SCRIPT, type FakeReply, type OffScript } from '../e2e/fakeModel';
import { installHarness, isHarnessNoise, NOTES } from '../e2e/harness';
import { GLANCE_CSS, glanceHtml } from '../scripts/glanceHtml';
import { hideTour } from '../e2e/helpers';
import { chapters, cutCommand, cutCues, jpegSize, MIN_CHAPTER_SECONDS, mmssTenths, quietSpans, spokenText, srt, type Cue, type Span } from './format';
import { ICON_PATHS } from '../src/ui/iconPaths';
import { teammateReport } from '../src/data/sampleTeam';
import { CUTS, LINES, RESCUE, routeText, type CutName, type Line, type Route } from './story';

/**
 * Captioned walkthrough video of Lantern, recorded from a real browser with a CDP screencast and
 * encoded with ffmpeg. Same story for every target (see playwright.video.config.ts):
 *   demo     the static demo build (scripted AI, simulated sync; the title card says so)
 *   harness  the production build with the e2e fakes, to test the live path without Gemini Nano
 *   live     Rick's own Chrome (real Gemini Nano, real Firebase), attached over CDP
 * Captions are burned in and also written as an .srt for YouTube. LANTERN_VOICE adds a voice-over.
 */
type Target = 'demo' | 'harness' | 'live';
const TARGET = (process.env.LANTERN_TARGET ?? 'demo') as Target;
/**
 * Which film (video/story.ts): `rescue` (the default) follows one trapped-person report from the
 * door to the situation report in 1:30 or less; `long` is the full tour (Spanish, the photo
 * question, the team laptop, Remote Config), under 3:00.
 */
const CUT = (process.env.LANTERN_CUT ?? 'rescue') as CutName;
if (!(CUT in CUTS)) throw new Error(`LANTERN_CUT="${CUT}": use rescue (the default) or long.`);
const STORY = CUTS[CUT];
const VOICE = process.env.LANTERN_VOICE ?? '';
/** Simulated model and Google endpoints (the e2e harness): always for `harness`; LANTERN_FAKE_AI=1 tests `live` over CDP. */
const FAKE_AI = TARGET === 'harness' || (TARGET === 'live' && !!process.env.LANTERN_FAKE_AI);
const ROOT = process.cwd();
const OUT =
  process.env.LANTERN_OUT ??
  { demo: 'docs/video/lantern-walkthrough.mp4', harness: 'test-results/video/lantern-harness.mp4', live: 'docs/video/lantern-live.mp4' }[TARGET];
const URL =
  process.env.LANTERN_URL ?? { demo: 'http://127.0.0.1:4174/', harness: 'http://127.0.0.1:4173/', live: 'http://localhost:4173/' }[TARGET];
const WORK = path.join(os.tmpdir(), `lantern-video-${process.pid}`);
/**
 * The page is filmed at 1024×576 CSS pixels and a scale of 1.875: 1920×1080 frames with every word
 * 1.25× the size it had at 1280×720 (Judge scorecard, Nov 19: the proof was too small to read in a
 * YouTube player). Above 920 px wide, so Field, Command and Hybrid AI keep their two columns.
 * Two things set the frames' real size (headless Chromium 141, Nov 19). The screencast sends the page
 * at its size in CSS pixels times the browser's own display scale, whatever scale a page emulates:
 * with an emulated 1.875 alone the frames were 1024×576, which ffmpeg stretched. So the recorder
 * launches its Chrome with that display scale. Rick's Chrome (live) has its screen's: a Retina screen's
 * 2 gives 2048×1152 frames, which the screencast fits to 1920×1080; a screen that isn't Retina gives
 * 1024×576, and the take says so. The emulated scale sets how sharp the page is drawn: Playwright's
 * own viewport call on an attached Chrome leaves it at 1, so the live target sets it over CDP.
 */
const FILM = { width: 1024, height: 576, scale: 1.875 } as const;
/** What a screen that isn't Retina means for the film, and the one thing to try (VIDEO_SCRIPT, A). */
const SOFT_SCREEN = (scale: number) =>
  `A screen with a scale of ${scale || 'unknown'} gives 1024×576 frames, enlarged to 1080p: easy to read in a small player, a little soft full screen. ` +
  `A Retina screen gives sharp ones. To try on this screen: quit the recording Chrome (⌘Q), start it again with --force-device-scale-factor=2 added to step 1's command, and record again: the line *this screen's scale* at the start then says 2 if it took.`;
const INCIDENT = `Riverside flood — ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
/** Fictional homes, the same notes as VIDEO_SCRIPT.md's pre-seed table. */
const HOME = { latitude: 40.8506, longitude: -74.1365 };
// The rescue cut films the trapped note itself, so its seed has the flood note in that place (one James on screen).
const SEED = [
  CUT === 'rescue'
    ? ({ note: NOTES.flood, area: 'Elm Street', sample: /Flooded home/, at: [0.004, -0.006] } as const)
    : ({ note: NOTES.trapped, area: 'Oak Avenue', sample: /Tree on roof/, at: [0.004, -0.006] } as const),
  { note: NOTES.basement, area: 'River Road', at: [-0.003, 0.002] },
  { note: NOTES.shingles, area: 'Birch Lane', sample: /Missing shingles/, at: [0.001, 0.007] },
] as const;

test('walkthrough video', async () => {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(path.join(WORK, 'frames'), { recursive: true });
  mkdirSync(path.dirname(path.resolve(ROOT, OUT)), { recursive: true });
  // ffmpeg makes the film at the end: find out now, not after four minutes of filming.
  for (const tool of ['ffmpeg', 'ffprobe']) {
    try {
      execFileSync(tool, ['-version'], { stdio: 'ignore' });
    } catch {
      throw new Error(`${tool} is not installed, and the recorder needs it to make the film. On a Mac: brew install ffmpeg (VIDEO_SCRIPT.md → Record it automatically).`);
    }
  }
  const voice = prepareVoice();

  // ---- browser ----
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let screenScale = 0;
  if (TARGET === 'live') {
    const cdp = process.env.LANTERN_CDP ?? 'http://127.0.0.1:9222';
    browser = await chromium.connectOverCDP(cdp).catch((e: Error) => {
      throw new Error(
        `Could not attach to Chrome at ${cdp}. Start Chrome with --remote-debugging-port=9222 and its own --user-data-dir (VIDEO_SCRIPT.md → Record it automatically).\n${e.message}`,
      );
    });
    context = browser.contexts()[0] ?? (await browser.newContext());
    // Film the Lantern tab that is already open (from enabling Gemini Nano), or open one.
    const origin = new globalThis.URL(URL).origin;
    page = context.pages().find((p) => p.url().startsWith(origin)) ?? (await context.newPage());
    // The screen's own scale sets the frames' size (see FILM): said now, before anything is filmed.
    screenScale = await page.evaluate(() => devicePixelRatio).catch(() => 0);
    console.log(`this screen's scale: ${screenScale || 'unknown'}${screenScale >= 1.9 ? ' (sharp 1920×1080 frames)' : ''}`);
    if (screenScale && screenScale < 1.9) console.log(SOFT_SCREEN(screenScale));
    await page.setViewportSize({ width: FILM.width, height: FILM.height });
    // Then the scale, which setViewportSize leaves at 1 for a Chrome it didn't start (see FILM).
    const metrics = await context.newCDPSession(page);
    await metrics.send('Emulation.setDeviceMetricsOverride', {
      width: FILM.width,
      height: FILM.height,
      deviceScaleFactor: FILM.scale,
      mobile: false,
      screenWidth: FILM.width,
      screenHeight: FILM.height,
    });
    // The tab must be in front before the title card: a background tab runs no animation frames
    // (the card waits for its paint) and the screencast sends nothing from it.
    await page.bringToFront().catch(() => {});
  } else {
    const executablePath = process.env.CHROMIUM_PATH || undefined;
    browser = await chromium.launch({
      executablePath,
      args: [
        // The frames' real size (see FILM). LANTERN_DISPLAY_SCALE=1.25 gives 1280×720 frames, for a box
        // that draws 1920×1080 too slowly: here, at load 13, captions then trailed their cues by up to 2.6 s.
        `--force-device-scale-factor=${Number(process.env.LANTERN_DISPLAY_SCALE) || FILM.scale}`,
        ...(executablePath
          ? ['--no-sandbox', '--no-zygote', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--font-render-hinting=none']
          : []),
      ],
    });
    context = await browser.newContext({ viewport: { width: FILM.width, height: FILM.height }, deviceScaleFactor: FILM.scale, colorScheme: 'dark', serviceWorkers: 'block' });
    page = await context.newPage();
  }
  if (FAKE_AI) await installHarness(page, { device: 'available', deviceLatency: 900, cloudLatency: 1200 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });

  const errors: string[] = [];
  const warnings: string[] = [];
  /**
   * What the take did differently (a scene skipped, cut short, or not as the captions say), printed
   * at the end, or when the take stops. `redo` marks one the film shows wrongly: record again.
   */
  const notes: { text: string; redo: boolean }[] = [];
  const note = (text: string, redo = false) => notes.push({ text, redo });
  /**
   * The filmed note's home as the cloud gets it: scrolls the page if the payload preview isn't in view,
   * scrolls the preview so that home's line (FIRST_HOME: Elm Street, with its oxygen need; RESCUE_HOME:
   * Hawthorn Drive, trapped) is its top line, and marks it if the app hasn't (the app marks the
   * volunteer's own reports). Says where the line is, or why it wasn't shown: not there, or showing what stays behind.
   */
  type Box = { x: number; y: number; width: number; height: number };
  const showPayloadLine = async (home: Home, scrollPage = true): Promise<{ status: 'shown'; box: Box } | { status: 'private'; text: string } | { status: 'missing' }> => {
    const pre = page.locator('.payload__text').first();
    if (!(await pre.waitFor({ timeout: 5_000 }).then(() => true, () => false))) return { status: 'missing' };
    return pre.evaluate(
      async (el, [needle, need, secret, name, scrollPage]) => {
        const sleep = (ms: number) => new Promise((f) => setTimeout(f, ms));
        // A smooth scroll can start late on a busy machine, so wait for it to reach where it is going
        // (re-clamped each look, as the page can change height), not for it to stop moving.
        const until = async (at: () => number, target: () => number) => {
          for (let i = 0; i < 40 && Math.abs(at() - target()) > 2; i++) await sleep(100);
          await sleep(150);
        };
        const text = el.textContent ?? '';
        const lines = text.split('\n');
        const i = lines.findIndex((l) => l.includes(needle) && l.includes(need));
        if (i < 0) return { status: 'missing' as const };
        if (new RegExp(secret).test(lines[i])) return { status: 'private' as const, text: lines[i] };
        if (new RegExp(name).test(text)) return { status: 'private' as const, text: lines.find((l) => new RegExp(name).test(l)) ?? '' };
        const start = lines.slice(0, i).reduce((n, l) => n + l.length + 1, 0);
        const end = start + lines[i].length;
        const range = document.createRange();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(), pos = 0; n; n = walker.nextNode()) {
          const len = n.textContent?.length ?? 0;
          if (start >= pos && start <= pos + len) range.setStart(n, start - pos);
          if (end >= pos && end <= pos + len) {
            range.setEnd(n, end - pos);
            break;
          }
          pos += len;
        }
        // The page moves only if the box's top isn't already between the header and the middle of the
        // frame: each scroll is time, and moving the page means scrolling back up for Generate after.
        // Run 69: never under a close up (`scrollPage` false), which frames the box itself.
        const top = el.getBoundingClientRect().top;
        if (scrollPage && (top < 70 || top > 360)) {
          const page = document.documentElement;
          const pageTo = window.scrollY + top - 100;
          window.scrollTo({ top: pageTo, behavior: 'smooth' });
          await until(() => window.scrollY, () => Math.max(0, Math.min(page.scrollHeight - window.innerHeight, pageTo)));
        }
        // Rects are drawn sizes: under a close up (run 69) k times the box's own pixels, which scrollTop counts in.
        const pad = parseFloat(getComputedStyle(el).paddingTop) || 0;
        const k = el.getBoundingClientRect().height / (el as HTMLElement).offsetHeight || 1;
        const boxTo = el.scrollTop + (range.getBoundingClientRect().top - el.getBoundingClientRect().top) / k - pad;
        // Already on the line (within the box's padding): no scroll to film.
        if (Math.abs(boxTo - el.scrollTop) > pad) {
          el.scrollTo({ top: boxTo, behavior: 'smooth' });
          await until(() => el.scrollTop, () => Math.max(0, Math.min(el.scrollHeight - el.clientHeight, boxTo)));
        }
        // The app marks the volunteer's own lines itself (run 28); a line it hasn't marked gets the recorder's.
        if (!range.startContainer.parentElement?.closest('mark.payload__mine')) CSS.highlights?.set('wt-line', new Highlight(range));
        const b = range.getBoundingClientRect();
        return { status: 'shown' as const, box: { x: b.x, y: b.y, width: b.width, height: b.height } };
      },
      [`area: ${home.street} |`, home.need, home.secret.source, home.name.source, scrollPage] as const,
    );
  };
  /** Where the frames stopped long enough to show (m:ss, the longest few), and how many more, for the take's last line. */
  const stalledAt: string[] = [];
  let moreStalls = 0;
  const printNotes = () => {
    if (notes.length) console.warn(`Notes on this take:\n${notes.map((n) => `- ${n.redo ? '[record again] ' : ''}${n.text}`).join('\n')}`);
  };
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error' || isHarnessNoise(m.text(), m.location().url)) return;
    // Live: real networks log their own failures (e.g. while "offline"); only uncaught errors fail the run.
    (TARGET === 'live' ? warnings : errors).push(m.text());
  });

  await hideTour(page);
  await page.addInitScript(installOverlay, { css: OVERLAY_CSS, mark: markDataUrl(), tag: TAG });
  const s = stage(page);
  /** The rescue cut's two times on the recorder's clock: Assess's result came, and its row was on screen. */
  let rescueAt: { result: number; row: number } | null = null;
  let rowNote: { text: string; redo: boolean } | null = null;
  let rewriteRowNote: ((shift: number) => void) | null = null;
  /** The chips and the redaction count Gemini Nano read from the note as it was typed (both cuts). */
  const showLiveRead = async (point = true) => {
    const read = await firstOf(page, { redact: LIVE_REDACT, off: '#new-assessment .live--off' }, 30_000);
    // `point: false` (run 57): the read is shown close up in a zoom, where the pointer can't go.
    if (read === 'redact') {
      if (point) await s.pointAt(page.locator(LIVE_REDACT), { beside: true });
    } else {
      const shown = (await page.locator('#new-assessment .live').first().textContent().catch(() => ''))?.trim();
      note(`Typing: the live extraction ${read === 'off' ? 'failed' : 'had not finished after 30 s'} ("${shown}"), so no redaction chip, though the caption says Gemini Nano spots a name.`, true);
      if (point) await s.pointAt(page.locator('#new-assessment .live').first());
    }
  };
  /**
   * A sample photo fills the street it was drawn for once its photo has loaded, a moment after the
   * press. Read too soon, the field was still empty, so the recorder clicked it (the caret lands in its
   * middle) and typed the street into the sample's: *27 Hawthorn 27 Hawthorn DriveDrive* (a harness
   * take, run 40), which the house-number rule can't read. So wait for it, up to 4 s, before typing it.
   */
  const sampleStreet = async (street: Locator) => {
    for (let i = 0; i < 40 && !(await street.inputValue()).trim(); i++) await s.hold(100);
    return !!(await street.inputValue()).trim();
  };
  /** After Assess (both cuts): the proof a judge has to read in a small player, the level and *On-device · … · 0 B sent*, close up. */
  const showResult = async (assessed: Outcome, rescue = false) => {
    const result = page.getByRole('region', { name: 'Assessment', exact: true });
    if (assessed === 'done') {
      // Run 57 (the rescue): the app brings the result in at the top of the page, so after the zoom the
      // demo build's banner came into the frame (0:24). The page goes just past it first (the header stays).
      if (rescue)
        await page.evaluate(() => {
          const b = document.querySelector('.demo-banner');
          const below = b ? b.getBoundingClientRect().bottom + window.scrollY : 0;
          if (window.scrollY < below) window.scrollTo({ top: below, behavior: 'instant' });
        });
      // The rescue: the form beside it fades for the zoom (cut mid-word at the frame's left edge, run 57),
      // and (run 63) so does all under the tags, which sat under the caption and at the frame's bottom edge.
      // Run 64: the rescue stays close up; the sync close up glides on from it (zoomTo), with no 1:1 beat.
      await s.zoomOn(result.locator('.result__top').first(), 1.7, 2400, rescue ? '#new-assessment, #result .facts, #result .facts ~ *' : '', rescue);
      // Beside its last words (*0 B sent*), not beside the strip, which on this card is the card's width.
      // The rescue goes on to the sync close up instead: the zoom has just shown them.
      if (!rescue) await s.pointAt(result.locator('.result__top .route-badge > span').last(), { beside: true });
    } else await s.pointAt(page.locator('#result .result__waiting, #new-assessment p.error').first());
  };

  try {
    // ---- preparation (not filmed) ----
    await page.goto(URL);
    await page.getByRole('button', { name: /Assess damage/ }).waitFor({ timeout: 60_000 });
    await page.locator('html[data-fonts]').waitFor({ state: 'attached' });
    const fonts = await page.evaluate(() => document.documentElement.dataset.fonts);
    console.log(`typeface: ${fonts === 'ready' ? "the app's own (Atkinson Hyperlegible)" : `the system's (${fonts})`}`);
    if (fonts !== 'ready') note("The app's typeface didn't load, so this take shows the system font: record again.", true);
    // The size the film is made at (FILM): said, and noted when a Chrome didn't take the scale.
    const [cssW, cssH, scale] = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
    // This echoes what the recorder asked for; what Chrome really sent is checked on the frames at the end.
    console.log(`picture: ${cssW}×${cssH} at a scale of ${scale}, so ${Math.round(cssW * scale)}×${Math.round(cssH * scale)} frames`);
    if (TARGET === 'demo') await page.getByRole('note', { name: 'Demo mode' }).waitFor();
    else await prepareIncident(page, context);
    await page.waitForLoadState('networkidle').catch(() => {});
    const pill = page.locator('.pills a.pill');
    await page.waitForFunction(() => document.querySelector('.pills a.pill')?.textContent?.includes('On-device AI ready'), null, { timeout: 20_000 }).catch(async () => {
      throw new Error(
        `The device pill says "${await pill.textContent()}", not "On-device AI ready". Open Hybrid AI → Enable on-device AI, wait for "Gemini Nano ready", then run again.`,
      );
    });
    if (TARGET === 'live') {
      // A newer build fetched while this tab was open waits until no Lantern tab is open (vite.config.ts:
      // no skipWaiting), so the take films the build from before it. Said, not stopped: it may look the same.
      const newer = await page
        .evaluate(async () => {
          const r = await navigator.serviceWorker?.getRegistration();
          return r?.active ? (r.waiting ? 'waiting' : r.installing ? 'installing' : '') : '';
        })
        .catch(() => '');
      if (newer)
        note(
          `A newer build of Lantern is ${newer} in this Chrome, so this take films the build from before it. If that build changed anything on screen, reload Lantern's tab once, wait about 10 seconds, close the tab (⌘W), open ${URL} in a new window (⌘N), and record again (VIDEO_SCRIPT.md step 4).`,
        );
    }

    // A test of the recorder: the simulated model goes off script from here on (not in preparation).
    if (TEST_OFF_SCRIPT.length) {
      const replies = TEST_OFF_SCRIPT.flatMap((m): FakeReply[] => (m === TEST_SLOW ? [] : OFF_SCRIPT[m as OffScript]));
      await page.evaluate(
        ([r, ms]) => {
          const e2e = (window as unknown as { __lanternE2E: { replies?: FakeReply[]; latency?: number } }).__lanternE2E;
          e2e.replies = r;
          if (ms) e2e.latency = ms;
        },
        [replies, TEST_SLOW_MS] as const,
      );
      note(`Test take: the simulated Gemini Nano is off script (${TEST_OFF_SCRIPT.join(', ')}).`);
    }
    // Every wait in the film is bounded: one that doesn't say how long gives up after 30 s.
    page.setDefaultTimeout(30_000);

    // ---- filming ----
    if (CUT === 'rescue') {
      // ---- the rescue cut (the default): one trapped-person report, end to end (video/story.ts, RESCUE) ----
      // No title card (run 46): the film opens on the moment, stills of the note and the triaged card (run
      // 60), taken once the story is filmed (after s.stop(), below) and put in front. So filming starts on
      // the field, and the cut from the card lands here, as the signal goes. The field sits still a moment
      // first: the screencast's first frames can show the page as it was up to seconds before (the Hybrid AI
      // view, from the preparation) on a busy box, and start() keeps only frames from after this.
      // Run 53: the first 10 seconds land the rescue. Before, the cut came at 0:08 to the top of Field, and
      // the pointer went to the pill, the page scrolled to the note and the pointer went there, so the first
      // letter came at 0:11 and *is trapped* at 0:11.5, small. Those beats are set here, unfilmed: the note
      // where pointAt would scroll it (between the header and the caption), the pointer already on the
      // connection chip, so the film opens on the flip and goes straight to the note, typed close up.
      const field = page.getByLabel('Field note');
      const fb = await field.boundingBox();
      if (fb) {
        const [top, bottom] = [90, FILM.height - 120];
        const want = fb.height < bottom - top ? top + (bottom - top - fb.height) / 2 : top;
        await page.evaluate((dy) => window.scrollBy({ top: dy, behavior: 'instant' }), fb.y - want);
      }
      // Just under the chip, pointing up at it: on it, the pointer covered *Off* in *Offline* (run 53's first take).
      const net = await page.locator('.pill').first().boundingBox();
      if (net)
        await page.evaluate(
          ([x, y]) => {
            const c = document.getElementById('wt-cur')!;
            c.style.transition = 'none';
            c.style.transform = `translate(${x}px, ${y}px)`;
            void c.offsetWidth;
            c.style.transition = '';
          },
          [net.x + net.width / 2, net.y + net.height + 13] as const,
        );
      // Run 77: the signal is already gone and the typing caption already up when the film cuts here from
      // the opening. Run 76's take cut at 0:09.43 to the page at 1:1 with no caption, *Online* until 0:09.87,
      // and the caption came at 0:10.83: 1.4 s with nothing to read, then *Offline,* a beat after the chip.
      // Now both are set in the unfilmed second below (the route line under the note settles there too),
      // and the caption's cue starts with the film (sayFirst).
      await context.setOffline(true);
      await s.sayFirst(RESCUE.rescueTyping);
      await s.hold(1200);
      await s.start();

      // The signal goes as the first scene opens: *Online* under the pointer for a beat, then the connection
      // chip flips to *Offline*, and the note zooms in and is typed at once, the caption coming meanwhile
      // (say() takes 250 ms). On the build box the picture trails the clock, by more for the zoom than for
      // the flip, which is what shows the chip amber before the header leaves the frame. Run 53's takes,
      // read off the frames, set this order: the caption first with a 700 ms hold put *is trapped upstairs*
      // at 0:10.5, with 250 ms at 0:10.2; the flip first with no beat showed *Online* for only 0.2 s after
      // the cut (a flicker), with a 300 ms beat the words came at 0:10.0, with the caption between the zoom
      // and the typing at 0:10.5 (those read at 5 frames a second), and with the caption and the typing
      // together (this order) at 0:09.5 (read at 30), with *Online* on screen 0.4 s and the chip amber at
      // 0:08.4. The note is typed close up (twice the size until run 57, 1.75 since, with the street in
      // the zoom) so *James (64) trapped upstairs* (run 60's wording) reads in a small player. The pointer hides in the
      // zoom; since run 57 the sample photo is pressed in it without the pointer (below). Run 77: no flip on
      // film (above); the 1:1 page with the chip *Offline* under the pointer, then the zoom.
      await field.focus();
      // Run 57: one zoom from the first key to the redaction count, held above the caption: the note, the
      // line under it (the hint, then Gemini Nano's live read in its place) and the street. At run 55's 2x,
      // centred, the read's second line sat under the caption, the zoom ended before the read showed, and
      // the photo, the street and the count (*2 details redacted*) came at 1:1, too small to read.
      const typed = await field.boundingBox();
      const street = page.getByLabel('Street or landmark');
      const around = (await Promise.all([page.locator('#new-assessment .live').first(), street].map((l) => l.boundingBox().catch(() => null)))).filter((b) => !!b);
      // Run 63: the zoom is set before the first key, when the line under the note is its one-line hint;
      // Gemini Nano's read then takes two lines (chips, then the redaction count) and pushed the street
      // under the caption (run 62: *27 Hawthorn Drive* cut by it, the hint cut at the frame's bottom edge).
      // So the box allows the read's second line and the zoom is 1.6 (was 1.75), the street whole above the
      // caption; what is under the street (the route line and Assess) fades for the close up.
      const READ_GROWS = 31;
      if (typed) {
        const box = unionBox([typed, ...around]);
        await s.zoomIn({ ...box, height: box.height + READ_GROWS }, 1.6, ABOVE_CAPTION, '.field-grid > .stack, #new-assessment .assess__submit');
      }
      // Quicker than the long cut's 20 ms a key: the rescue's row has to reach the queue by 0:30, and the
      // note's first words have to be read by 0:10. The whole note is then held close up to be read.
      await page.keyboard.type(NOTES.trapped, { delay: 5 });
      const sample = page.getByRole('button', { name: /Tree on roof \(drawing\)/ });
      let filled = false;
      let assessReady = false;
      // Run 70: Assess pressed close up, and the result close up from its first frame (see below).
      let assessZoomed = false;
      if (typed) {
        // The read, close up, while the caption names it (about 0.4 s after the last key on the demo).
        await showLiveRead(false);
        await s.hold(1300);
        // The sample photo, pressed in the zoom without the pointer (a click would scroll the page up to
        // it): it keeps the typed note and fills the street it was drawn for, *27 Hawthorn Drive*, and the
        // read's count becomes the name and the house number.
        await sample.evaluate((el) => (el as HTMLElement).click());
        filled = await sampleStreet(street);
        if (filled) {
          await page.locator(`${LIVE_REDACT}`, { hasText: /\b2\b/ }).waitFor({ timeout: 3_000 }).catch(() => {});
          // Close up until the caption naming the read is nearly over (the first run 57 take left 2.4 s
          // of it over the form at 1:1); the next caption waits for it anyway, so nothing comes later.
          // Run 58: 0.6 s sooner than run 57, so the frames have caught up with the move back to 1:1 when
          // Assess's caption and press come (run 57's picture showed that caption 1.2 s after its cue).
          await s.hold(Math.max(1700, s.voiceLeft() * 1000 - 1400));
          // Run 70: on down to Assess, close up (run 69's take pressed it at 1:1, 0:18.0 to 0:22.3, the result
          // small until its zoom): the street, the route line (*1 photo stays on this device*, then *Gemini
          // Nano is reading 1 photo and the note on this device*) and the button. The read above fades as
          // the frame leaves it (the frame's top edge would cut its last line); Assess comes back. The header
          // and the page's footer (its line and *Quick tour*, under the caption there) go first, at once,
          // while out of the frame: the page scrolls inside the zoom, and the sticky header, which doesn't
          // scroll with the rest, came down into the frame's top for a frame (take 70a, 0:17.4).
          const ASSESS: ZoomSpan = { top: '#new-assessment .row-2', above: 6, bottom: '#assess-submit', below: 10, side: '#new-assessment .assess__submit' };
          const AWAY = '.topbar, .footer';
          await page.evaluate((away) => {
            document.querySelectorAll<HTMLElement>(away).forEach((el) => {
              el.dataset.wtFaded = '';
              el.style.transition = 'none';
              el.style.opacity = '0';
            });
          }, AWAY);
          assessZoomed = await s.zoomTo(ASSESS, 1.8, ABOVE_CAPTION, `.field-grid > .stack, #new-assessment .live, ${AWAY}`, true);
          if (assessZoomed) await page.waitForTimeout(550 + 100);
          // Back to 1:1 with Assess in view and the pointer on it, so it is pressed as its caption comes.
          else assessReady = await s.zoomOutTo('#assess-submit', '#field-note');
        } else await s.zoomOut();
      } else {
        await s.hold(200);
        await s.click(sample, 0);
        filled = await sampleStreet(street);
      }
      if (!filled) {
        await s.click(street, 100);
        await page.keyboard.type(RESCUE_STREET, { delay: 25 });
      }
      // The route preview (*1 photo stays on this device*) isn't pointed at: the result's zoom shows the route, and 0:30 is close.
      if (!typed) await showLiveRead();
      // Run 64: 300 (was 200): Assess comes back in 0.25 s once the close up is at 1:1, whole before the press.
      if (!assessZoomed) await s.hold(typed ? 300 : 400);

      const result = page.getByRole('region', { name: 'Assessment', exact: true });
      const assess = page.getByRole('button', { name: /Assess damage/ });
      // Run 70: the pointer shows on Assess where the close up drew it, clear of its words, before the caption.
      if (assessZoomed) await s.pointZoomed(assess);
      await s.say(RESCUE.rescueAssess);
      // Run 70: the result close up from its first frame. A hook set before the press runs where the result
      // renders (a MutationObserver: after Preact's render, before the browser paints it) and cuts from the
      // Assess close up straight to the result's top, close up, in that same task, as the cuts to Command and
      // to the request log are: the page to its top (where the app's reveal takes a result that fits there,
      // spotlight.ts revealResult: at the top its looks find nothing to do, so nothing scrolls under the
      // zoom), measured at 1:1, the zoom set with no move, the form and the result's facts hidden, the column
      // with the result shown. No frame shows the cleared form or the card small. Run 69's take showed the
      // result at 1:1 first, small, the demo banner over it (0:21.4 to 0:22.3), until its zoom; take 70a
      // glided there instead, and on this box the glide came as a still of the cleared form and one frame
      // between (0:20.6 to 0:21.5).
      const RESULT_FADE = '#new-assessment, #result .facts, #result .facts ~ *';
      const hooked =
        assessZoomed &&
        (await page
          .evaluate(
            ([w, h, cy, k, fade]) => {
              type Hook = { at: number; error?: string };
              const win = window as unknown as { __wtHook?: Hook; __wtHookStop?: () => void };
              const app = document.getElementById('app');
              if (!app) return false;
              const mo = new MutationObserver(() => {
                const top = document.querySelector('#result .result__top');
                if (!top?.querySelector('.route-badge')) return;
                mo.disconnect();
                const hook: Hook = { at: performance.now() };
                win.__wtHook = hook;
                try {
                  app.style.transition = 'none';
                  app.style.transform = '';
                  app.style.transformOrigin = '';
                  window.scrollTo({ top: 0, behavior: 'instant' });
                  // As zoomIn: the target's centre to (w/2, cy), held so the scaled app still covers the frame.
                  const r = app.getBoundingClientRect();
                  const b = top.getBoundingClientRect();
                  const [x, y] = [b.left + b.width / 2, b.top + b.height / 2];
                  const tx = Math.min((k - 1) * x, Math.max((1 - k) * (w - x), w / 2 - x));
                  const ty = Math.min((k - 1) * y, Math.max((1 - k) * (h - y), cy - y));
                  app.style.transformOrigin = `${x - r.left}px ${y - r.top}px`;
                  app.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
                  const cur = document.getElementById('wt-cur')!;
                  cur.style.transition = 'none';
                  cur.style.opacity = '0';
                  const next = new Set(document.querySelectorAll<HTMLElement>(fade));
                  const back: HTMLElement[] = [];
                  document.querySelectorAll<HTMLElement>('[data-wt-faded]').forEach((el) => {
                    if (next.has(el)) return;
                    el.style.transition = 'none';
                    el.style.opacity = '';
                    delete el.dataset.wtFaded;
                    back.push(el);
                  });
                  next.forEach((el) => {
                    el.dataset.wtFaded = '';
                    el.style.transition = 'none';
                    el.style.opacity = '0';
                  });
                  void app.offsetWidth;
                  cur.style.transition = '';
                  back.forEach((el) => (el.style.transition = ''));
                  app.style.transition = 'transform .55s cubic-bezier(.2,.7,.2,1)';
                } catch (e) {
                  hook.error = String(e);
                }
              });
              mo.observe(app, { childList: true, subtree: true });
              win.__wtHookStop = () => mo.disconnect();
              return true;
            },
            [FILM.width, FILM.height, FILM.height / 2, 1.7, RESULT_FADE] as const,
          )
          .catch(() => false));
      if (assessZoomed && !hooked) note('Assess: the hook for the result close up was not set, so the result is zoomed after it shows, as in run 69.');
      // Run 58: pressed as the caption comes (pass mark 3), the pointer already on it; else pointed at first.
      if (assessZoomed || assessReady) await s.press(assess, 300);
      else {
        await s.click(assess, 300);
        note('Assess: the button was not in view after the close up, so the press came after a scroll, later than its caption.');
      }
      const assessed = await assessOutcome(page, s, 'Assess', note);
      const resultAt = s.elapsed();
      // The hook goes whatever happened (the opening restages #result after the story).
      const hook = hooked
        ? await page
            .evaluate(() => {
              const win = window as unknown as { __wtHook?: { at: number; error?: string }; __wtHookStop?: () => void };
              win.__wtHookStop?.();
              const h = win.__wtHook;
              return h ? { ok: !h.error, error: h.error ?? '', since: performance.now() - h.at } : null;
            })
            .catch(() => null)
        : null;
      const resultClose = assessed === 'done' && !!hook?.ok;
      if (hook && resultClose) {
        // About as long as run 69's zoom held the result whole (2400 ms after its 550 ms move), from its first frame.
        await s.hold(Math.max(0, 2700 - hook.since));
        const y = await page.evaluate(() => scrollY);
        if (y >= 1) note(`Assess: the page scrolled ${Math.round(y)} px under the result's close up (the app's reveal), so the frame moved. Paste this into a bug report.`, true);
      } else {
        if (hooked && assessed === 'done') note(`Assess: the result was not filmed close up from its first frame (${hook ? hook.error : 'the hook never ran'}); zoomed after it showed, as in run 69.`);
        if (assessZoomed) await s.zoomOut();
        await s.settled();
        await showResult(assessed, true);
      }
      // The captions say someone is trapped: real Gemini Nano can answer otherwise.
      if (assessed === 'done' && !(await result.locator('.tag', { hasText: 'Person trapped' }).count()))
        note(
          `Assess: the result has no "Person trapped" ("${((await result.innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ').slice(0, 200)}"), though the captions follow a trapped person. Record again; if it happens twice, record the long cut (LANTERN_CUT=long) and paste this line into a bug report.`,
          true,
        );
      await s.hold(150);

      // Back online, and the coordinator's queue: the rescue's row, Critical, with its need and no name.
      // Run 57: the sync close up first. At 1:1 it was three small header chips (0:24 to 0:28), and the
      // caption came before the flip. Now: *Offline · … · 1 waiting to sync* read, the signal back
      // (*Online*), then the caption, and the report reaching the team (*All synced*).
      // Run 63: under the chips, the result card keeps its header (*waiting to sync*, then *Synced*) and
      // its route strip; the rest fades (the dashed line was under the caption, CRITICAL cut at the
      // frame's edge). The cut to Command below puts them back, before the opening restages #result.
      // Run 64: straight on from the result's close up (zoomTo), the form column still faded: run 63 went
      // back to 1:1 for a second between them (0:24.6), and its zoomOut brought the form back cut at the edge.
      // Run 70: the result was filmed at the page's top (above); the sync close up starts just past the demo
      // banner, where run 69's showResult went before its zoom, the scroll taken back by the zoom's translate
      // (nothing on screen moves), so the banner stays out of its frame. The app's reveal made its last look
      // 1.2 s after the result; this comes 3 s after it.
      if (resultClose)
        await page.evaluate(() => {
          const app = document.getElementById('app')!;
          const banner = document.querySelector('.demo-banner');
          if (!banner || !app.style.transform) return;
          const [zoomed, was] = [app.style.transform, app.style.transition];
          app.style.transition = 'none';
          app.style.transform = ''; // the banner's bottom at 1:1 (under the zoom a rect is k times its size)
          const d = Math.min(document.documentElement.scrollHeight - innerHeight, banner.getBoundingClientRect().bottom + scrollY) - scrollY;
          if (d >= 1) window.scrollTo({ top: scrollY + d, behavior: 'instant' });
          app.style.transform = d >= 1 ? zoomed.replace(/translate\(([-\d.e]+)px, ([-\d.e]+)px\)/, (_, x, y) => `translate(${x}px, ${+y + d}px)`) : zoomed;
          void app.offsetWidth;
          app.style.transition = was;
        });
      // Run 70: the header's backdrop blur off for this close up (film only; nothing is under the header at
      // this scroll, so it looks the same). Take 70a's frames came about 5 a second here, and *Online* came in
      // the same frame as the caption, 1.1 s after it on the page; a guess at the cost, a 14 px blur at 2×.
      // Take 70b, with it and the longer hold below: 7 frames in the glide (70a: 5), and the caption on the
      // device half for 1.0 s before *Online* (which of the two did that isn't separated). The cut to Command
      // removes it.
      if (resultClose)
        await page.evaluate(() =>
          document.head.append(Object.assign(document.createElement('style'), { id: 'wt-sync', textContent: '.topbar { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }' })),
        );
      // Run 77: the card's lower half (the cloud line, CRITICAL, the tags) fades first, in place, and the move
      // starts once it is gone: run 76 faded it during the glide, and it went down under the caption half
      // faded (0:23.43 to 0:23.63). zoomTo finds it faded and leaves it so.
      const SYNC_FADE = '#new-assessment, #result .result__top > :not(.route-badge), #result .result__top ~ *';
      await page.evaluate((fade) => {
        document.querySelectorAll<HTMLElement>(fade).forEach((el) => {
          el.dataset.wtFaded = '';
          el.style.transition = 'opacity .2s';
          el.style.opacity = '0';
        });
      }, SYNC_FADE);
      await s.hold(350);
      const chips = await s.zoomTo('header .pills', 2, FILM.height / 2, SYNC_FADE);
      // Run 65: the caption first, its switch still on the device half, then the signal back: the switch
      // moves to the cloud half on the page's online event, in the frame the chip says *Online* (run 65's
      // first take showed the caption after the sync, 1.2 s after *Online*: the sync keeps the page busy).
      // Run 70: both run 69 takes showed the cloud half lit from the caption's first frame (the signal came
      // back 250 ms after say(), as the caption faded in), and take 70a, with 700 ms here, the caption and
      // *Online* in one frame. Now the caption is up whole on the device half, the chip *Offline*, for about a
      // second first; the hold before it is 300 ms shorter (was 750) for the row's time.
      if (chips) await s.hold(450);
      await s.say(RESCUE.rescueQueue);
      if (chips) await s.hold(1300);
      await context.setOffline(false);
      const syncing = page.getByText('All synced').waitFor({ timeout: FAKE_AI ? 3_000 : 30_000 }).then(
        () => true,
        () => false,
      );
      if (chips) {
        // The demo's sync takes 0.9 s; a real one waits for Firestore, which the film doesn't wait out.
        await Promise.race([syncing, s.hold(FAKE_AI ? 1_500 : 4_000)]);
        await s.hold(600);
        // Then a cut to the queue: Command pressed in the zoom, and the app put back at 1:1 at the row
        // before the browser paints again (Preact renders the view in a microtask). In the first run 57
        // take the pointer's trip up to the tab scrolled the demo banner in and the row came at 0:31.5;
        // in the second, a reset after Playwright found the row left one frame of Command's top at 2x.
        await s
          .tab('Command')
          .evaluate(async (tab, street) => {
            const app = document.getElementById('app')!;
            const find = () =>
              [...document.querySelectorAll('.prio__item')].find(
                (r) => r.textContent?.includes(street) && [...r.querySelectorAll('.tag')].some((t) => t.textContent?.includes('Person trapped')),
              );
            (tab as HTMLElement).click();
            let row = find();
            for (let i = 0; i < 6 && !row; i++) row = await Promise.resolve().then(find);
            for (let i = 0; i < 90 && !row; i++) row = await new Promise<Element | undefined>((r) => requestAnimationFrame(() => r(find())));
            document.getElementById('wt-sync')?.remove(); // run 70: the header's blur back with the cut
            app.style.transition = 'none';
            app.style.transform = '';
            app.style.transformOrigin = '';
            // The sync close up's faded rows, back while Field is out of view (run 63).
            document.querySelectorAll<HTMLElement>('[data-wt-faded]').forEach((el) => {
              el.style.transition = 'none';
              el.style.opacity = '';
              delete el.dataset.wtFaded;
            });
            if (row) window.scrollTo({ top: row.getBoundingClientRect().top + window.scrollY - 110, behavior: 'instant' });
            void app.offsetWidth;
            app.style.transition = '';
          }, RESCUE_HOME.street)
          .catch(() => {});
        // The pointer stays hidden: the row's zoom comes next, and its zoomOut shows it again.
      } else await s.click(s.tab('Command'), 300);
      const row = page
        .locator('.prio__item')
        .filter({ hasText: RESCUE_HOME.street })
        .filter({ has: page.locator('.tag', { hasText: 'Person trapped' }) })
        .first();
      await row.waitFor({ timeout: 2_500 }).catch(() => {});
      const rowText = (await row.count()) ? ((await row.innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ') : '';
      if (rowText) {
        // A cut to the row, not a scroll down Command: it is the moment the film is built around, and a
        // smooth scroll past the tiles cost about a second before it (harness takes, run 40).
        await row.evaluate((el) => window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 110, behavior: 'instant' }));
        // Run 57: straight into the zoom, with no pointer on the row first (0.6 s of the queue at 1:1).
        const shownAt = s.elapsed();
        if (assessed === 'done') rescueAt = { result: resultAt, row: shownAt };
        const tier = ((await row.locator('.tier').first().textContent().catch(() => '')) ?? '').trim();
        // Written now (a take that stops still says where the row was), and again once the opening is put in front.
        rowNote = { text: '', redo: false };
        notes.push(rowNote);
        const writeRowNote = (at: number) => {
          rowNote!.text = `Rescue: its ${tier || 'unranked'} row was on screen at ${mmss(at)} on the recorder's clock; the film can show it 1–3 s later, so check there (the mark: by 0:30 in the film)${at > ROW_LATE ? `. It may be after the mark in the film. That alone doesn't spoil the take: ${assessed === 'done' ? "*Cut for 0:30*, after the film is written, says what to cut to bring it sooner (the last line says record again only if the row is still after 0:30 with the cut), or " : 'for a sooner row, '}warm Gemini Nano up (Hybrid AI → Diagnostics → Run the on-device check) and record again` : ''}.`;
        };
        writeRowNote(shownAt);
        rewriteRowNote = (shift) => writeRowNote(shownAt + shift);
        if (!(await row.getAttribute('class'))?.includes('prio--critical')) note(`Queue: the rescue's row is ranked ${tier}, not Critical, though the caption says Critical ("${rowText.slice(0, 160)}").`, true);
        if (RESCUE_HOME.secret.test(rowText)) note(`Queue: the rescue's row shows its name or house number ("${rowText.slice(0, 160)}"). Don't use this take; paste this into a bug report.`, true);
        // Run 60: the opening no longer shows R01 (it checked the top row), so the caption's *puts it first* is checked here.
        const rank = await row.evaluate((el) => [...document.querySelectorAll('#priority .prio__item')].indexOf(el)).catch(() => -1);
        if (rank > 0) note(`Queue: the rescue's row is number ${rank + 1} in the queue, not first, though the caption says the queue puts it first ("${rowText.slice(0, 120)}"). Record again; if it happens twice, paste this line into a bug report.`, true);
        // The cards beside the queue fade for the zoom (at 1.5 they were cut mid-word at the right edge).
        // Run 63: so do the header (cut at the frame's top and right edges), the cards above the queue that
        // the header then shows, and the rows under R01 (R02 sat under the caption): R01 alone, in its card.
        // Run 69: the close up stays; the payload's glides on from it (no frame at 1:1 between them).
        await s.zoomOn(row, 1.5, 2400, '.command-grid > :not(#priority), .command > :not(.command-grid), .topbar, #priority .prio__item ~ .prio__item', true);
        // Run 54: the caption says it reached the team last; its row says so from its own record, once the
        // write has reached the team. Read after the zoom, so it is what the zoom showed.
        const words = ((await row.innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ');
        const arrival = /Arrived after \d+ others?/.test(words) && /No signal/.test(words);
        if (FAKE_AI) {
          // The harness's fake Google endpoints give Firestore no backend: nothing reaches the team, so no
          // row can say it arrived. Expected in a test take, never a reason to record again.
        } else if (!arrival && TARGET === 'demo') {
          note(`Queue: the rescue's row doesn't say *No signal* and *Arrived after … others* ("${words.slice(-120)}"), though the caption says it reached the team last. Record again; if it happens twice, paste this line into a bug report.`, true);
        } else if (!arrival) {
          // Live: the words come when Firestore confirms the write, which a slow network can take longer
          // than the zoom. The film is still right without them, so this is a note, not a reason to retake.
          note(`Queue: during the zoom the rescue's row didn't yet say *No signal* and *Arrived after … others* ("${words.slice(-120)}"): Firestore hadn't confirmed the write yet. The film is still right; a take where they show is better, if you have time.`);
        }
      } else {
        note(`Queue: no row for ${RESCUE_HOME.street} with "Person trapped" in the priority queue, though the caption says it ranks Critical.`, true);
        await s.pointAt(page.locator('#priority'));
        await s.hold(1400);
      }

      // Run 69: the payload read close up, as Generate and the request log are, with no frame at 1:1 from the
      // row to the drill's end. In the demo a teammate's report reaches the team on the first 5 s check after
      // the signal is back (0:33.4 in run 68's take), and the link's numbers change with it (3.2 KB, 10 of 10,
      // to 3.5 KB, 11 of 11). Read close up, they should be the ones Generate sends: the row's close up holds
      // until that report has come, at most 2.5 s past the row's caption.
      const rowZoomed = await page.evaluate(() => !!document.getElementById('app')?.style.transform).catch(() => false);
      if (TARGET === 'demo' && rowZoomed) {
        const came = await page
          .waitForFunction((area) => [...document.querySelectorAll('#priority .prio__item')].some((r) => r.textContent?.includes(area)), TEAMMATE_AREA, {
            timeout: Math.round(s.voiceLeft() * 1000) + 2_500,
            polling: 100,
          })
          .then(
            () => true,
            () => false,
          );
        if (!came) note(`Payload: the teammate's report (${TEAMMATE_AREA}) hadn't reached the team by the payload's close up, so the link's numbers may change on screen.`);
      }
      await s.say(RESCUE.rescuePayload);
      const payloadToggle = page.locator('#sitrep .payload > button').first();
      const payloadNote = (line: Awaited<ReturnType<typeof showPayloadLine>>) => {
        if (line.status === 'private')
          note(`Payload: the rescue's line in the cloud payload shows its name or house number ("${line.text.slice(0, 200)}"). Don't use this take; paste this into a bug report.`, true);
        else if (line.status === 'missing') note(`Payload: no line for ${RESCUE_HOME.street} with "trapped" in the payload preview, so it was not shown enlarged, though the caption says the need goes.`, true);
      };
      // From the row straight across to the card's payload link, with room kept under it for the preview:
      // the link is pressed there, the preview opens into the frame, and the rescue's own line (the app marks
      // it) is read under what never leaves (*No photos. No names. No house numbers. No coordinates.*) until
      // the caption ends. The card's title and plan fade (the frame's top edge would cut them); Generate's
      // close up brings them back, and closes the preview as it glides there.
      const PAYLOAD: ZoomSpan = { top: '#sitrep .payload', above: 8, bottom: '#sitrep .payload__promise', below: 130, side: '#sitrep .payload' };
      let payloadOpen = false;
      const payloadZoomed = rowZoomed && (await s.zoomTo(PAYLOAD, 1.8, ABOVE_CAPTION, '.command-grid > :not(#sitrep), .command > :not(.command-grid), .topbar, #sitrep > :not(.payload)', true));
      if (payloadZoomed) {
        await page.waitForTimeout(550 + 700);
        // The press and the box's first scroll in one task. CommandView scrolls the open box to the rescue's
        // line after the first paint, reading its rects under this zoom, so on its own it would land k times
        // too far and the film would scroll back (take 69a). Placed here where that scroll adds nothing
        // (the line pad/k under the box's top edge), the box opens on the line and stays put.
        await s.pointZoomed(payloadToggle);
        await payloadToggle.evaluate(async (button, street) => {
          const c = document.getElementById('wt-cur')!;
          c.classList.remove('click');
          void c.offsetWidth;
          c.classList.add('click');
          (button as HTMLElement).click();
          for (let i = 0; i < 10; i++) await Promise.resolve(); // Preact renders in a microtask
          const pre = document.querySelector<HTMLElement>('#sitrep .payload__text');
          const line = [...(pre?.querySelectorAll<HTMLElement>('mark.payload__mine') ?? [])].find((m) => m.textContent?.includes(street));
          if (!pre || !line) return;
          const box = pre.getBoundingClientRect();
          const k = box.height / pre.offsetHeight || 1;
          const pad = parseFloat(getComputedStyle(pre).paddingTop) || 0;
          pre.scrollTop += (line.getBoundingClientRect().top - box.top - pad) / k;
          // Run 70: the lines after the rescue's fade out under it (run 69's take showed R02, Oak Avenue,
          // under the caption the whole time). The box unmounts at Hide, the mask with it.
          const end = (line.getBoundingClientRect().bottom - pre.getBoundingClientRect().top) / k;
          pre.style.maskImage = `linear-gradient(#000 ${Math.round(end + 2)}px, transparent ${Math.round(end + 22)}px)`;
        }, `area: ${RESCUE_HOME.street} |`);
        await page.evaluate(() => (document.getElementById('wt-cur')!.style.opacity = '0'));
        // The rescue as the cloud gets it: its need (trapped) is there; its name and house number aren't.
        const payloadLine = await showPayloadLine(RESCUE_HOME, false);
        payloadNote(payloadLine);
        payloadOpen = (await payloadToggle.getAttribute('aria-expanded').catch(() => null)) === 'true';
        const mark = await page.locator('#sitrep mark.payload__mine').filter({ hasText: `area: ${RESCUE_HOME.street} |` }).first().boundingBox({ timeout: 2_000 }).catch(() => null);
        if (payloadLine.status === 'shown' && mark && mark.y + mark.height > FILM.height - 130)
          note(`Payload: the rescue's line runs under the caption in its close up (its bottom at ${Math.round(mark.y + mark.height)} px of ${FILM.height}). Paste this into a bug report.`, true);
      } else {
        if (rowZoomed) await s.zoomOut();
        await s.click(page.getByRole('button', { name: /Preview exactly what the model receives/ }), 500);
        const payloadLine = await showPayloadLine(RESCUE_HOME);
        if (payloadLine.status === 'shown') {
          await s.zoomAt(payloadLine.box, 1.6, 2400, '', true);
          // Run 66: back on the preview's link, which closes it, so the card's top (Generate, its plan, the
          // drill's line and where the report starts) fits the next scene's close up.
          if (!(await s.zoomOut('#sitrep .payload > button'))) await s.pointAt(payloadToggle);
        } else {
          payloadNote(payloadLine);
          await s.hold(2300);
          await s.pointAt(payloadToggle);
        }
        await page.evaluate(() => CSS.highlights?.delete('wt-line'));
        if ((await payloadToggle.getAttribute('aria-expanded').catch(() => null)) === 'true') await s.press(payloadToggle, 300);
      }
      const synced = await syncing;
      if (!synced && !FAKE_AI)
        note(`Back online: no "All synced" within 30 s (the pill says "${(await page.locator('.pill').nth(2).textContent().catch(() => ''))?.trim()}"), though the caption says the report syncs. Check the network and Firestore.`, true);

      // Run 66: the report written in one close up, pressed there, as the drill is. Run 69: it comes from the
      // payload's close up, which closes the preview and glides up to it (else, as in run 66, the card's top
      // comes under the header, the pointer gliding to Generate with it), then the close up: *Situation report*,
      // Generate, its plan and the drill's line. The press, then straight on (no frame at 1:1) to the
      // label as the report starts under it: *Cloud · Gemini · writing…* turns *Cloud · Gemini · 1.4 s ·
      // Firebase AI Logic* on screen. A rule fades the report out after its first lines (the rest would sit
      // under the caption) and what mounts under it; it goes for the glide down to the first priority
      // action, with the label still at the frame's top. The close ups after the first fade the card's
      // parts above them, which the frame's top edge would cut, and scroll the page inside the zoom (zoomTo).
      // Every way out of this scene and the drill's ends at 1:1, the rule gone (the tab cut removes it).
      await s.say(RESCUE.rescueSitrep);
      const generate = page.getByRole('button', { name: /^Generate/ });
      const FADE = '.command-grid > :not(#sitrep), .command > :not(.command-grid), .topbar';
      const FADE_LABEL = `${FADE}, #sitrep > :not(.sitrep__drill):not(.sitrep__out)`;
      const FADE_REPORT = `${FADE}, #sitrep > :not(.sitrep__out)`;
      const MASK =
        '#sitrep .sitrep__out > :not(.sitrep__meta):not(.takeover):not(.md), #sitrep .sitrep__out > .takeover ~ .md { opacity: 0 !important; transition: opacity .35s !important; } #sitrep .sitrep__out > .md { mask-image: linear-gradient(#000 2.6em, transparent 4.6em); }';
      const setRule = (css: string | null) =>
        page.evaluate((css) => {
          let rule = document.getElementById('wt-drill');
          if (css === null) return rule?.remove();
          if (!rule) document.head.append((rule = Object.assign(document.createElement('style'), { id: 'wt-drill' })));
          rule.textContent = css;
        }, css);
      // The label and the report's first lines, under the drill's line (the frame the drill is pressed in).
      const LABEL: ZoomSpan = { top: '#sitrep .sitrep__drill', above: 6, bottom: '#sitrep .sitrep__meta', below: 150, side: '#sitrep .sitrep__out' };
      const LABEL_ONLY: ZoomSpan = { top: '#sitrep .sitrep__meta', above: 10, bottom: '#sitrep .sitrep__meta', below: 150, side: '#sitrep .sitrep__out' };
      const top: ZoomSpan = { top: '#sitrep', above: 2, bottom: '#sitrep .sitrep__drill', below: 44, side: '#sitrep' };
      let zoomed = false;
      if (payloadZoomed) {
        // Run 69: from the payload's close up, *Hide exactly what the model receives* pressed there, and in the
        // same task (the preview's collapse rendered, the card measured at 1:1) the glide up to the card's top,
        // so the move starts in the frame the preview closes (take 69b: two frames of the ease's slow start show
        // the closed link where it was). The page scrolls inside the zoom.
        zoomed = payloadOpen
          ? await s.pressAndGlide(payloadToggle, '#sitrep .payload > button', top, 1.8, ABOVE_CAPTION, FADE, true)
          : await s.zoomTo(top, 1.8, ABOVE_CAPTION, FADE, true);
        if (!zoomed) await s.zoomOut();
        await page.evaluate(() => CSS.highlights?.delete('wt-line'));
      }
      const cardAt = zoomed
        ? null
        : await page.evaluate(() => {
            const card = document.getElementById('sitrep');
            const bar = document.querySelector('.topbar');
            return card && bar ? card.getBoundingClientRect().top - bar.getBoundingClientRect().bottom - 10 : null;
          });
      if (cardAt !== null) {
        // The card's top 10 px under the header; the pointer to where Generate will be, in the same move.
        const g = await generate.boundingBox({ timeout: 2_000 }).catch(() => null);
        await page.evaluate(
          ([dy, gx, gy]) => {
            window.scrollBy({ top: dy, behavior: 'smooth' });
            if (gx !== null) document.getElementById('wt-cur')!.style.transform = `translate(${gx}px, ${gy}px)`;
          },
          [cardAt, g ? g.x + Math.min(g.width / 2, 60) : null, g ? g.y + g.height / 2 - cardAt : 0] as const,
        );
        const to = await page.evaluate((dy) => Math.max(0, Math.min(document.documentElement.scrollHeight - innerHeight, scrollY + dy)), cardAt);
        for (let i = 0; i < 30 && Math.abs((await page.evaluate(() => scrollY)) - to) > 2; i++) await page.waitForTimeout(100);
        await page.waitForTimeout(150);
        zoomed = await s.zoomTo(top, 1.8, ABOVE_CAPTION, FADE);
        if (!zoomed) zoomed = await s.zoomTo({ ...top, bottom: '#sitrep .payload', below: 56 }, 1.8, ABOVE_CAPTION, FADE);
      }
      // The report's reveal (spotlight.ts) must find nothing to do under the close up: a scroll of its own
      // would move the frame as it writes. Watched before the glide (its first look) and after (the rest).
      let moved = 0;
      if (zoomed) {
        await setRule(MASK);
        await page.waitForTimeout(650);
        const y0 = await page.evaluate(() => scrollY);
        await s.pressZoomed(generate, 0);
        // The label mounts as the press renders: then the glide to it, while it writes.
        await page.locator('#sitrep .sitrep__meta').first().waitFor({ timeout: 3_000 }).catch(() => {});
        moved = (await page.evaluate(() => scrollY)) - y0;
        if (!(await s.zoomTo(LABEL, 1.8, ABOVE_CAPTION, FADE_LABEL, true))) await s.zoomTo(LABEL_ONLY, 1.8, ABOVE_CAPTION, FADE_LABEL, true);
      } else await s.click(generate, 300);
      const y1 = await page.evaluate(() => scrollY);
      const drafted = await firstOf(page, { done: '.sitrep__out[aria-busy="false"] .route-badge', failed: '.sitrep p.error[role="alert"]' }, 120_000);
      if (zoomed) moved += (await page.evaluate(() => scrollY)) - y1;
      if (Math.abs(moved) > 2)
        note(`SITREP: the page scrolled ${Math.round(moved)} px under the close up (the report's reveal), so the frame moved as it wrote. Paste this into a bug report.`, true);
      if (drafted === 'done') {
        const badge = page.locator('.sitrep__out[aria-busy="false"] .route-badge').first();
        const route = (await badge.innerText({ timeout: 2_000 }).catch(() => '')).trim().replace(/\s+/g, ' ');
        if ((await badge.getAttribute('class').catch(() => ''))?.includes('is-cloud')) note(`SITREP: written (${route}).`);
        else note(`SITREP: drafted on this device (${route}), not in the cloud as the caption and its chapter say. Check Firebase AI Logic and App Check (Diagnostics), then record again.`, true);
        // The label as it ends, read close up; then its first priority action, which the caption says is the rescue.
        if (zoomed) await s.hold(1100);
        else {
          await s.pointAt(badge, { beside: true });
          await s.hold(900);
        }
        const firstItem = '#sitrep .sitrep__out[aria-busy="false"] ol li';
        const first = page.locator(firstItem).first();
        const firstText = ((await first.innerText({ timeout: 2_000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ');
        if (/trapped|rescue/i.test(firstText)) {
          if (zoomed) {
            // From the label down to the first action, in one frame: the label, the report's first lines, the
            // rescue and the next action. What follows them goes (it would sit under the caption, through it).
            await setRule(
              '#sitrep .sitrep__out > :not(.sitrep__meta):not(.md), #sitrep .sitrep__out .md ol:first-of-type > li:nth-child(n+3), #sitrep .sitrep__out .md ol:first-of-type ~ * { opacity: 0 !important; }',
            );
            const REPORT: ZoomSpan = { top: '#sitrep .sitrep__meta', above: 8, bottom: firstItem, below: 10, side: '#sitrep .sitrep__out' };
            if (!(await s.zoomTo(REPORT, 1.6, ABOVE_CAPTION, FADE_REPORT, true))) await s.zoomTo(firstItem, 1.6, ABOVE_CAPTION, FADE_REPORT, true);
            await s.hold(550 + 2000);
          } else {
            await s.pointAt(first, { beside: true }); // scrolls it into view first
            await s.zoomOn(first, 1.6, 2400);
          }
        } else {
          note(`SITREP: its first priority action is not a rescue ("${firstText.slice(0, 160)}"), though the caption says it is. Record again.`, true);
          await s.hold(800);
        }
      } else {
        const why = drafted === 'failed' ? `failed ("${(await page.locator('.sitrep p.error[role="alert"]').first().textContent().catch(() => ''))?.trim()}")` : 'was not done after 120 s';
        note(`SITREP: the situation report ${why}, though the caption says Gemini writes it.`, true);
        if (zoomed) {
          await setRule(null);
          await s.zoomOut();
          zoomed = false;
        }
        await s.pointAt(page.locator('.sitrep').first());
        await s.hold(800);
      }

      // Run 49: the drill. The cloud's stream is cut partway on purpose (that one request; the app stays
      // online) and Gemini Nano on the device redrafts the report: the strip says so in the route colours.
      // Offered only with Gemini Nano ready; the scene moves on once the take-over shows, not when it ends.
      const drillButton = page.getByRole('button', { name: 'Drill: lose the signal while it writes' });
      if (drafted === 'done' && (await drillButton.isVisible().catch(() => false))) {
        await s.say(RESCUE.rescueDrill);
        // Run 64: the hand-off in one close up, pressed there; run 66: glided to from the report's (the
        // same frame as its label's). It holds the drill's line, the card's header (*Cloud · Gemini · 1.4 s*,
        // the report just written) and room for the strip; the press turns the header to *Cloud · Gemini ·
        // writing…* over the cloud's first words, then the cut: *On-device · Gemini Nano · writing…* over the
        // strip (*Cloud: signal lost … (drill) → Gemini Nano on this device is redrafting it*). The drill's
        // line stays put while it writes (run 64), so nothing in the frame jumps. The rule fades the card's
        // other parts (what mounts during the zoom fades with them) and fades the report out after its first
        // lines, with no change to the layout; the cards beside and the app's header fade as usual.
        if (!zoomed) await s.pointAt(drillButton);
        const inFrame = await s.zoomTo(LABEL, 1.8, ABOVE_CAPTION, FADE_LABEL, true);
        // On with the move (the report's lines past its first ones go as the frame glides up to them).
        await setRule(MASK);
        if (inFrame) {
          await page.waitForTimeout(650);
          await s.pressZoomed(drillButton, 150);
        } else {
          await setRule(null);
          if (zoomed) await s.zoomOut('#sitrep .sitrep__drill button');
          await s.press(drillButton, 150);
        }
        zoomed = inFrame;
        // The cut comes 0.4 s after the cloud's first words; a cloud that finishes sooner leaves its note.
        const drill = await firstOf(page, { over: '#sitrep .takeover', missed: '#sitrep .sitrep__missed' }, 30_000);
        if (drill === 'over') {
          const strip = page.locator('#sitrep .takeover').first();
          const said = ((await strip.innerText({ timeout: 2_000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ');
          note(`Drill: ${said.slice(0, 200)}`);
          // Held a fixed time once the strip shows, not until the redraft ends (a real Gemini Nano is slower).
          if (zoomed) await s.hold(2600);
          else {
            await s.pointAt(strip);
            await s.zoomOn(strip, 1.7, 2600);
          }
        } else {
          note(
            drill === 'missed'
              ? 'Drill: the cloud finished its report before the drill could cut it (a fast cloud), so no take-over was shown, though the caption says Gemini Nano takes over. Record again, or cut this scene.'
              : 'Drill: no take-over within 30 s, though the caption says Gemini Nano takes over. Record again, or cut this scene.',
            true,
          );
          await s.hold(1200);
        }
      } else if (drafted === 'done')
        note('Drill: not offered (Gemini Nano not ready, or a cloud-only plan), so the drill scene was left out.');
      // Run 70: from the drill's close up the film cuts straight to the log's (below), with no move home, no
      // frame of Command at 1:1 and no pointer trip to the tab (run 69's take: 2.9 s, 0:53.9 to 0:56.8).
      const fromDrill = zoomed;

      // The split, from the app's own receipts: the two on-device calls sent 0 B; the cloud's, the lines.
      // The log is Hybrid AI's sixth card, 2,000 px and more down the page (Tour.tsx, showReceipts): scrolling
      // there took 6 s of this 10 s scene in a take (run 40), so the film cuts to it. Run 67: read close up,
      // as the report and the drill are (run 66 filmed it at 1:1, its last row under the caption). The tab
      // is pressed and, in that same task (Hybrid AI's code is already here, so it renders in a microtask),
      // the photo's receipt opens, the rows are named, the page scrolls and the close up is set with no
      // move: the film cuts from the tab straight to the volunteer's two requests at the door (*Photo triage*
      // and *Live extraction*: *On-device · Gemini Nano*, *0 B sent*, the photo's *Why*). Then it glides up
      // to the card's top and the situation report's two (*Cloud · Gemini · 1.4 s*, *3.5 KB sent*; the
      // drill's on-device *fallback*, its receipt open), and back to 1:1, the log's top under the header.
      // Every way out ends at 1:1.
      await s.say(RESCUE.rescueLog);
      const hybridTab = s.tab('Hybrid AI');
      if (!fromDrill) {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await s.pointAt(hybridTab);
        await page.evaluate(() => {
          const c = document.getElementById('wt-cur')!;
          c.classList.remove('click');
          void c.offsetWidth;
          c.classList.add('click');
        });
        await page.waitForTimeout(150);
      }
      const LOG_FADE = '.topbar, .hybrid-grid > :not(#log)';
      const logCut = await hybridTab
        .evaluate(
          async (tab, [w, h, cy, kMax, fade]) => {
            document.getElementById('wt-drill')?.remove();
            // Run 70: from a close up (the drill's), back to 1:1 and the faded parts back in this same task,
            // before anything is measured; no frame shows it (the close up below is set in this task too).
            const app = document.getElementById('app')!;
            app.style.transition = 'none';
            app.style.transform = '';
            app.style.transformOrigin = '';
            document.querySelectorAll<HTMLElement>('[data-wt-faded]').forEach((el) => {
              el.style.transition = 'none';
              el.style.opacity = '';
              delete el.dataset.wtFaded;
            });
            (tab as HTMLElement).click();
            const settle = async () => {
              for (let i = 0; i < 8; i++) await Promise.resolve();
            };
            await settle();
            const rows = [...document.querySelectorAll<HTMLElement>('#log .log__list > li')];
            const name = (li: HTMLElement) => li.querySelector('.log__head strong')?.textContent?.trim() ?? '';
            const door = rows.filter((li) => /^(Photo triage|Live extraction)$/.test(name(li)));
            const report = rows.filter((li) => name(li) === 'Situation report');
            if (!door.length) return { zoomed: false, k: 0, widthB: 0, rows: rows.length };
            door.forEach((li) => (li.dataset.wtRow = 'a'));
            report.forEach((li) => (li.dataset.wtRow = 'b'));
            report.at(-1)?.setAttribute('data-wt-end', 'b');
            report.find((li) => li.querySelector('.log__head .route-badge.is-cloud'))?.setAttribute('data-wt-cloud', '');
            // Two receipts open: the photo's (its *Why*: it stays on this device) and the drill's redraft, whose
            // summary (run 68) says where its bytes went (*on-device · 2.8 s · 0 B sent · 3.0 KB went on the
            // cloud try that was cut*) and whose attempts show both tries (*Cloud only … 3.0 KB out · Signal cut
            // on purpose (drill).*, *No signal: …*, then *On-device only → on-device … 0 B out · ok*).
            const fallback = report.find((li) => li.querySelector('.log__head .tag'));
            for (const li of [door.find((li) => name(li) === 'Photo triage'), fallback]) {
              const toggle = li?.querySelector<HTMLButtonElement>('.receipt__toggle');
              if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
            }
            await settle();
            // How far right the rows' words (and badges) go: a close up as wide as them, not the card.
            const right = (els: HTMLElement[]) => {
              let m = 0;
              for (const el of els) {
                const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                for (let n = walk.nextNode(); n; n = walk.nextNode()) {
                  if (!n.textContent?.trim()) continue;
                  const range = document.createRange();
                  range.selectNodeContents(n);
                  for (const q of range.getClientRects()) if (q.width > 1) m = Math.max(m, q.right);
                }
                el.querySelectorAll('.route-badge, .tag').forEach((b) => (m = Math.max(m, b.getBoundingClientRect().right)));
              }
              return m;
            };
            const left = rows[0].getBoundingClientRect().left;
            const widthA = right(door) + 16 - left;
            const widthB = report.length ? right(report) + 16 - left : 0;
            const span = () => {
              const top = door[0].getBoundingClientRect().top - 6;
              return { top, height: door.at(-1)!.getBoundingClientRect().bottom + 6 - top };
            };
            let a = span();
            const k = Math.min(kMax, (w - 60) / widthA, (2 * cy - 20) / a.height);
            if (k < 1.2) return { zoomed: false, k, widthB, rows: rows.length };
            window.scrollTo({ top: scrollY + a.top + a.height / 2 - cy, behavior: 'instant' });
            a = span();
            // As zoomIn: the span's centre to (w/2, cy), held so the scaled app still covers the frame.
            const r = app.getBoundingClientRect();
            const [x, y] = [left + widthA / 2, a.top + a.height / 2];
            const tx = Math.min((k - 1) * x, Math.max((1 - k) * (w - x), w / 2 - x));
            const ty = Math.min((k - 1) * y, Math.max((1 - k) * (h - y), cy - y));
            app.style.transition = 'none';
            app.style.transformOrigin = `${x - r.left}px ${y - r.top}px`;
            app.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
            // The pointer goes at the cut, not over its fade (take 67b showed it one frame over the close up).
            const cur = document.getElementById('wt-cur')!;
            cur.style.transition = 'none';
            cur.style.opacity = '0';
            void cur.offsetWidth;
            cur.style.transition = '';
            document.querySelectorAll<HTMLElement>(fade).forEach((el) => {
              el.dataset.wtFaded = '';
              el.style.transition = 'none';
              el.style.opacity = '0';
            });
            void app.offsetWidth;
            app.style.transition = 'transform .55s cubic-bezier(.2,.7,.2,1)';
            return { zoomed: true, k, widthB, rows: rows.length };
          },
          [FILM.width, FILM.height, ABOVE_CAPTION, 1.8, `${LOG_FADE}, #log > .card__head, #log [data-wt-row="b"]`] as const,
        )
        .catch(() => null);
      const logRow = (task: string) => page.locator('#log .log__list > li').filter({ has: page.locator('.log__head strong', { hasText: task }) }).first();
      // The cloud's SITREP: after the drill, the newest Situation report row is its on-device redraft, so
      // the row whose own badge says Cloud (both filters before .first(), or it points at nothing).
      const cloudSitrep = page
        .locator('#log .log__list > li')
        .filter({ has: page.locator('.log__head strong', { hasText: 'Situation report' }) })
        .filter({ has: page.locator('.log__head .route-badge.is-cloud') })
        .first();
      if (logCut?.zoomed) {
        note(`Request log: close up at ${logCut.k.toFixed(2)}× on the requests at the door.`);
        await s.hold(3200);
        const photoRoute = (await logRow('Photo triage').locator('.route-badge').first().getAttribute('class', { timeout: 1_000 }).catch(() => '')) ?? '';
        if (!photoRoute.includes('is-device')) note(`Request log: no on-device Photo triage row ("${photoRoute}"), though the caption says the photo stayed on the device.`, true);
        if (!(await cloudSitrep.count())) note('Request log: no Situation report row that ran in the cloud, though the caption says de-identified lines went to the cloud.', true);
        // Up to the situation report's rows (the rows at the door fade as the frame leaves them; the card's
        // title, which the frame's top edge would cut, stays out until 1:1).
        const REPORTS: ZoomSpan = { top: '#log [data-wt-row="b"]', above: 6, bottom: '#log [data-wt-end="b"]', below: 6, side: '#log .log__list > li', width: logCut.widthB };
        if (logCut.widthB > 0 && (await s.zoomTo(REPORTS, 1.8, ABOVE_CAPTION, `${LOG_FADE}, #log > .card__head, #log [data-wt-row="a"]`, true))) await s.hold(550 + 3100);
        else note('Request log: the situation report rows were not shown close up (none in the log, or not on the page).', true);
        // Back to 1:1, the log's top under the header, the faded parts back at once as the move starts. On this
        // long page an opacity fade stalls the picture: timed after the move (take a) the log sat at 1:1 with no
        // header and no door rows for a second, then they popped in; run with the move (the take), the move
        // showed no frame between the close up and 1:1, a cut. With no fade the move is a transform only, which
        // glided in take a.
        await s.zoomOutTo('#log [data-wt-cloud] .log__head .muted', '#log', 8, 'none');
        await s.hold(800);
      } else {
        // As run 66: the log at 1:1, the pointer on its rows.
        note(`Request log: filmed at 1:1, not close up (${logCut ? `${logCut.rows} rows, ${logCut.k.toFixed(2)}×` : 'the tab did not render in time'}). Paste this into a bug report.`, true);
        if (await page.evaluate(() => !!document.getElementById('app')?.style.transform).catch(() => false)) await s.zoomOut();
        await page.locator('#log .log__list').waitFor({ timeout: 5_000 }).catch(() => {});
        await page.evaluate(() => {
          document.getElementById('wt-drill')?.remove();
          const log = document.getElementById('log');
          if (log) window.scrollTo({ top: log.getBoundingClientRect().top + window.scrollY - 76, behavior: 'instant' });
        });
        const photoRoute = (await logRow('Photo triage').locator('.route-badge').first().getAttribute('class', { timeout: 3_000 }).catch(() => '')) ?? '';
        if (!photoRoute.includes('is-device')) note(`Request log: no on-device Photo triage row ("${photoRoute}"), though the caption says the photo stayed on the device.`, true);
        await s.pointAt(logRow('Live extraction').locator('.route-badge').first(), { beside: true });
        await s.hold(700);
        // The photo's receipt, open: its mode, where it ran, 0 B out, and why (a receipt's *Why* shows only when open).
        const photoToggle = logRow('Photo triage').locator('.receipt__toggle').first();
        if ((await photoToggle.getAttribute('aria-expanded').catch(() => null)) === 'false') await s.click(photoToggle, 300);
        await s.pointAt(logRow('Photo triage').locator('.receipt__reason strong').first()); // on *Why:*, clear of the reason
        await s.hold(1800);
        if (await cloudSitrep.count()) await s.pointAt(cloudSitrep.locator('.log__head .route-badge').first(), { beside: true });
        else note('Request log: no Situation report row that ran in the cloud, though the caption says de-identified lines went to the cloud.', true);
        await s.hold(1200);
      }
      await s.say(null);
    } else {
      // ---- the long cut (LANTERN_CUT=long): the full tour ----
      // Filming starts once the title card is up, so the first frame is the card, not the app.
      await s.card(titleCard(), LINES.title, undefined, () => s.start());

      // Who it is for, then the signal goes: the pill flips to Offline as the line ends (*So: no signal*).
      await s.say(LINES.intro);
      await s.pointAt(pill);
      await s.hold(Math.max(1200, (s.voiceLeft() - 1.4) * 1000));
      await context.setOffline(true);
      await s.pointAt(page.locator('.pill').first());
      await s.hold(1200);

      await s.say(LINES.typing);
      await s.click(page.getByLabel('Field note'), 200);
      await page.keyboard.type(NOTES.flood, { delay: 20 });
      await s.hold(300);
      await s.click(page.getByRole('button', { name: /Flooded home \(drawing\)/ }), 500);
      // The sample fills the street too (412 Elm Street); type it only if it didn't.
      const street = page.getByLabel('Street or landmark');
      await sampleStreet(street);
      await s.click(street, 100);
      if (!(await street.inputValue()).trim()) await page.keyboard.type('412 Elm Street', { delay: 25 });
      else await s.hold(350);
      // The chips and the redaction count come from Gemini Nano reading the note as it was typed.
      await showLiveRead();
      await s.hold(500);
      // The route preview before the run: *On-device model ready — 1 photo stays on this device*.
      await s.pointAt(page.locator('#new-assessment .plan-hint'), { beside: true });
      await s.hold(400);

      const result = page.getByRole('region', { name: 'Assessment', exact: true });
      await s.say(LINES.assess);
      await s.click(page.getByRole('button', { name: /Assess damage/ }), 300);
      const assessed = await assessOutcome(page, s, 'Assess', note);
      await s.settled();
      await showResult(assessed);
      await s.hold(1200);

      // The receipt and the volunteer's check need a result: with none, the scene and its caption go.
      if (assessed === 'done') {
        await s.say(LINES.receipt);
        // Pressed on its icon: the button's middle is its *1.2 s · 0 B sent*, which the pointer would cover.
        await s.click(result.getByRole('button', { name: /Route receipt/ }).locator('svg').first(), 1400);
        await s.click(result.getByRole('button', { name: /Looks right/ }), 1400);
      } else note('Route receipt: skipped, as the assessment before it has no result.');

      // One tap: the whole interface (and the note language) switches to Spanish, and back.
      await s.say(LINES.spanish);
      await s.scrollTo(0);
      await s.click(page.getByRole('button', { name: 'Cambiar la interfaz a español' }), 900);
      await s.click(page.getByRole('button', { name: /Árbol sobre el techo \(dibujo\)/ }), 1800);
      await s.click(page.getByRole('button', { name: /Evaluar daños/ }), 300);
      const spanish = await assessOutcome(page, s, 'Spanish', note);
      await s.settled();
      await s.pointAt(spanish === 'done' ? page.locator('#result p').first() : page.locator('#result .result__waiting, #new-assessment p.error').first());
      await s.hold(2400);
      await s.click(page.getByRole('button', { name: 'Switch the interface to English' }), 700);

      await s.say(LINES.routes);
      await s.click(s.tab('Hybrid AI'), 1000);
      await s.pointAt(page.getByText('Routing right now'));
      await s.hold(1000);
      await s.scrollTo(260);
      await s.hold(2200);
      await s.scrollTo(0);
      await s.pointAt(page.locator('#ledger'));
      await s.hold(1800);

      await s.say(LINES.online);
      await context.setOffline(false);
      await s.pointAt(page.locator('.pill').nth(2));
      // Watched while the next scene plays: the pill is in the sticky header, so its flip to *All synced*
      // shows on every tab. The harness has no Firestore backend, so its reports stay "waiting to sync".
      const syncing = page.getByText('All synced').waitFor({ timeout: FAKE_AI ? 3_000 : 30_000 }).then(
        () => true,
        () => false,
      );
      // Read here, unseen, now that it is online: the router's own answer for a second opinion, on Routing
      // right now. The press below is real, so it is made only while that says *Ask first*: under the
      // team's allow or this window's Allow for this session it would send the photo without asking
      // (*Cloud only*); under never, the On-device override or with the cloud unreachable, nothing would
      // ask (*Unavailable*, *On-device only*). Each state checked on the demo build (run 35, `row38.mjs`).
      const secondRow = page.locator('#matrix li', { hasText: 'Second opinion' }).first();
      const asks = await secondRow
        .locator('.mode-pill', { hasText: /^ask first$/i })
        .waitFor({ timeout: 3_000 })
        .then(
          () => true,
          () => false,
        );

      // The photo question on screen (run 35): with Gemini Nano ready no photo task asks, but a cloud
      // second opinion does, once online. On the last result (the Spanish note's), answered Keep on
      // device, so nothing is sent. Left out, with its line, when it can't come up honestly.
      if (asks && spanish === 'done') {
        await s.say(LINES.ask);
        await s.click(s.tab('Field'), 300);
        const offer = result.getByRole('button', { name: 'Get a cloud second opinion' });
        const ready = await offer.waitFor({ timeout: 2_000 }).then(
          () => offer.isEnabled(),
          () => false,
        );
        if (ready) {
          await s.click(offer, 200);
          const dialog = page.getByRole('alertdialog');
          const asked = await dialog
            .getByText('Send this photo to the cloud?')
            .waitFor({ timeout: 3_000 })
            .then(
              () => true,
              () => false,
            );
          if (asked) {
            // The dialog is modal, in the top layer: lift the caption and the pointer above its backdrop,
            // so the caption isn't dimmed and the press on Keep on device shows. On screen about 2.6 s in
            // the film (measured from the frames: a 1.3 s hold here gave 2.1 s).
            await s.overlayOnTop(true);
            const keep = dialog.getByRole('button', { name: 'Keep on device' });
            await s.pointAt(keep);
            await s.hold(1800);
            await s.click(keep, 300);
            await s.overlayOnTop(false);
          } else
            note(
              `Photo question: Get a cloud second opinion asked nothing within 3 s, though the caption says it asks (the screen says "${((await result.innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ').slice(-160)}"). If it sent the photo, this session had Allow for this session: record again in a new window.`,
              true,
            );
        } else note('Photo question: the result has no Get a cloud second opinion to press, though the caption says it asks.', true);
      } else if (!asks)
        note(
          `Photo question: left out, as Routing right now says a second opinion would go "${((await secondRow.innerText({ timeout: 2_000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ').replace(/^Second opinion same photos?, bigger model /i, '').slice(0, 200)}", not Ask first, so pressing it would send the photo without asking, or ask nothing. To film it: cloud_photo_policy set to ask in Remote Config (Publish), the route override on Auto (Hybrid AI), the cloud reachable (Diagnostics), and a new window, with no Allow for this session in it. Then record again.`,
          true,
        );
      else note('Photo question: left out, as the Spanish note has no result to ask a second opinion on.');
      const synced = await syncing;
      if (!synced && !FAKE_AI)
        note(`Back online: no "All synced" within 30 s (the pill says "${(await page.locator('.pill').nth(2).textContent().catch(() => ''))?.trim()}"), though the caption says the report syncs. Check the network and Firestore.`, true);

      // The coordinator's view comes up as the photo question's line ends (the sync's, without it). Then one line: the queue with the first
      // note's home in it, its need tagged and its name gone (checked on screen before it is said, since
      // what the real model writes can't be rehearsed here), or the plain queue line.
      await s.click(s.tab('Command'), 600);
      const home = page
        .locator('.prio__item')
        .filter({ hasText: 'Elm Street' })
        .filter({ has: page.locator('.tag', { hasText: 'Power-dependent medical' }) })
        .first();
      // The synced report may reach the queue a moment after the view opens: wait for it, briefly.
      await home.waitFor({ timeout: 2_500 }).catch(() => {});
      const homeText = (await home.count()) ? ((await home.innerText().catch(() => '')) ?? '') : '';
      if (homeText && !FIRST_NOTE_PRIVATE.test(homeText)) {
        await s.say(LINES.queueNeed);
        await s.pointAt(home.locator('.tag', { hasText: 'Power-dependent medical' }).first(), { beside: true });
        await s.hold(800);
      } else {
        if (homeText)
          note(`Queue: the first home's line shows its name or house number ("${homeText.replace(/\s+/g, ' ').slice(0, 160)}"), so the line saying the name stayed behind was left out. Paste this into a bug report.`, true);
        else note('Queue: the first home has no "Power-dependent medical" in the queue, so the line about its oxygen concentrator was left out.');
        await s.say(LINES.queue);
        await s.scrollTo(380);
        await s.hold(1400);
      }

      await s.say(LINES.payload);
      await s.click(page.getByRole('button', { name: /Preview exactly what the model receives/ }), 500);
      // The same home as the cloud gets it: its line in the payload, at the top of the box, marked and
      // enlarged. Its need is there; its name and house number aren't. Checked before it is shown.
      const payloadLine = await showPayloadLine(FIRST_HOME);
      if (payloadLine.status === 'shown') await s.zoomAt(payloadLine.box, 1.6, 2200);
      else {
        if (payloadLine.status === 'private')
          note(`Payload: the first home's line in the cloud payload shows its name or house number ("${payloadLine.text.slice(0, 200)}"). Don't use this take; paste this into a bug report.`, true);
        else note('Payload: no line for the first home with its oxygen need in the payload preview, so it was not shown enlarged.');
        await s.hold(2300);
      }
      await page.evaluate(() => CSS.highlights?.delete('wt-line'));
      await s.say(LINES.sitrep);
      await s.click(page.getByRole('button', { name: /^Generate/ }), 300);
      const drafted = await firstOf(page, { done: '.sitrep__out[aria-busy="false"] .route-badge', failed: '.sitrep p.error[role="alert"]' }, 120_000);
      if (drafted === 'done') {
        const badge = page.locator('.sitrep__out[aria-busy="false"] .route-badge').first();
        const route = (await badge.innerText({ timeout: 2_000 }).catch(() => '')).trim().replace(/\s+/g, ' ');
        // The scene is the cloud on purpose: a draft from Gemini Nano (the cloud call failed, say, as
        // App Check or AI Logic setup can on a first run) doesn't show what its caption and chapter say.
        if ((await badge.getAttribute('class').catch(() => ''))?.includes('is-cloud')) note(`SITREP: written (${route}).`);
        else note(`SITREP: drafted on this device (${route}), not in the cloud as the caption and its chapter say. Check Firebase AI Logic and App Check (Diagnostics), then record again.`, true);
        await s.pointAt(badge);
      } else {
        const why = drafted === 'failed' ? `failed ("${(await page.locator('.sitrep p.error[role="alert"]').first().textContent().catch(() => ''))?.trim()}")` : 'was not done after 120 s';
        note(`SITREP: the situation report ${why}, though the caption says Gemini writes it.`, true);
        await s.pointAt(page.locator('.sitrep').first());
      }
      await s.hold(2200);

      await s.say(LINES.outputs);
      await s.pointAt(page.getByRole('button', { name: /Print \/ PDF/ }));
      await s.hold(1200);
      // Filled at once (no typing time), so the message reads as a finished one.
      await page.getByLabel('From (name and position)').fill('R. Diaz, CERT Team 2 leader');
      await s.pointAt(page.getByRole('textbox', { name: 'ICS 213 message' }));
      await s.hold(2400);

      // The team laptop (run 16), as the laptop's side: the sample request runs on this machine's
      // Gemini Nano in every target (real in the live take), where the phone's side is demo-only.
      // It is the one optional scene. It starts only if a whole wait for the result (TEAM_WAIT_SECONDS)
      // still fits before 3:00 with the scenes after it; otherwise it is skipped before the sheet
      // opens, so the film never shows a caption over a result that doesn't come.
      // What follows it: the policy scene (10.6 s at least), the glance card (10 s at least), the
      // closing card (END_CARD_SECONDS at least), each held for its voice-over, plus fades and the last frame.
      const tail =
        Math.max(MIN_CHAPTER_SECONDS + 0.6, s.clip(LINES.policy)) + Math.max(10, s.clip(LINES.glance) + 0.6) + Math.max(END_CARD_SECONDS, s.clip(LINES.end) + 0.6) + TAIL_MARGIN_SECONDS;
      const reachedAt = s.elapsed() + s.voiceLeft();
      const gateAt = LIMIT_SECONDS - TEAM_OPEN_SECONDS - TEAM_WAIT_SECONDS - TEAM_RESULT_SECONDS - tail;
      // Printed every take, so Rick's first take measures what the Nov 20 tuning needs.
      const teamTiming = `Team laptop scene: reached at ${mmss(reachedAt)}; it plays if reached by ${mmss(gateAt)} (a ${TEAM_WAIT_SECONDS} s wait, ${tail.toFixed(0)} s of scenes after it)`;
      const fits = reachedAt <= gateAt;
      if (!fits) {
        note(`${teamTiming}: skipped, too late for its wait before 3:00.`);
      } else {
        await s.say(LINES.team);
        await s.click(page.getByRole('region', { name: 'Hand off' }).getByRole('button', { name: 'Try a sample request' }), 0);
        const asked = page.getByRole('dialog', { name: "A teammate's report to assess" });
        await asked.waitFor();
        await s.overlayOnTop(true); // the sheet is modal: keep the caption and pointer above its backdrop
        await s.hold(1200);
        if (TEST_SLOW_TEAM_MS) await page.evaluate((ms) => ((window as unknown as { __lanternE2E: { latency?: number } }).__lanternE2E.latency = ms), TEST_SLOW_TEAM_MS);
        await s.click(asked.getByRole('button', { name: 'Assess on this device' }), 300);
        const capMs = Math.max(1000, Math.min(TEAM_WAIT_SECONDS, LIMIT_SECONDS - tail - TEAM_RESULT_SECONDS - s.elapsed()) * 1000);
        const askedAt = s.elapsed();
        const teamOutcome = await firstOf(page, { done: '#team-assess .team-result', failed: '#team-assess p.error' }, capMs);
        const took = (s.elapsed() - askedAt).toFixed(1);
        if (teamOutcome === 'done') {
          note(`${teamTiming}: the result came in ${took} s.`);
          await s.pointAt(asked.locator('.team-result .route-badge'));
          await s.hold(2400);
          await s.click(asked.getByRole('button', { name: 'Done' }), 600);
        } else {
          if (teamOutcome === 'failed') {
            const why = (await asked.locator('p.error').first().textContent().catch(() => ''))?.trim();
            note(`${teamTiming}: the assessment failed in ${took} s ("${why}"), cancelled. The caption says the laptop assesses it.`, true);
            await s.pointAt(asked.locator('p.error').first());
            await s.hold(1200);
          } else
            note(
              `${teamTiming}: no result in ${(capMs / 1000).toFixed(0)} s, cancelled. Assess one home by hand to warm Gemini Nano up, then record again (or set LANTERN_TEAM_WAIT to more seconds).`,
              true,
            );
          await s.click(asked.getByRole('button', { name: 'Cancel' }), 600);
        }
        await s.overlayOnTop(false);
        if (TEST_SLOW_TEAM_MS) await page.evaluate(() => delete (window as unknown as { __lanternE2E: { latency?: number } }).__lanternE2E.latency);
      }

      await s.say(LINES.policy);
      const policyAt = s.elapsed();
      await s.click(s.tab('Hybrid AI'), 800);
      await s.pointAt(page.locator('#policy'));
      await s.scrollTo(700);
      await s.hold(3000);
      // Long enough to keep its YouTube chapter (10 s at least; format.ts drops a shorter one).
      await s.hold(Math.max(0, (MIN_CHAPTER_SECONDS + 0.6 - (s.elapsed() - policyAt)) * 1000));
      await s.say(null);
    }

    // The recap: the Devpost gallery's and README's diagram, cut for the film (run 77), from the same rows the router test checks.
    await s.card(GLANCE_CARD, LINES.glance, 10_000);
    await s.card(END_CARD, LINES.end, END_CARD_SECONDS * 1000, undefined, true);
    const stops = await s.stop();
    if (CUT === 'rescue') {
      // ---- the opening (run 46; run 60: the note becoming the triaged card), shown first ----
      // What Lantern does, before how: the messy note as typed at the door, then the card the take's own
      // Assess made of it (where it ran and which model, CRITICAL, Person trapped). Taken last, as stills
      // (the shot holds still anyway): a screencast frame's swap time can be seconds later than the page it
      // shows on a busy box (run 46, harness takes), so a stretch filmed here and moved to the front began
      // with the request log. The card is the Field tab's (the report last assessed), not a second Assess:
      // on a live take that would sync a second report to the team. A card that isn't the rescue (CRITICAL,
      // with someone trapped, and no name in the note the team gets) isn't shown: the film starts at the
      // door, and the take says to record again. Run 82: then the team's queue with it first (queueStill),
      // so the input becomes a ranked card by about 0:07; scene 4 shows it reach the team, about 0:28.
      await page.evaluate(() => {
        document.getElementById('wt-card')?.remove();
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
      // Run 82: the queue with the rescue first, the opening's last beat; without it, the hook ends on the card.
      const queue = await s.queueStill(RESCUE.rescueOpen, OPENING_BAND());
      const hookLines = RESCUE.rescueOpen.cap.split('\n');
      const hook = queue.file || hookLines.length < 2 ? RESCUE.rescueOpen : { ...RESCUE.rescueOpen, cap: hookLines.slice(0, -1).join('\n') };
      if (!queue.file) note(`Opening: no queue beat, as ${queue.why}, so the opening ends on the card and doesn't say the queue puts it first. Record again; if it happens twice, paste this line into a bug report.`, true);
      // Run 57: first the note at the door, so the opening shows it become the card.
      const door = await s.doorStill(NOTES.trapped, hook, OPENING_BAND());
      if (!door) note('Opening: the note at the door could not be staged, so the opening is the triaged card alone.');
      await s.tab('Field').click();
      const card = page.locator('#result');
      await card.locator('.result__top .route-badge').waitFor({ timeout: 5_000 }).catch(() => {});
      const cardText = ((await card.innerText({ timeout: 2_000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ');
      const cardCritical = (await card.locator('.result__top .tier--critical').count().catch(() => 0)) > 0;
      const cardTrapped = (await card.locator('.tag', { hasText: 'Person trapped' }).count().catch(() => 0)) > 0;
      const teamNote = ((await card.locator('.note-redacted').first().innerText({ timeout: 2_000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ');
      // Run 65: a switch under the opening's caption is lit on the device only if the card's strip says so too.
      // Run 82: the caption itself says Gemini Nano read the note, so a card that ran elsewhere means record again.
      const cardDevice = (await card.locator('.result__top .route-badge.is-device').count().catch(() => 0)) > 0;
      if (!cardDevice)
        note(`Opening: the card's route strip doesn't say On-device ("${cardText.slice(0, 120)}"), though the opening's caption says Gemini Nano read the note. Record again; if it happens twice, paste this line into a bug report.`, true);
      const shift =
        !cardCritical || !cardTrapped || RESCUE_HOME.name.test(teamNote)
          ? (note(
              `Opening: the Field tab's result card isn't the rescue, CRITICAL, with someone trapped and no name in the note the team gets ("${cardText.slice(0, 200)}"), so the film has no opening and starts at the door. Record again; if it happens twice, paste this line into a bug report.`,
              true,
            ),
            0)
          : await s.opening(hook, card, OPENING_BAND(), door, cardDevice, queue.file);
      // The story, and so the rescue's row and any stall, comes that much later in the film.
      if (shift) {
        if (rescueAt) rescueAt = { result: rescueAt.result + shift, row: rescueAt.row + shift };
        rewriteRowNote?.(shift);
        for (const st of stops) st.at += shift;
      }
    }
    // The mp4 is 1920×1080 whatever Chrome sends, so read the size of the frames themselves (one from
    // the middle of the take): smaller ones were stretched, and the film looks soft.
    const sent = jpegSize(readFileSync(s.frames[Math.floor(s.frames.length / 2)].file));
    console.log(`frames as sent: ${sent ? `${sent.w}×${sent.h}` : 'size unknown'}`);
    if (sent && sent.w < 1900 && !process.env.LANTERN_DISPLAY_SCALE)
      note(
        TARGET === 'live'
          ? `Chrome sent ${sent.w}×${sent.h} frames (this screen's scale: ${screenScale || 'unknown'}). ${SOFT_SCREEN(screenScale)}`
          : `Chrome sent ${sent.w}×${sent.h} frames, so the film is stretched to 1080p and looks soft: the recorder's Chrome didn't take its display scale (see FILM in video/walkthrough.spec.ts).`,
      );
    const longest = [...stops].sort((a, b) => b.gap - a.gap).slice(0, 3).sort((a, b) => a.at - b.at);
    for (const st of longest) {
      stalledAt.push(mmss(st.at));
      note(
        `The picture stopped for ${st.gap.toFixed(1)} s at ${mmss(st.at)} (no frames: the browser drew slowly, or its window was covered). Until it catches up, the picture can trail the captions${VOICE ? ' and the voice' : ''} by that much or more: watch from ${mmss(st.at)} to the next caption.`,
      );
    }
    moreStalls = stops.length - longest.length;
    if (moreStalls) note(`The picture stopped ${moreStalls} more time${moreStalls === 1 ? '' : 's'} for ${STALL_SECONDS}–${Math.min(...longest.map((g) => g.gap)).toFixed(1)} s: the browser drew slowly all through, or its window was covered. Keep the window in front, close other apps and record again.`);
  } catch (e) {
    // Rick pastes these lines: keep what the take found, and where it stopped.
    note(`The take stopped in ${s.where()}: ${String((e as Error)?.message ?? e).split('\n')[0]}`, true);
    printNotes();
    throw e;
  } finally {
    await context.setOffline(false).catch(() => {});
    if (TARGET === 'live') await page.getByRole('button', { name: 'Switch the interface to English' }).click({ timeout: 2_000 }).catch(() => {});
    await browser.close();
  }

  if (warnings.length) console.warn(`Console errors (not fatal on a live network):\n${warnings.join('\n')}`);
  if (errors.length) {
    printNotes();
    throw new Error(`Page errors during the walkthrough:\n${errors.join('\n')}`);
  }
  printNotes();
  const secs = encode(s.frames, s.cues, voice);
  // A late row: what to cut to bring it sooner (its seconds count against the length too). If the
  // frames can't be read, the take still ends on its last line, and the cut can be made by eye.
  let cutSecs = 0;
  if (CUT === 'rescue' && rescueAt && rescueAt.row > ROW_LATE)
    try {
      cutSecs = printCut(s.cues, s.speech(), rescueAt, secs, voice);
    } catch (e) {
      console.warn(`Cut for 0:30: the film's frames couldn't be read (${String((e as Error).message ?? e).split('\n')[0]}), so no cut is printed. Cut by eye (VIDEO_SCRIPT, after step 6), or warm Gemini Nano up and record again.`);
    }
  // After 0:30 on the clock even with the cut (or with nothing to cut): the film can't show it
  // sooner, so the mark is missed: record again. Between 0:27 and 0:30, printCut says to check.
  const rowLate = CUT === 'rescue' && !!rescueAt && rescueAt.row - cutSecs > ROW_MARK;
  const tooLong = secs - cutSecs > STORY.limitSeconds;
  if (tooLong)
    console.warn(
      CUT === 'rescue'
        ? `WARNING: ${(secs - cutSecs).toFixed(0)} s${cutSecs ? ' after the cut' : ''} is over the rescue cut's 1:30 (only the first 3:00 are judged, so it can still be submitted). In the slowed takes on the build box, all the extra time was Gemini Nano's: try Hybrid AI → Diagnostics → Run the on-device check once, then record again. If the next take runs over too, keep the shorter one and paste both takes' last lines into a bug report.`
        : `WARNING: ${secs.toFixed(0)} s is over the 3:00 limit (judges stop at 3:00). Trim holds or lines in video/story.ts.`,
    );
  // The last line: whether a scene needs another take. It checks that results came, not what they say.
  const redo = notes.filter((n) => n.redo).length + (tooLong ? 1 : 0) + (rowLate ? 1 : 0);
  const length = cutSecs ? `${mmss(secs)}; ${mmss(secs - cutSecs)} after *Cut for 0:30*` : mmss(secs);
  console.log(
    redo
      ? `Take: record again (${redo} thing${redo === 1 ? '' : 's'} above: [record again]${tooLong ? ' or the length WARNING' : ''}${rowLate ? ` or the rescue's row, after ${mmss(ROW_MARK)} even with *Cut for 0:30*` : ''}).`
      : stalledAt.length
        ? `Take: nothing to redo found (${length}), but the picture stopped at ${stalledAt.join(', ')}${moreStalls ? ` and ${moreStalls} more time${moreStalls === 1 ? '' : 's'}` : ''} (above): watch there before uploading.`
        : `Take: nothing to redo found (${length}); watch it before uploading.`,
  );
});

// ---------------------------------------------------------------------------------------------
// Preparation for the production app (live + harness): a fresh incident with three reports.

async function prepareIncident(page: Page, context: BrowserContext) {
  // A fresh incident per take, so earlier takes don't show up in the queue.
  await page.locator('.brand__incident').click();
  await page.getByLabel('Start a new incident').fill(INCIDENT);
  await page.getByRole('button', { name: 'Create' }).click();
  await page.locator('.brand__incident', { hasText: INCIDENT }).waitFor();

  // Start in English (a previous take may have stopped halfway through the Spanish step).
  const toEnglish = page.getByRole('button', { name: 'Switch the interface to English' });
  if (await toEnglish.isVisible()) await toEnglish.click();
  const english = page.getByRole('radio', { name: 'English' });
  if ((await english.getAttribute('aria-checked')) !== 'true') await english.click();

  const origin = new globalThis.URL(page.url()).origin;
  const gps = await context
    .grantPermissions(['geolocation'], { origin })
    .then(() => true)
    .catch(() => false);
  for (const home of SEED) {
    if ('sample' in home) await page.getByRole('button', { name: home.sample }).click();
    await page.getByLabel('Field note').fill(home.note);
    await page.getByLabel('Street or landmark').fill(home.area);
    if (gps) {
      await context.setGeolocation({ latitude: HOME.latitude + home.at[0], longitude: HOME.longitude + home.at[1], accuracy: 8 });
      await page.getByRole('button', { name: /Add GPS/ }).click();
      await page.getByRole('button', { name: /±\d+ m/ }).waitFor({ timeout: 10_000 }).catch(() => {});
    }
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await formReset(page);
  }
  // A one-person take has no other team: add the practice reports Command offers, so the queue
  // and the SITREP show a busy incident. They stay marked Sample on screen and are never uploaded.
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: /Command/ }).click();
  await page.getByRole('button', { name: /Add practice reports/ }).click({ timeout: 5_000 }).catch(() => {});
  await page.getByText(/Practice reports are mixed in\./).waitFor({ timeout: 5_000 }).catch(() => {});
  // Start the take from a clean Field view (the view is in the URL hash, so go there before the
  // reload) with a fresh privacy ledger.
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: /Field/ }).click();
  await page.reload();
  await page.getByRole('button', { name: /Assess damage/ }).waitFor({ timeout: 60_000 });
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: /Hybrid AI/ }).click();
  await page.locator('#ledger').getByRole('button', { name: 'Reset' }).click({ timeout: 5_000 }).catch(() => {});
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: /Field/ }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
}

/**
 * A gap between frames the take notes: while frames stop, the picture can trail the captions (and
 * voice) by about the gap until it catches up (Nov 18: a 3.4 s stall, the next caption 4 s late). The
 * 1 px beat keeps frames coming on a still screen, so a gap is the browser drawing slowly.
 */
const STALL_SECONDS = 1.5;
/**
 * A rescue row on screen later than this on the recorder's clock may be after 0:30 in the film (the
 * picture trailed the clock by 1.5–3 s at the row on the build box), so the take prints a cut.
 */
const ROW_LATE = 27;
/**
 * The mark itself. The film never shows the row before the recorder's clock does, so a row still
 * after this on the clock once the cut's seconds are taken off is after 0:30 in the cut film too:
 * record again. Between ROW_LATE and this, only the cut film says (check it).
 */
const ROW_MARK = 30;

const mmss = (x: number) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;

/**
 * Waits for the first of several CSS selectors to match (checked in order): its name, or 'timeout'.
 * It checks every 100 ms rather than every frame, so a stall in painting (as behind a modal's blur
 * in software GL) doesn't delay it, and the times in the notes are the app's, not the painter's.
 */
async function firstOf<K extends string>(page: Page, states: Record<K, string>, timeoutMs: number): Promise<K | 'timeout'> {
  const found = await page
    .waitForFunction((sel) => Object.entries(sel).find(([, q]) => document.querySelector(q as string))?.[0] ?? null, states as Record<string, string>, {
      timeout: timeoutMs,
      polling: 100,
    })
    .catch(() => null);
  return found ? ((await found.jsonValue()) as K) : 'timeout';
}

type Outcome = 'done' | 'failed' | 'awaiting' | 'error' | 'timeout';

/**
 * After Assess in the film. The form clears once the report is saved, and its card then shows the
 * result (done), why it waits (awaiting: offline, it waits for on-device AI) or the error (failed);
 * an unexpected error keeps the draft in the form. Real Gemini Nano can answer off script, so a
 * scene with no result goes on, with a note to record again; a result gets a note of its level and time.
 */
async function assessOutcome(page: Page, s: { elapsed: () => number }, scene: string, note: (text: string, redo?: boolean) => void): Promise<Outcome> {
  const at = s.elapsed();
  const found = await page
    .waitForFunction(
      () => {
        if (document.querySelector('#new-assessment p.error[role="alert"]')) return 'error';
        if ((document.getElementById('field-note') as HTMLTextAreaElement | null)?.value !== '') return null;
        if (document.querySelector('#result .result__top .route-badge')) return 'done';
        if (document.querySelector('#result .result__waiting p.error')) return 'failed';
        if (document.querySelector('#result .result__waiting .is-wait')) return 'awaiting';
        return null;
      },
      null,
      { timeout: ASSESS_WAIT_MS, polling: 100 },
    )
    .catch(() => null);
  const outcome = found ? ((await found.jsonValue()) as Outcome) : 'timeout';
  const took = (s.elapsed() - at).toFixed(1);
  const text = (sel: string) =>
    page.locator(sel).first().innerText({ timeout: 2_000 }).then((t) => t.trim().replace(/\s+/g, ' '), () => '');
  if (outcome === 'done') {
    note(`${scene}: ${await text('#result .result__top .sev')} (${await text('#result .result__top .route-badge')}).`);
    return outcome;
  }
  // Only the shown state's text: each lookup of one that isn't there would wait out its 2 s.
  const what =
    outcome === 'error'
      ? `stopped with an error ("${await text('#new-assessment p.error[role="alert"]')}"), and the draft stayed in the form`
      : outcome === 'failed'
        ? `came back with no result ("${await text('#result .result__waiting p.error')}")`
        : outcome === 'awaiting'
          ? `was saved to assess later ("${await text('#result .result__waiting .is-wait')}")`
          : `had no result after ${ASSESS_WAIT_MS / 1000} s`;
  note(`${scene}: the on-device assessment ${what}, after ${took} s, though the caption says Gemini Nano assessed it.`, true);
  return outcome;
}

/** The New assessment form clears once the assessment has run and the report is saved. */
async function formReset(page: Page) {
  await page.waitForFunction(() => (document.getElementById('field-note') as HTMLTextAreaElement | null)?.value === '', null, { timeout: 120_000 });
}

/** The live read's redaction count under the note (*2 details redacted before sending*). */
const LIVE_REDACT = '#new-assessment .live:not(.live--off) .tag--redact';

/** The smallest box holding all of `boxes`. */
function unionBox(boxes: { x: number; y: number; width: number; height: number }[]) {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: Math.max(...boxes.map((b) => b.y + b.height)) - y };
}

/** Run 57: where a zoom holds its target in the film, the middle of the frame above a two-line caption with its small line. */
const ABOVE_CAPTION = (FILM.height - 130) / 2;
/**
 * zoomTo's box from `top`'s top (less `above`) to `bottom`'s bottom (plus `below`), as wide as `side` (run 66),
 * or `width` px from `side`'s left (run 67: a log row is the card's full width, its words under half of it).
 */
type ZoomSpan = { top: string; above: number; bottom: string; below: number; side: string; width?: number };

/**
 * Run 65: the hybrid switch under a caption (story.ts `Route`): the device half and the cloud half in the
 * app's route colours, with its chip and cloud icons, an arrow between them, the lit half solid and tinted.
 * One row, in the sub-line's place: a caption with it is as wide as its words (one line of caption over it),
 * so the box is no taller than with a sub-line, and nothing the zooms place above the caption goes under it.
 */
const ROUTE_FLIP_MS = 450;
function routeHtml(r?: Route): string {
  if (!r) return '';
  const lit = r.from ?? r.on;
  const svg = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const half = (k: 'device' | 'cloud', [why, what]: [string, string]) =>
    `<span class="wt-half is-${k}${lit === k ? ' on' : ''}${why || what ? '' : ' bare'}">${svg(k === 'device' ? ICON_PATHS.chip : ICON_PATHS.cloud)}${why || what ? `<span>${why ? `<b>${esc(why)}:</b> ` : ''}${esc(what)}</span>` : ''}</span>`;
  return `<span class="wt-route">${half('device', r.device)}<i class="wt-sw">${svg('M5 12h14M13 6l6 6-6 6')}</i>${half('cloud', r.cloud)}</span>`;
}

/** What the film is a take of, in its first seconds: simulated (demo), a test (harness), or real (live). */
function targetNote(): string {
  return {
    demo: 'Walkthrough of the demo build: AI and sync are simulated so it runs anywhere. The full app runs Gemini Nano in desktop Chrome, on a laptop or a Windows tablet.',
    harness: 'Test take: production build with a simulated model. Not for publishing.',
    live: 'Recorded in desktop Chrome with Gemini Nano on this computer and Gemini in the cloud, through Firebase AI Logic.',
  }[TARGET];
}

/**
 * What the AI on screen is, in the app's own words where it is not real (its demo banner: *Demo mode*,
 * *Scripted AI and simulated sync*). Run 82: the opening's band says it at caption size (its 14 px note read
 * at about 9 px in a 640 px player), and TAG says it in a corner of every frame after, where the app's
 * own banner is out of the frame. A live take with real models has no tag.
 */
function bandNote(): string {
  if (FAKE_AI) return '<b>Test take: a simulated model.</b> Not for publishing.';
  return {
    demo: '<b>Demo mode: scripted AI and simulated sync.</b> The full app runs Gemini Nano in desktop Chrome, on a laptop or a Windows tablet.',
    harness: '<b>Test take: a simulated model.</b> Not for publishing.',
    live: targetNote(),
  }[TARGET];
}
const TAG = FAKE_AI ? 'Test take · simulated model' : TARGET === 'demo' ? 'Demo mode · scripted AI' : '';

/** The rescue cut's opening band (run 46), over the note and the card (run 60): the title card's mark, kicker and note, since the opening replaces it. */
const OPENING_BAND = () => `<img class="mark" alt="" src="__MARK__"><div><b>Lantern</b><span class="k">Firebase AI Logic · hybrid inference</span></div><p class="s">${bandNote()}</p>`;

/** The long cut's title card. The rescue cut has none since run 46: it opens on the note and the card (OPENING_BAND). */
function titleCard(): string {
  return `<div><img class="mark" alt="" src="__MARK__"><p class="k">Firebase AI Logic · hybrid inference</p>
    <h1>Lantern: damage assessment that keeps working when the grid goes dark.</h1>
    <p>Gemini Nano on-device for photos and private notes. Gemini in the cloud for the big picture.</p><p class="s">${targetNote()}</p></div>`;
}
/**
 * Scaled to fit the viewport by `card()` (the .wt-fit wrapper). Run 77: the film's own cut of the diagram
 * (938 px, so unscaled): run 76's was the gallery's, zoomed to 0.67, and its task names read at about 10 px
 * in a 640 px player, its reasons at about 7. Now 16 px for each task and lane, 11 for each InferenceMode.
 */
const GLANCE_CARD = `<div class="wt-fit"><style>${GLANCE_CSS}</style>${glanceHtml({ film: true })}</div>`;
// Who it is for, in the tagline's words (run 36): the opening names the volunteer, so the last card does too.
// Run 61: the close says who it helps and why it must work offline, in the sentence SUBMISSION cites (the
// FCC's Helene report, checked against the report in run 62: 707 of 1,452 sites, 48.7%), with its source on the card. It replaced
// *On-device: private, offline, instant · Cloud: the big picture · You: always in control*: the glance card
// before it shows the split, and no film line says *always*. Run 63: the card gives the figure (48.7%,
// five days after), and the end line says it, so the .srt and the voice carry it too. Held
// END_CARD_SECONDS to read its 31 words (190 wpm) and to say the line (was 8 s for 24 words).
const END_CARD_SECONDS = 10;
const END_CARD = `<div><img class="mark" alt="" src="__MARK__"><h1>Lantern</h1>
  <p class="who">For disaster volunteers going door to door.</p>
  <p class="impact">Five days after Hurricane Helene, 48.7% of the cell sites in North Carolina’s affected counties were still out.<br><b>Lantern triages at the door anyway.</b></p>
  <p class="wt-src">Source: FCC Communications Status Report for Hurricane Helene, Oct 1, 2024 (707 of 1,452 sites)</p>
  <p class="s">Firebase AI Logic hybrid inference · App Check · Firestore · Remote Config · Auth · Hosting (PWA)</p></div>`;

// ---------------------------------------------------------------------------------------------
// Stage: screencast capture, captions, title cards, a visible cursor, and voice-over timing.

interface Frame {
  file: string;
  t: number;
  /** Wall-clock ms when it arrived (cue times are measured on this clock). */
  wall: number;
}

function stage(page: Page) {
  const frames: Frame[] = [];
  const cues: Cue[] = [];
  let firstWall = 0;
  /** Wall-clock ms at the start of the frame that first painted the latest title card. */
  let cardPaintedAt = 0;
  /** Resolves with the page-clock ms at the start of the frame that first paints the page as it is now (two animation frames). */
  const painted = () =>
    page.evaluate(
      () =>
        new Promise<number>((done) => {
          const asked = Date.now();
          const fallback = setTimeout(() => done(asked), 1000);
          requestAnimationFrame(() => {
            const at = Date.now();
            requestAnimationFrame(() => {
              clearTimeout(fallback);
              done(at);
            });
          });
        }),
    );
  let voiceUntil = 0;
  let open: Cue | null = null;
  /** A caption put up before start() (sayFirst); start() opens its cue at the film's first frame. */
  let firstLine: Line | null = null;
  /** The story line on screen (for a note when the take stops). */
  let scene = '';
  let cdp: Awaited<ReturnType<BrowserContext['newCDPSession']>>;
  const wait = (ms: number) => page.waitForTimeout(ms);
  const now = () => (Date.now() - firstWall) / 1000;
  // With a voice-over, a caption stays up while it is spoken; without one, long enough to read (~190 wpm).
  const clipSeconds = (line: Line | null) =>
    !line ? 0 : VOICE ? voiceClips.get(line.id)?.seconds ?? 0 : Math.max(2.5, ([line.cap, line.sub, routeText(line.route)].join(' ').split(/\s+/).length / 190) * 60);

  async function untilVoiceDone() {
    const left = voiceUntil - Date.now();
    if (left > 0) await wait(left);
  }
  /**
   * Before a line that starts a YouTube chapter: let the chapter before it run 10 s at least
   * (YouTube's minimum; a list that breaks it may show no chapters), holding the scene on screen.
   */
  let chapterAt = Number.NEGATIVE_INFINITY;
  const chapterIds = new Set<string>(STORY.chapters.map((c) => c.from));
  async function chapterRoom(line: Line) {
    if (!chapterIds.has(line.id)) return;
    const short = MIN_CHAPTER_SECONDS + 0.6 - (now() - chapterAt);
    if (short > 0 && Number.isFinite(short)) await wait(short * 1000);
  }
  const chapterStarts = (cue: Cue) => {
    if (chapterIds.has(cue.line.id)) chapterAt = cue.at;
  };
  function closeCue() {
    if (open) open.end = now();
    open = null;
  }

  /**
   * An opening still's frame (run 46; two since run 57), once the take has stopped: the band over the
   * top, `cap` as the hook's caption, and the app zoomed without a transition so `b` reads: centred
   * between the band and the caption, as large as fits up to `kMax`. `between` (the note at the door):
   * the Field's right column hidden. `card` (run 60, the triaged card): the form, My reports, the card's
   * sync badge (*Synced* under *No signal*) and all of the card under the note the team gets hidden, so
   * nothing is cut at the frame's edge or peeks under the caption (run 57: the queue's side cards were cut
   * mid-word at 1.4). `like`: a caption whose box `cap` takes (its top and width), so a still with the
   * hook's first line alone cross-fades into one with the whole hook without two captions showing (the
   * first run 57 take, at 0:02.5).
   */
  async function compose(band: string, cap: string, sub: string, b: { x: number; y: number; width: number; height: number }, kMax: number, mode: 'card' | 'between' | 'row', like?: Line, route?: Route) {
    await page.evaluate(
      ([html, cap, sub, x, y, bw, bh, kMax, mode, w, h, likeCap, likeSub, routeHtml, likeRoute]) => {
        document.getElementById('wt-open')?.remove();
        const open = Object.assign(document.createElement('div'), { id: 'wt-open', innerHTML: html.replaceAll('__MARK__', (window as unknown as { __wtMark: string }).__wtMark) });
        document.body.append(open);
        // Run 49: the drill's take-over strip belongs to a scene 50 s later; at the right edge of the opening
        // still (the queue), it read as part of frame 0.
        document.querySelectorAll<HTMLElement>('#sitrep .takeover').forEach((s) => (s.style.display = 'none'));
        // No line marked for the film's payload scene (run 60: the stills come from other views).
        CSS.highlights?.delete('wt-line');
        // Beside and under the box, nothing cut at the frame's edge or peeking under the caption (run 57's
        // second take: the Field's right column cut mid-word; a line of R02's summary under the hook).
        // Run 82, `row`: the queue's top row alone in its card, as scene 4's close up shows it; its time (*1 min
        // ago* by now, *just now* in scene 4) goes, so the two never disagree.
        const hide =
          mode === 'card'
            ? '.field-grid > #new-assessment, #my-reports, #result .card__actions, #result .result__more, #result .result__text ~ *'
            : mode === 'row'
              ? '.command-grid > :not(#priority), .command > :not(.command-grid), #priority .prio__item ~ .prio__item, .topbar'
              : '.field-grid > :not(#new-assessment)';
        document.querySelectorAll<HTMLElement>(hide).forEach((s) => (s.style.visibility = 'hidden'));
        if (mode === 'row') document.querySelectorAll<HTMLElement>('#priority .prio__meta > span:first-child').forEach((s) => (s.style.display = 'none'));
        const el = document.getElementById('wt-cap')!;
        el.style.transition = 'none';
        // Run 82: a beat's caption is the start of the whole hook, the rest laid out but hidden, so each line
        // appears in its own place in one box and a cross-fade shows no second caption.
        const put = (c: string, sc: string, rt: string) => {
          el.innerHTML = '';
          el.append(c);
          if (likeCap && c !== likeCap && likeCap.startsWith(c)) {
            const rest = Object.assign(document.createElement('span'), { textContent: likeCap.slice(c.length) });
            rest.style.visibility = 'hidden';
            el.append(rest);
          }
          if (sc) el.append(Object.assign(document.createElement('small'), { textContent: sc }));
          el.classList.toggle('has-route', !!rt);
          if (rt) el.insertAdjacentHTML('beforeend', rt);
        };
        el.classList.add('on', 'hook');
        // The whole hook, its route callout too (run 65), measured first: beat 1 keeps its top and width.
        if (likeCap) {
          put(likeCap, likeSub, likeRoute);
          const r = el.getBoundingClientRect();
          Object.assign(el.style, { top: `${r.top}px`, bottom: 'auto', width: `${r.width}px`, boxSizing: 'border-box' });
        }
        put(cap, sub, routeHtml);
        const top = open.getBoundingClientRect().bottom;
        const bottom = el.getBoundingClientRect().top;
        // As large as fits between the band and the caption (run 53: real Gemini Nano can write more, so a
        // taller box comes out smaller, down to 1).
        const k = Math.max(1, Math.min(kMax, (w - 48) / bw, (bottom - top - 24) / bh));
        const cur = document.getElementById('wt-cur')!;
        cur.style.transition = 'none';
        cur.style.opacity = '0';
        const app = document.getElementById('app')!;
        const r = app.getBoundingClientRect();
        // Run 63: the card still is centred across the frame (it sat 78 px right of centre, held so the app's
        // right edge stayed outside the frame). #app has no background of its own, so what shows past its
        // edge is the page's, the same as behind it; the band and the caption cover the rest.
        const tx = mode !== 'between' ? w / 2 - x : Math.min((k - 1) * x, Math.max((1 - k) * (w - x), w / 2 - x));
        const ty = Math.min((k - 1) * y, Math.max((1 - k) * (h - y), (top + bottom) / 2 - y));
        app.style.transition = 'none';
        app.style.transformOrigin = `${x - r.left}px ${y - r.top}px`;
        app.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
      },
      [band, cap, sub, b.x + b.width / 2, b.y + b.height / 2, b.width, b.height, kMax, mode, FILM.width, FILM.height, like?.cap ?? '', like?.sub ?? '', routeHtml(route), routeHtml(like?.route)] as const,
    );
    await painted();
    await wait(300);
  }
  /**
   * zoomOut's second half, once the app is back at 1:1: the pointer shown again (on `placeOn` if it is in
   * pointAt's band), and any faded parts still out brought back. Run 64: zoomOut and zoomOutTo bring them
   * back themselves, delayed until the move has ended: brought back with the move (run 63), they showed
   * while still zoomed, cut at the frame's edge or under the caption (Assess at 0:17, the form column at
   * 0:24); brought back here, a round trip later, they came 0.2 to 0.6 s after the move had ended.
   */
  function unzoomEnd(placeOn: string): Promise<boolean> {
    return page.evaluate(
      ([placeOn, top, bottom]) => {
        const app = document.getElementById('app')!;
        app.style.transition = '';
        app.style.transformOrigin = '';
        const c = document.getElementById('wt-cur')!;
        const r = placeOn ? document.querySelector(placeOn)?.getBoundingClientRect() : undefined;
        const placed = !!r && r.top >= top && r.bottom <= bottom;
        if (r && placed) {
          c.style.transition = 'none';
          c.style.transform = `translate(${r.left + r.width / 2}px, ${r.top + r.height / 2}px)`;
          void c.offsetWidth;
          c.style.transition = '';
        }
        c.style.opacity = '';
        document.querySelectorAll<HTMLElement>('[data-wt-faded]').forEach((el) => {
          el.style.transition = 'opacity .45s';
          el.style.opacity = '';
          delete el.dataset.wtFaded;
          setTimeout(() => {
            if (!('wtFaded' in el.dataset)) el.style.transition = '';
          }, 500);
        });
        return placed;
      },
      [placeOn, 60, FILM.height - 120] as const,
    );
  }
  /** The page as it is now, as a JPEG the size of the screencast's frames (the concat list takes one size): 1920×1080 at the film's scale. */
  async function still(name: string): Promise<string> {
    let file = path.join(WORK, 'frames', `${name}.jpg`);
    await page.screenshot({ path: file, type: 'jpeg', quality: 88 });
    const want = jpegSize(readFileSync(frames[0].file));
    const got = jpegSize(readFileSync(file));
    if (want && got && (want.w !== got.w || want.h !== got.h)) {
      const sized = path.join(WORK, 'frames', `${name}-sized.jpg`);
      execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', file, '-vf', `scale=${want.w}:${want.h}`, '-q:v', '2', sized]);
      file = sized;
    }
    return file;
  }

  const api = {
    frames,
    cues,
    tab: (name: string) => page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: new RegExp(name) }),
    async start() {
      cdp = await page.context().newCDPSession(page);
      await page.bringToFront().catch(() => {});
      // With no title card (the rescue cut), the mark is the page as it is now; then one small repaint
      // after the screencast starts, so a frame from after the mark comes even if nothing else moves.
      const mark = cardPaintedAt || (await painted());
      let seq = 0; // file names never reuse a number, even after the first frame is dropped
      cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
        if (!frames.length) firstWall = Date.now();
        const file = path.join(WORK, 'frames', `f${String(seq++).padStart(5, '0')}.jpg`);
        writeFileSync(file, Buffer.from(data, 'base64'));
        frames.push({ file, t: metadata.timestamp ?? Date.now() / 1000, wall: Date.now() });
        await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      });
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
      while (!frames.length) await wait(50);
      if (!cardPaintedAt)
        await page.evaluate(() => {
          const dot = Object.assign(document.createElement('div'), { id: 'wt-nudge' });
          dot.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;background:rgba(127,127,127,.04);z-index:2147483647;pointer-events:none';
          document.body.append(dot);
          requestAnimationFrame(() => requestAnimationFrame(() => dot.remove()));
        });
      // The first screencast frames can be stale ones from before the title card went up (the app,
      // pointer and all): one in the demo takes, held ~0.5 s, and two in a harness take, 0.2 s. Each
      // frame carries its swap time (wall clock), so drop every frame swapped before the card's first
      // paint. If none is later than that within 2 s (no swap times), keep only the newest frame.
      // A static card may send a single frame, so this never waits for a second one.
      for (let i = 0; i < 40 && !frames.some((f) => f.t * 1000 >= mark); i++) await wait(50);
      const kept = frames.findIndex((f) => f.t * 1000 >= mark);
      const drop = kept === -1 ? frames.length - 1 : kept;
      if (process.env.LANTERN_FRAME_LOG) {
        console.log('first frames (swap and arrival, ms after the mark):', frames.slice(0, 8).map((f) => [Math.round(f.t * 1000 - mark), f.wall - mark]), 'dropped', drop);
      }
      if (drop > 0) {
        frames.splice(0, drop);
        firstWall = frames[0].wall;
      }
      if (firstLine) {
        scene = firstLine.id;
        open = { at: 0, end: 0, line: firstLine };
        cues.push(open);
        chapterStarts(open);
        voiceUntil = firstWall + clipSeconds(firstLine) * 1000;
        firstLine = null;
      }
    },
    /**
     * Run 77: a caption up whole before start(), with no fade, so the film's first frame has it (the
     * mark start() takes comes after this paint); its cue then starts at the film's first frame.
     */
    async sayFirst(line: Line) {
      await page.evaluate(
        ([t, sub]) => {
          const el = document.getElementById('wt-cap')!;
          el.style.transition = 'none';
          el.classList.remove('hook', 'has-route');
          el.innerHTML = '';
          el.append(t);
          if (sub) el.append(Object.assign(document.createElement('small'), { textContent: sub }));
          el.classList.add('on');
          void el.offsetWidth;
          el.style.transition = '';
        },
        [line.cap, line.sub ?? ''] as const,
      );
      firstLine = line;
    },
    async stop() {
      await untilVoiceDone();
      closeCue();
      await wait(300);
      await cdp.send('Page.stopScreencast');
      // Chrome can send a frame whose swap time is earlier than the one before it. Laid end to end in
      // arrival order, each such step back added its size to the film, so the picture fell behind the
      // captions, chapters and voice-over, which run on the clock (by 7 s at the end of a voiced live
      // take, Nov 17). Such a frame is dropped rather than moved (it may hold an older picture or only
      // a noisy time), so a frame's place in the film is its swap time, the cues' clock.
      const laidEndToEnd = frames.slice(1).reduce((a, f, i) => a + Math.max(0.001, f.t - frames[i].t), 0);
      const kept: Frame[] = [];
      for (const f of frames) if (!kept.length || f.t >= kept.at(-1)!.t) kept.push(f);
      const late = frames.length - kept.length;
      frames.splice(0, frames.length, ...kept);
      const span = frames.at(-1)!.t - frames[0].t;
      const gaps = frames.slice(1).map((f, i) => ({ gap: f.t - frames[i].t, at: frames[i].t - frames[0].t }));
      const longest = gaps.reduce((b, g) => (g.gap > b.gap ? g : b), { gap: 0, at: 0 });
      console.log(
        `frames: ${frames.length}, ${late} dropped as late (in arrival order they would have added ${(laidEndToEnd - span).toFixed(1)} s); ` +
          `swap times span ${span.toFixed(1)} s, arrivals ${((frames.at(-1)!.wall - frames[0].wall) / 1000).toFixed(1)} s; ` +
          `longest gap ${longest.gap.toFixed(1)} s at ${longest.at.toFixed(0)} s`,
      );
      if (process.env.LANTERN_FRAME_LOG) {
        const byGap = frames.slice(1).map((f, i) => ({
          at: +(frames[i].t - frames[0].t).toFixed(1),
          gap: +(f.t - frames[i].t).toFixed(2),
          // How long after its swap the frame after the gap arrived, against the first frame's.
          arrivedLate: +((f.wall - frames[0].wall) / 1000 - (f.t - frames[0].t)).toFixed(2),
        }));
        console.log('longest gaps between frames (s into the film, seconds):', byGap.sort((a, b) => b.gap - a.gap).slice(0, 6));
      }
      return gaps.filter((g) => g.gap > STALL_SECONDS);
    },
    /** Show a caption (and start its voice-over); waits for the previous voice-over to finish first. */
    async say(line: Line | null) {
      await untilVoiceDone();
      if (line) await chapterRoom(line);
      closeCue();
      await page.evaluate(
        ([t, sub, route, flip]) => {
          const el = document.getElementById('wt-cap')!;
          el.classList.remove('on');
          setTimeout(() => {
            el.innerHTML = '';
            el.append(t);
            if (sub) el.append(Object.assign(document.createElement('small'), { textContent: sub }));
            // Run 65: the hybrid switch in the sub-line's place; with `flip`, it moves a moment after it shows.
            el.classList.toggle('has-route', !!route);
            if (route) el.insertAdjacentHTML('beforeend', route);
            el.classList.add('on');
            // The switch moves with the app's *Online*: on the page's online event (the header chip flips on
            // the same one), or after `flip` ms if the page is online already.
            const rail = el.querySelector('.wt-route');
            if (rail && flip) {
              let moved = false;
              const move = () => {
                if (moved || !rail.isConnected) return;
                moved = true;
                rail.querySelectorAll('.wt-half').forEach((h) => h.classList.toggle('on'));
              };
              if (navigator.onLine) setTimeout(move, flip);
              else {
                addEventListener('online', move, { once: true });
                setTimeout(move, 6_000);
              }
            }
          }, t ? 200 : 0);
        },
        [line?.cap ?? '', line?.sub ?? '', routeHtml(line?.route), line?.route?.from && line.route.from !== line.route.on ? ROUTE_FLIP_MS : 0] as const,
      );
      await wait(250);
      if (!line) return;
      scene = line.id;
      open = { at: now(), end: now(), line };
      cues.push(open);
      chapterStarts(open);
      voiceUntil = Date.now() + clipSeconds(line) * 1000;
    },
    /**
     * A full-screen title card, held for its voice-over (or `ms` without one). `onShown` runs once it is
     * up. The last card `stays` up, so the film ends on it rather than on a fade back to the app.
     */
    async card(html: string, line: Line, ms = 5200, onShown?: () => Promise<void>, stays = false) {
      await untilVoiceDone();
      await chapterRoom(line);
      closeCue();
      await page.evaluate((h) => {
        document.getElementById('wt-card')?.remove();
        const c = Object.assign(document.createElement('div'), { id: 'wt-card', innerHTML: h.replaceAll('__MARK__', (window as unknown as { __wtMark: string }).__wtMark) });
        document.body.append(c);
        // A card wider or taller than the window (the diagram) is zoomed down to fit with a margin.
        const fit = c.querySelector<HTMLElement>('.wt-fit');
        if (fit) {
          const r = fit.getBoundingClientRect();
          fit.style.zoom = String(Math.min(1, (innerWidth * 0.94) / r.width, (innerHeight * 0.93) / r.height));
        }
        // Hidden at once, not faded: the card covers the screen in the same frame.
        const cur = document.getElementById('wt-cur')!;
        cur.style.transition = 'none';
        cur.style.opacity = '0';
        void cur.offsetWidth;
        cur.style.transition = '';
        // Resolve once the frame that paints the card has been produced (two animation frames), with
        // the wall-clock time that frame started: no frame swapped earlier can show the card. A tab in
        // the background runs no animation frames, so after 1 s settle for the time the card went in.
        return new Promise<number>((done) => {
          const appended = Date.now();
          const fallback = setTimeout(() => done(appended), 1000);
          requestAnimationFrame(() => {
            const at = Date.now();
            requestAnimationFrame(() => {
              clearTimeout(fallback);
              done(at);
            });
          });
        });
      }, html).then((at) => (cardPaintedAt = at));
      if (onShown) await onShown();
      open = { at: now(), end: now(), line };
      cues.push(open);
      chapterStarts(open);
      const hold = Math.max(ms, clipSeconds(line) * 1000 + 600);
      await wait(hold);
      closeCue();
      if (stays) return;
      await page.evaluate(() => document.getElementById('wt-card')?.classList.add('off'));
      await wait(650);
      await page.evaluate(() => {
        document.getElementById('wt-card')?.remove();
        document.getElementById('wt-cur')!.style.opacity = '';
      });
    },
    hold: (ms: number) => wait(ms),
    /**
     * Run 57: the opening's first beat, once the take has stopped: the note as the volunteer typed it at
     * the door, close up, under the band and the first line of `line` (the hook), placed where it sits
     * in the whole hook. Run 60: the note alone, raw and large (the live read under it is hidden), so the
     * next beat, the triaged card, is what Gemini Nano made of it. Restaged on the same page after the
     * take, not cut from a frame, so no other caption is on it; the note is cleared again after.
     * Returns the still's file, or null if the note isn't on screen.
     */
    async doorStill(text: string, line: Line, band: string): Promise<string | null> {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await api.tab('Field').click();
      const field = page.getByLabel('Field note');
      if (!(await field.fill(text, { timeout: 5_000 }).then(() => true, () => false))) return null;
      // The street as the take filled it (not the field's *Elm Street* placeholder).
      const street = page.getByLabel('Street or landmark');
      await street.fill(RESCUE_STREET, { timeout: 2_000 }).catch(() => {});
      // No focus ring on it in the still (run 57's take had one, amber, drawing the eye to the field).
      await street.blur().catch(() => {});
      // A rule, not a style on the element: the read replaces the hint with a new element when it lands.
      await page.evaluate(() =>
        document.head.append(Object.assign(document.createElement('style'), { id: 'wt-nolive', textContent: '#new-assessment .live { visibility: hidden !important; }' })),
      );
      await wait(300);
      await field.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' })).catch(() => {});
      await wait(150);
      const parts = ['#new-assessment label[for="field-note"]', '#field-note'];
      const boxes = (await Promise.all(parts.map((p) => page.locator(p).first().boundingBox({ timeout: 2_000 }).catch(() => null)))).filter((b) => !!b);
      if (!boxes.length) return null;
      // The hook's first line, where it sits in the whole hook (the row's still), so only the rest fades in.
      await compose(band, line.cap.split('\n')[0], '', unionBox(boxes), 2.2, 'between', line);
      // Run 58: the caption sat on the street's label (*STREET OR LA…* in run 57's still). The labels of the
      // street and location go, and the row moves to just under the caption if it still clears the frame's
      // bottom edge, else it goes too; Assess under it is hidden either way. The take's log says which.
      const streetRow = await page.evaluate(() => {
        const row = document.querySelector<HTMLElement>('#new-assessment .row-2');
        document.querySelectorAll<HTMLElement>('#new-assessment .assess__submit').forEach((el) => (el.style.visibility = 'hidden'));
        if (!row) return 'no street row';
        row.querySelectorAll<HTMLElement>('.field__label').forEach((el) => (el.style.visibility = 'hidden'));
        const cap = document.getElementById('wt-cap')!.getBoundingClientRect();
        const boxes = [...row.querySelectorAll<HTMLElement>('input, button')].map((el) => el.getBoundingClientRect());
        if (!boxes.length) return 'no street input';
        const top = Math.min(...boxes.map((b) => b.top));
        const bottom = Math.max(...boxes.map((b) => b.bottom));
        const k = row.getBoundingClientRect().width / row.offsetWidth || 1;
        const down = cap.bottom + 8 - top;
        // Run 60: under the caption already, but the frame's bottom edge can cut it (the first take: two
        // inputs' tops at the bottom of beat 1, once the read above them was hidden).
        if (down <= 0) {
          if (bottom <= innerHeight - 6) return 'labels hidden; the row clears the caption';
          row.style.visibility = 'hidden';
          return 'labels hidden; the row hidden (under the caption, cut by the frame)';
        }
        if (bottom + down <= innerHeight - 6) {
          Object.assign(row.style, { position: 'relative', top: `${down / k}px` });
          return `labels hidden; the row moved ${Math.round(down)} px down, under the caption`;
        }
        row.style.visibility = 'hidden';
        return 'labels hidden; the row hidden (no room under the caption)';
      });
      console.log(`opening still: ${streetRow}`);
      await painted();
      const file = await still('opening-door');
      await page.evaluate(() => {
        document.getElementById('wt-open')?.remove();
        const app = document.getElementById('app')!;
        app.style.transform = '';
        app.style.transformOrigin = '';
        const cap = document.getElementById('wt-cap')!;
        cap.classList.remove('on', 'hook', 'has-route');
        Object.assign(cap.style, { top: '', bottom: '', width: '', boxSizing: '' });
        document.querySelectorAll<HTMLElement>('.field-grid > :not(#new-assessment)').forEach((s) => (s.style.visibility = ''));
        document.querySelectorAll<HTMLElement>('#new-assessment .assess__submit, #new-assessment .row-2 .field__label').forEach((el) => (el.style.visibility = ''));
        document.getElementById('wt-nolive')?.remove();
        const row = document.querySelector<HTMLElement>('#new-assessment .row-2');
        if (row) Object.assign(row.style, { position: '', top: '', visibility: '' });
      });
      await field.fill('').catch(() => {});
      await street.fill('').catch(() => {});
      return file;
    },
    /**
     * Run 82: the opening's last beat, once the take has stopped: the team's priority queue with the rescue
     * on top (R01, CRITICAL), its card's title and the row alone, close up under the whole hook (`line`).
     * Taken first of the three, as it leaves Field as it was. Only if the row is the rescue's, first,
     * Critical, with someone trapped and no name or house number; otherwise no file, and why.
     */
    async queueStill(line: Line, band: string): Promise<{ file: string | null; why: string }> {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await api.tab('Command').click();
      const row = page
        .locator('#priority .prio__item')
        .filter({ hasText: RESCUE_HOME.street })
        .filter({ has: page.locator('.tag', { hasText: 'Person trapped' }) })
        .first();
      if (!(await row.waitFor({ timeout: 3_000 }).then(() => true, () => false))) return { file: null, why: `no row for ${RESCUE_HOME.street} with Person trapped in the queue` };
      const rank = await row.evaluate((el) => [...document.querySelectorAll('#priority .prio__item')].indexOf(el)).catch(() => -1);
      const critical = ((await row.getAttribute('class').catch(() => '')) ?? '').includes('prio--critical');
      const text = ((await row.innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ');
      if (rank !== 0 || !critical || RESCUE_HOME.secret.test(text))
        return { file: null, why: `the rescue's row is number ${rank + 1}${critical ? '' : ', not Critical'}${RESCUE_HOME.secret.test(text) ? ', with its name or house number' : ''} ("${text.slice(0, 140)}")` };
      await row.evaluate((el) => window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 160, behavior: 'instant' }));
      await wait(200);
      const boxes = (await Promise.all([page.locator('#priority .card__head').first(), row].map((l) => l.boundingBox({ timeout: 2_000 }).catch(() => null)))).filter((b) => !!b);
      await compose(band, line.cap, line.sub ?? '', unionBox(boxes), 1.8, 'row', line);
      const file = await still('opening-queue');
      await page.evaluate(() => {
        document.getElementById('wt-open')?.remove();
        const app = document.getElementById('app')!;
        app.style.transform = '';
        app.style.transformOrigin = '';
        const cap = document.getElementById('wt-cap')!;
        cap.classList.remove('on', 'hook', 'has-route');
        Object.assign(cap.style, { top: '', bottom: '', width: '', boxSizing: '' });
        document
          .querySelectorAll<HTMLElement>('.command-grid > :not(#priority), .command > :not(.command-grid), #priority .prio__item ~ .prio__item, .topbar')
          .forEach((el) => (el.style.visibility = ''));
        document.querySelectorAll<HTMLElement>('#priority .prio__meta > span:first-child').forEach((el) => (el.style.display = ''));
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
      return { file, why: '' };
    },
    /**
     * The rescue cut's opening (run 46), once the take has stopped: stills under a band with the title
     * card's mark, kicker and note (`band`), and `line`'s caption, put in front of the film and held for
     * `line`'s voice-over. The cues move later by as much, and the opening's starts at 0:00. Returns the
     * seconds put in front (0 if nothing is on screen).
     *
     * Run 60: the still is the rescue's result card (`card`, #result as the take left it): its route
     * strip (*On-device · Gemini Nano · … · 0 B sent*, *Firebase AI Logic*; under it, the cloud that
     * wasn't used and why), CRITICAL and the level, the needs and hazards, and the note the team gets
     * (*[person]*), close up; the facts strip under the tags is taken out so the note sits under them.
     * Beats (run 57: with `door`, doorStill's file; run 82: with `queue`, queueStill's): the note at the
     * door under the hook's first line, the card under the next, and the queue under the last, each line
     * appearing in its place, with a short cross-fade between them. Each beat holds its new words' reading
     * time (190 wpm; 2.4 to 3.2 s a line before the last), the last 0.8 s more, to look at it.
     */
    async opening(line: Line, card: Locator, band: string, door?: string | null, onDevice = true, queue?: string | null): Promise<number> {
      await card.evaluate((el) => {
        el.querySelectorAll<HTMLElement>('.facts').forEach((f) => (f.style.display = 'none'));
        el.querySelector('.tags')?.scrollIntoView({ block: 'center', behavior: 'instant' });
      });
      await wait(200);
      const parts = ['#result .result__top', '#result .tags', '#result .note-redacted'];
      const boxes = (await Promise.all(parts.map((p) => page.locator(p).first().boundingBox({ timeout: 2_000 }).catch(() => null)))).filter((b) => !!b);
      if (!boxes.length || !frames.length) return 0;
      const lines = line.cap.split('\n');
      // The card's lines: all but the queue's when the queue follows (at least one).
      const cardTo = queue ? Math.max(1, lines.length - 1) : lines.length;
      // Run 65: a switch under the hook, its device half lit only if the card says it ran on the device.
      await compose(band, lines.slice(0, cardTo).join('\n'), line.sub ?? '', unionBox(boxes), 2, 'card', line, onDevice ? line.route : undefined);
      const file = await still('opening');
      const shots = [
        ...(door ? [{ file: door, upto: 1 }] : []),
        { file, upto: cardTo, extra: [line.sub, routeText(line.route)].join(' ') },
        ...(queue ? [{ file: queue, upto: lines.length }] : []),
      ];
      const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
      const durs = shots.map((b, i) => {
        const from = i ? shots[i - 1].upto : 0;
        const added = lines.slice(from, b.upto);
        const read = (words([...added, b.extra ?? ''].join(' ')) / 190) * 60;
        return i < shots.length - 1 ? Math.max(2.4, Math.min(read, 3.2 * Math.max(1, added.length))) : Math.max(2.4, read) + 0.8;
      });
      const steps = 4;
      const fade = 0.4;
      const beats: { file: string; at: number }[] = [{ file: shots[0].file, at: 0 }];
      let at = 0;
      for (let i = 1; i < shots.length; i++) {
        at += durs[i - 1];
        for (let j = 1; j <= steps; j++) {
          const a = (j / (steps + 1)).toFixed(3);
          const mix = path.join(WORK, 'frames', `opening-fade${i}-${j}.jpg`);
          execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', shots[i - 1].file, '-i', shots[i].file, '-filter_complex', `[0][1]blend=all_expr='A*(1-${a})+B*${a}'`, '-q:v', '2', mix]);
          beats.push({ file: mix, at: at + ((j - 1) * fade) / steps });
        }
        at += fade;
        beats.push({ file: shots[i].file, at });
      }
      // A voice-over the opening's beats are shorter than holds the last beat for it.
      const secs = Math.max(at + durs[durs.length - 1], clipSeconds(line) + 0.6);
      console.log(`opening beats: ${beats.filter((b) => !/fade/.test(b.file)).map((b) => `${path.basename(b.file)} ${b.at.toFixed(2)} s`).join(', ')}; ${secs.toFixed(2)} s in all`);
      const t0 = frames[0].t - secs;
      const w0 = frames[0].wall - secs * 1000;
      frames.unshift(...beats.map((x) => ({ file: x.file, t: t0 + x.at, wall: w0 + x.at * 1000 })));
      for (const c of cues) [c.at, c.end] = [c.at + secs, c.end + secs];
      cues.unshift({ at: 0, end: secs - 0.6, line });
      return secs;
    },
    /** Seconds since the film's first frame. */
    elapsed: now,
    /**
     * When something is said in the film: each voice-over clip, where encode() lays it (on the clock).
     * Captions only, each caption's reading time, plus 3 s for the picture trailing the clock.
     */
    speech: (): Span[] => cues.map((c) => [c.at, c.at + clipSeconds(c.line) + (VOICE ? 0 : 3)]),
    /** Where the take is: the story line on screen, or before filming. */
    where: () => (firstWall ? `the "${scene || 'title'}" scene, ${mmss(now())} into the film` : 'preparation, before filming'),
    /** How long a line's caption stays up: its voice-over, or the time to read it. */
    clip: clipSeconds,
    /** Seconds of the current voice-over still to play (the next caption waits for it). */
    voiceLeft: () => Math.max(0, voiceUntil - Date.now()) / 1000,
    /**
     * After Assess the app brings the new result into view itself, re-aiming for about 2 s while the
     * layout settles. Pointing during that scroll fights it, and pointAt then waits out its whole 4 s
     * for a scroll position it never reaches. Wait until the page has stopped moving instead
     * (unchanged over 3 samples), at most 3 s; the result is then usually in view already.
     */
    async settled() {
      await wait(300);
      let last = -1;
      for (let i = 0, still = 0; i < 25 && still < 3; i++) {
        const y = await page.evaluate(() => Math.round(window.scrollY));
        still = y === last ? still + 1 : 0;
        last = y;
        await wait(120);
      }
    },
    /**
     * Moves the pointer to a target, scrolling it into view first. `beside` puts the pointer just right
     * of a target that is only to be read (a badge, a chip), so it doesn't cover the words.
     */
    async pointAt(locator: Locator, opts: { beside?: boolean } = {}) {
      // Keep the target between the sticky header (top) and the caption bar (bottom).
      // Bounded: a target that never shows (a scene gone off script) costs 5 s, not the test's 20 min.
      const b0 = await locator.boundingBox({ timeout: 5_000 }).catch(() => null);
      if (!b0) return;
      const vh = FILM.height;
      const [top, bottom] = [90, vh - 120];
      if (b0.y < top || b0.y + b0.height > bottom) {
        const want = b0.height < bottom - top ? top + (bottom - top - b0.height) / 2 : top;
        // Where the scroll ends (the page may be too short to centre the target): a long smooth
        // scroll outlasts any fixed wait, and may start late, so point only once the page is there.
        const target = await page.evaluate(
          (dy) => Math.max(0, Math.min(document.documentElement.scrollHeight - window.innerHeight, window.scrollY + dy)),
          b0.y - want,
        );
        await page.evaluate((dy) => window.scrollBy({ top: dy, behavior: 'smooth' }), b0.y - want);
        // The page can also get shorter meanwhile (live extraction swapping its hint for chips), which
        // puts the target out of reach: re-clamp it each time, and stop once the scroll has ended.
        let last = -1;
        for (let i = 0, still = 0; i < 40 && still < 3; i++) {
          const [y, max] = await page.evaluate(() => [window.scrollY, document.documentElement.scrollHeight - window.innerHeight]);
          if (Math.abs(y - Math.min(target, max)) <= 2) break;
          still = i >= 3 && Math.abs(y - last) < 1 ? still + 1 : 0;
          last = y;
          await wait(100);
        }
        await wait(100);
      }
      const b = await locator.boundingBox({ timeout: 2_000 }).catch(() => null);
      if (!b) return;
      // 24: the pointer's 14 px radius with its ring, and a clear gap after words that have no padding of their own.
      const x = opts.beside ? Math.min(b.x + b.width + 24, FILM.width - 12) : b.x + b.width / 2;
      await page.evaluate(([cx, cy]) => (document.getElementById('wt-cur')!.style.transform = `translate(${cx}px, ${cy}px)`), [x, b.y + b.height / 2] as const);
      await wait(600);
    },
    /**
     * Zooms the app in on a target for a moment and back (the film only, through #app's transform):
     * the target's centre moves to the middle of the frame at `scale`. The pointer hides meanwhile, as
     * it is outside #app and would no longer sit on what it pointed at.
     */
    async zoomOn(locator: Locator, scale = 1.7, ms = 2400, fade = '', stay = false) {
      const b = await locator.boundingBox({ timeout: 2_000 }).catch(() => null);
      if (b) await api.zoomAt(b, scale, ms, fade, stay);
    },
    /** zoomOn for a box on the page (a line of text inside a larger element, say). `stay`: no zoomOut (zoomTo goes on from it). */
    async zoomAt(b: { x: number; y: number; width: number; height: number }, scale = 1.7, ms = 2400, fade = '', stay = false) {
      await api.zoomIn(b, scale, FILM.height / 2, fade);
      await wait(550 + ms);
      if (!stay) await api.zoomOut();
    },
    /**
     * Run 64: from one close up straight to the next (the result to the sync chips at 0:24), with no beat
     * at 1:1 between them: the move keeps the zoom's origin, so translate and scale glide together (a new
     * origin would jump). The target is measured at 1:1 in the same task, as zoomOutTo reads its layout
     * (boundingBox would give the zoomed box). Faded parts the next close up doesn't fade come back; the
     * ones it does fade go. Not zoomed, this is zoomIn on `sel`. False if `sel` isn't on the page.
     * Run 69, `click`: a selector pressed first, in the same task (the pointer's ring, the click, and the
     * render it causes, which Preact runs in a microtask), so the move starts from what the press changed
     * with no frame of it in the old framing (pressAndGlide).
     */
    async zoomTo(sel: string | ZoomSpan, scale: number, at = FILM.height / 2, fade = '', scroll = false, click = ''): Promise<boolean> {
      return page.evaluate(
        async ([sel, kMax, w, h, cy, fade, scroll, click]) => {
          if (click) {
            const c = document.getElementById('wt-cur')!;
            c.classList.remove('click');
            void c.offsetWidth;
            c.classList.add('click');
            (document.querySelector(click) as HTMLElement | null)?.click();
            for (let i = 0; i < 10; i++) await Promise.resolve();
          }
          const app = document.getElementById('app')!;
          let k = kMax;
          let zoomed = app.style.transform;
          // Run 66: a span (from one element's top to another's bottom, as wide as a third) is measured
          // here at 1:1 too, and `scale` is then the most it is fitted to: the whole box above `at`'s
          // mirror line (the caption's top, when `at` is ABOVE_CAPTION) and inside the frame's width.
          const box = (): { left: number; top: number; width: number; height: number } | null => {
            if (typeof sel === 'string') return document.querySelector(sel)?.getBoundingClientRect() ?? null;
            const [t, b, s] = [sel.top, sel.bottom, sel.side].map((q) => document.querySelector(q)?.getBoundingClientRect());
            if (!t || !b || !s) return null;
            const top = t.top - sel.above;
            return { left: s.left, top, width: sel.width ?? s.width, height: b.bottom + sel.below - top };
          };
          const was = app.style.transition;
          app.style.transition = 'none';
          app.style.transform = '';
          let r = app.getBoundingClientRect();
          let b = box();
          // Run 66, `scroll` (zoomed only): the page first scrolls (in this task, so no frame shows it) to
          // put the target's centre at `at` at 1:1, and the zoom's translate takes the scroll back (as
          // zoomOutTo's does), so nothing on screen moves until the glide. Without it a target low on the
          // page stops short: the bounds below keep the zoom inside what the frame shows at 1:1.
          if (b && scroll && zoomed) {
            const max = document.documentElement.scrollHeight - innerHeight;
            const d = Math.max(-scrollY, Math.min(max - scrollY, b.top + b.height / 2 - cy));
            if (Math.abs(d) >= 1) {
              window.scrollTo({ top: scrollY + d, behavior: 'instant' });
              zoomed = zoomed.replace(/translate\(([-\d.e]+)px, ([-\d.e]+)px\)/, (_, x, y) => `translate(${x}px, ${+y + d}px)`);
              r = app.getBoundingClientRect();
              b = box();
            }
          }
          if (!b) {
            app.style.transform = zoomed;
            void app.offsetWidth;
            app.style.transition = was;
            return false;
          }
          if (typeof sel !== 'string') k = Math.min(kMax, (w - 60) / b.width, (2 * cy - 20) / b.height);
          // Run 69: a span too tall to be a close up (k under 1 would zoom out past the page) is no target.
          if (k < 1) {
            app.style.transform = zoomed;
            void app.offsetWidth;
            app.style.transition = was;
            return false;
          }
          const [x, y] = [b.left + b.width / 2, b.top + b.height / 2];
          const m = /^([-\d.e]+)px ([-\d.e]+)px/.exec(app.style.transformOrigin);
          const [ox, oy] = zoomed && m ? [r.left + +m[1], r.top + +m[2]] : [x, y];
          // A point v lands at o + t + k(v - o): the target's centre to (w/2, cy), held so the scaled app
          // still covers the frame (zoomIn's bounds, with the origin where it is).
          const tx = Math.min((k - 1) * ox, Math.max((1 - k) * (w - ox), w / 2 - ox - k * (x - ox)));
          const ty = Math.min((k - 1) * oy, Math.max((1 - k) * (h - oy), cy - oy - k * (y - oy)));
          app.style.transformOrigin = `${ox - r.left}px ${oy - r.top}px`;
          if (zoomed) {
            app.style.transform = zoomed;
            void app.offsetWidth;
          }
          app.style.transition = 'transform .55s cubic-bezier(.2,.7,.2,1)';
          app.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
          document.getElementById('wt-cur')!.style.opacity = '0';
          const next = new Set<HTMLElement>(fade ? document.querySelectorAll<HTMLElement>(fade) : []);
          document.querySelectorAll<HTMLElement>('[data-wt-faded]').forEach((e) => {
            if (next.has(e)) return;
            e.style.transition = 'opacity .35s';
            e.style.opacity = '';
            delete e.dataset.wtFaded;
          });
          next.forEach((e) => {
            e.dataset.wtFaded = '';
            e.style.transition = 'opacity .35s';
            e.style.opacity = '0';
          });
          return true;
        },
        [sel, scale, FILM.width, FILM.height, at, fade, scroll, click] as const,
      );
    },
    /**
     * Run 69: a press inside a close up that changes the page, and the glide on from it in the press's own
     * task (zoomTo's `click`): the pointer goes where the zoom drew `locator` and shows there, then the ring,
     * the click on `click` and the move start together; the pointer fades as the frame moves on.
     */
    async pressAndGlide(locator: Locator, click: string, sel: string | ZoomSpan, scale: number, at = FILM.height / 2, fade = '', scroll = false, x = 60): Promise<boolean> {
      const b = await locator.boundingBox({ timeout: 2_000 }).catch(() => null);
      if (!b) return false;
      await page.evaluate(([cx, cy]) => {
        const c = document.getElementById('wt-cur')!;
        c.style.transition = 'none';
        c.style.transform = `translate(${cx}px, ${cy}px)`;
        void c.offsetWidth;
        c.style.transition = '';
        c.style.opacity = '';
      }, [b.x + Math.min(b.width / 2, x), b.y + b.height / 2] as const);
      await wait(350);
      return api.zoomTo(sel, scale, at, fade, scroll, click);
    },
    /**
     * zoomAt's two halves, for a zoom held while something happens in it (run 53: the note typed close
     * up). zoomIn starts the 0.55 s move and returns at once; zoomOut moves back, and shows the pointer
     * again once the app is back in place. Unzoom before pointing at anything: the pointer is outside #app.
     * `fade`: elements (a selector) faded out for the zoom and back with zoomOut, such as the column
     * beside the target, which a zoom otherwise cuts mid-word at the frame's edge (run 57).
     */
    async zoomIn(b: { x: number; y: number; width: number; height: number }, scale = 1.7, at = FILM.height / 2, fade = '') {
      await page.evaluate(
        ([x, y, k, w, h, cy, fade]) => {
          const app = document.getElementById('app')!;
          const r = app.getBoundingClientRect();
          // The target's centre to the frame's centre (or to `at` down the frame: run 57, above the
          // caption), held so the scaled app still covers the frame: with the origin at the target, a
          // point v lands at target + t + k(v - target).
          const tx = Math.min((k - 1) * x, Math.max((1 - k) * (w - x), w / 2 - x));
          const ty = Math.min((k - 1) * y, Math.max((1 - k) * (h - y), cy - y));
          app.style.transformOrigin = `${x - r.left}px ${y - r.top}px`;
          app.style.transition = 'transform .55s cubic-bezier(.2,.7,.2,1)';
          app.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
          document.getElementById('wt-cur')!.style.opacity = '0';
          if (fade)
            document.querySelectorAll<HTMLElement>(fade).forEach((el) => {
              el.dataset.wtFaded = '';
              el.style.transition = 'opacity .35s';
              el.style.opacity = '0';
            });
        },
        [b.x + b.width / 2, b.y + b.height / 2, scale, FILM.width, FILM.height, at, fade] as const,
      );
    },
    /** `placeOn` (run 58): a selector the pointer comes back on, with no trip, if it is in the band pointAt keeps; true if it did. */
    async zoomOut(placeOn = ''): Promise<boolean> {
      await page.evaluate(() => {
        document.getElementById('app')!.style.transform = '';
        // Run 64: the faded parts fade back in once the 0.55 s move home has ended (a delay the browser
        // times from this same task: a second round trip came 0.2 to 0.6 s late in a take, which left
        // the frame at 1:1 with gaps); unzoomEnd then finds none left.
        document.querySelectorAll<HTMLElement>('[data-wt-faded]').forEach((el) => {
          el.style.transition = 'opacity .4s .55s';
          el.style.opacity = '';
          delete el.dataset.wtFaded;
          setTimeout(() => {
            if (!('wtFaded' in el.dataset)) el.style.transition = '';
          }, 1000);
        });
      });
      await wait(600);
      return unzoomEnd(placeOn);
    },
    /**
     * zoomOut that lands with `target` ready to press, the pointer already on it (run 58: Assess pressed
     * as its caption comes, where run 57's press came 1.8 s after it, scrolling and gliding there). While
     * the zoom still fills the frame, the page scrolls so `anchor`'s top sits `gap` px under the sticky
     * header, and the zoom's translate takes the scroll back, so nothing on screen moves; the move back
     * to 1:1 then ends there. The header, sticky, comes k × the scroll nearer the frame's top edge, so the
     * scroll is made only if the header stays above the frame and `target` ends in the band pointAt keeps
     * (under the header, above the caption); otherwise this is a plain zoomOut, and false says so.
     * `fadeIn` is how the faded parts come back: after the move by default; 'none' (run 67, the request
     * log) brings them back at once in the move's own task, so the move itself animates only a transform.
     */
    async zoomOutTo(target: string, anchor: string, gap = 8, fadeIn = 'opacity .4s .55s'): Promise<boolean> {
      const moved = await page.evaluate(
        ([target, anchor, gap, top, bottom, fadeIn]) => {
          const app = document.getElementById('app')!;
          const m = /translate\(([-\d.e]+)px, ([-\d.e]+)px\) scale\(([\d.e]+)\)/.exec(app.style.transform);
          const t = document.querySelector(target);
          const a = document.querySelector(anchor);
          const head = document.querySelector('.topbar');
          if (!m || !t || !a || !head) return false;
          const [tx, ty, k] = [+m[1], +m[2], +m[3]];
          const headOnScreen = head.getBoundingClientRect().bottom;
          // The 1:1 layout, read in the same task (no paint between): the zoom comes straight back.
          const zoomed = app.style.transform;
          const was = app.style.transition;
          app.style.transition = 'none';
          app.style.transform = '';
          const [ar, tr, hb] = [a.getBoundingClientRect(), t.getBoundingClientRect(), head.getBoundingClientRect().bottom];
          const max = document.documentElement.scrollHeight - innerHeight;
          const d = Math.max(-scrollY, Math.min(max - scrollY, ar.top - (hb + gap)));
          app.style.transform = zoomed;
          void app.offsetWidth;
          // The header may show its bottom edge for the first frame or two of the move back, as any zoomOut brings it in.
          const fits = tr.top - d >= Math.max(top, hb) && tr.bottom - d <= bottom && headOnScreen + k * d < 30;
          if (fits && Math.abs(d) >= 1) {
            window.scrollTo({ top: scrollY + d, behavior: 'instant' });
            app.style.transform = `translate(${tx}px, ${ty + d}px) scale(${k})`;
            void app.offsetWidth;
          }
          // zoomOut's first half in the same task, so no frame shows the scrolled page still zoomed.
          app.style.transition = was;
          app.style.transform = '';
          // And the faded parts back once the move has ended (run 64, as zoomOut), or at once (fadeIn 'none').
          document.querySelectorAll<HTMLElement>('[data-wt-faded]').forEach((el) => {
            el.style.transition = fadeIn;
            el.style.opacity = '';
            delete el.dataset.wtFaded;
            setTimeout(() => {
              if (!('wtFaded' in el.dataset)) el.style.transition = '';
            }, 1000);
          });
          return fits;
        },
        [target, anchor, gap, 90, FILM.height - 120, fadeIn] as const,
      );
      await wait(600);
      return (await unzoomEnd(moved ? target : '')) && moved;
    },
    /**
     * A modal dialog sits in the browser's top layer, above any z-index, and its backdrop dims the
     * caption and the pointer. While one is open, lift them into the top layer too (as manual
     * popovers, shown after the dialog so they stack above it); `false` puts them back.
     */
    async overlayOnTop(on: boolean) {
      await page.evaluate((up) => {
        for (const id of ['wt-tag', 'wt-cap', 'wt-cur', 'wt-beat']) {
          const el = document.getElementById(id) as (HTMLElement & { showPopover?: () => void }) | null;
          if (!el?.showPopover) continue;
          el.removeAttribute('popover'); // hides it if it was shown
          if (up) {
            el.setAttribute('popover', 'manual');
            el.showPopover();
          }
        }
      }, on);
    },
    /** click for a target the pointer is already on (zoomOutTo): the press with no trip, so it comes with its caption. */
    async press(locator: Locator, after = 500) {
      await page.evaluate(() => {
        const c = document.getElementById('wt-cur')!;
        c.classList.remove('click');
        void c.offsetWidth;
        c.classList.add('click');
      });
      await locator.click();
      await wait(after);
    },
    async click(locator: Locator, after = 500) {
      await api.pointAt(locator);
      await api.press(locator, after);
    },
    /**
     * press inside a close up (runs 64, 66): the pointer is outside #app, so it goes where the zoom drew
     * the target (boundingBox is the zoomed box once the move has ended), shows there, and presses; then
     * it hides again, as the zoom hid it. `x`: how far into the target, at most (a link's first words).
     */
    async pressZoomed(locator: Locator, after = 150, x = 60) {
      await api.pointZoomed(locator, x);
      await api.press(locator, after);
      await page.evaluate(() => (document.getElementById('wt-cur')!.style.opacity = '0'));
    },
    /** pressZoomed's first half (run 69): the pointer shows where the zoom drew `locator`, for a press the scene makes itself. */
    async pointZoomed(locator: Locator, x = 60) {
      const b = await locator.boundingBox({ timeout: 2_000 }).catch(() => null);
      if (b)
        await page.evaluate(([cx, cy]) => {
          const c = document.getElementById('wt-cur')!;
          c.style.transition = 'none';
          c.style.transform = `translate(${cx}px, ${cy}px)`;
          void c.offsetWidth;
          c.style.transition = '';
          c.style.opacity = '';
        }, [b.x + Math.min(b.width / 2, x), b.y + b.height / 2] as const);
      await wait(350);
    },
    scrollTo: async (y: number) => {
      await page.evaluate((top) => window.scrollTo({ top, behavior: 'smooth' }), y);
      await wait(500);
    },
  };
  return api;
}

// ---------------------------------------------------------------------------------------------
// Voice-over: one clip per line, made before filming so each caption is held long enough.

const voiceClips = new Map<string, { file: string; seconds: number }>();

function prepareVoice(): boolean {
  if (!VOICE) return false;
  const [engine, name] = VOICE.split(':');
  mkdirSync(path.join(WORK, 'voice'), { recursive: true });
  for (const line of STORY.lines) {
    const text = spokenText(line);
    const file = path.join(WORK, 'voice', `${line.id}.wav`);
    if (engine === 'say') {
      const aiff = file.replace(/\.wav$/, '.aiff');
      execFileSync('say', [...(name ? ['-v', name] : []), '-r', process.env.LANTERN_VOICE_RATE ?? '178', '-o', aiff, text]);
      execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', aiff, '-ar', '48000', '-ac', '1', file]);
    } else if (engine === 'espeak') {
      execFileSync('espeak-ng', ['-s', '165', '-w', file, text]);
    } else if (engine === 'tone') {
      // Test stand-in for a voice: a quiet tone as long as the line would take to say (~175 wpm).
      const secs = (text.split(/\s+/).length / 175) * 60;
      execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${secs.toFixed(2)}`, '-af', 'volume=0.15', '-ar', '48000', '-ac', '1', file]);
    } else {
      throw new Error(`LANTERN_VOICE="${VOICE}": use say, say:<Voice>, espeak or tone`);
    }
    voiceClips.set(line.id, { file, seconds: probe(file) });
  }
  return true;
}

function probe(file: string): number {
  return Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());
}

// ---------------------------------------------------------------------------------------------
// Encoding: frames (each held until the next) -> 30 fps H.264, then the voice-over mixed in.

function encode(frames: Frame[], cues: Cue[], voice: boolean) {
  const out = path.resolve(ROOT, OUT);
  const list = frames.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.001, (frames[i + 1]?.t ?? f.t + 1.5) - f.t).toFixed(3)}`).join('\n');
  writeFileSync(path.join(WORK, 'list.txt'), `${list}\nfile '${frames.at(-1)!.file}'\n`);
  const silent = voice ? path.join(WORK, 'silent.mp4') : out;
  execFileSync(
    'ffmpeg',
    ['-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', path.join(WORK, 'list.txt'),
      '-vf', 'fps=30,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0x0b0f13,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-movflags', '+faststart', silent],
    { stdio: 'inherit' },
  );
  if (voice) {
    const clips = cues.filter((c) => voiceClips.has(c.line.id));
    const inputs = clips.flatMap((c) => ['-i', voiceClips.get(c.line.id)!.file]);
    const delays = clips.map((c, i) => `[${i + 1}]adelay=${Math.round(c.at * 1000)}:all=1[a${i}]`).join(';');
    const mix = `${delays};${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0:duration=longest[vo]`;
    execFileSync(
      'ffmpeg',
      ['-loglevel', 'error', '-y', '-i', silent, ...inputs, '-filter_complex', mix, '-map', '0:v', '-map', '[vo]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out],
      { stdio: 'inherit' },
    );
  }
  writeFileSync(out.replace(/\.mp4$/, '.srt'), srt(cues));
  writeFileSync(out.replace(/\.mp4$/, '.chapters.txt'), chapters(cues, STORY.chapters));
  const secs = probe(out);
  console.log(`wrote ${path.relative(ROOT, out)}: ${frames.length} frames, ${secs.toFixed(1)} s, ${(readFileSync(out).length / 1e6).toFixed(1)} MB${voice ? ', with voice-over' : ''}`);
  rmSync(WORK, { recursive: true, force: true });
  return secs;
}

/**
 * For a rescue take whose row came late: the waits for Gemini Nano before it, read off the finished
 * film (still picture, nothing said), printed as times to cut, with an ffmpeg command that cuts them,
 * and subtitles and chapters for the cut film. The film itself is left as it is.
 *
 * Measured on the build box (Nov 19): a harness take with the model slowed to 8 s a call (1:29, the
 * row in the film at 0:41.7) had four such stretches, 13.2 s, and the cut film had the row at 0:28.4;
 * every voice-over line kept its length, and the result's zoom (*On-device · 8.0 s · 0 B sent*) stayed.
 * At 15 s a call (1:47, the row at 0:54 on the clock) the cut was 29.6 s and the row came at 0:26.9 in
 * the cut film. The run panel's status line at 8 s and its Save for later at 12 s are bridged
 * (quietSpans), so Assess's wait goes in one cut (13.4 s); a take before the bridge cut it in three
 * (11.7 s) and had its row at 0:29.7. The rest of that difference was a silent second of the title
 * card, which only the later take yielded, and take-to-take variance.
 */
function printCut(cues: Cue[], speech: Span[], at: { result: number; row: number }, secs: number, voice: boolean): number {
  const out = path.resolve(ROOT, OUT);
  const spans = quietSpans(filmDiffs(out, at.result + 10, FILM_DIFF_FPS), FILM_DIFF_FPS, speech, at.result);
  const total = spans.reduce((n, [a, b]) => n + b - a, 0);
  if (!spans.length) {
    console.warn(`Cut for 0:30: nothing before the row is both still and silent for a second or more, so there is nothing to cut. For a sooner row, warm Gemini Nano up (Hybrid AI → Diagnostics → Run the on-device check) and record again.`);
    return 0;
  }
  const cut = cutCues(cues, spans);
  const base = out.replace(/\.mp4$/, '');
  writeFileSync(`${base}.cut.srt`, srt(cut));
  writeFileSync(`${base}.cut.chapters.txt`, chapters(cut, STORY.chapters));
  const name = (ext: string) => {
    const rel = path.relative(process.cwd(), `${base}${ext}`);
    return rel.startsWith('..') ? `${base}${ext}` : rel;
  };
  const later = [...spans].reverse();
  const one = spans.length === 1;
  console.warn(
    `Cut for 0:30: the row came at ${mmss(at.row)} on the recorder's clock, so the film may show it after 0:30. ` +
      `Before it, ${one ? 'one stretch has' : `${spans.length} stretches have`} nothing said and barely change on screen: mostly the waits for Gemini Nano, where only its spinner and seconds counter move (the counter and the result's badge keep the real time). The last words of the note being typed, or the pointer moving to the next button, can fall in one and jump. ` +
      `Cutting ${one ? 'it' : 'them'} brings the row ${total.toFixed(1)} s sooner, to about ${mmss(at.row - total)} on the recorder's clock (the film shows it 1–3 s later), and the film to ${mmss(secs - total)}:\n` +
      `  ${later.map(([a, b]) => `${mmssTenths(a)}–${mmssTenths(b)}`).join(', ')}\n` +
      `Either run this, which writes ${name('.cut.mp4')}:\n  ${cutCommand(name('.mp4'), name('.cut.mp4'), later, voice)}\n` +
      `or cut ${one ? 'it' : 'them'} in any video editor before uploading${one ? '' : ', in the order above (the later one first, so the earlier times still match)'}. ` +
      `Then ${voice ? `upload ${name('.cut.srt')} as the subtitles and ` : ''}paste ${name('.cut.chapters.txt')} into the description: ${voice ? 'both are' : 'it is'} timed for the cut film. Check the row's time in the cut film before uploading.` +
      (at.row - total > ROW_MARK
        ? `\nThat is still after ${mmss(ROW_MARK)} on the clock, and the film never shows the row sooner, so the cut film misses the mark too: something besides the still waits was slow, or a wait moved on screen and wasn't cut. Warm Gemini Nano up (Hybrid AI → Diagnostics → Run the on-device check) and record again; if the next take is late too, keep the one whose row comes sooner.`
        : at.row - total > ROW_LATE
          ? `\nThat is close to the mark: record again only if the cut film shows the row after 0:30.`
          : ''),
  );
  return total;
}

/** Frames a second that printCut reads from the film (10: a cut to a tenth of a second). */
const FILM_DIFF_FPS = 10;

/** The mean change (gray, 0–255) from each frame to the next over the film's first `seconds`, read from a 240×135 copy. */
function filmDiffs(file: string, seconds: number, fps: number): number[] {
  const [w, h] = [240, 135];
  const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-t', seconds.toFixed(1), '-i', file, '-vf', `fps=${fps},scale=${w}:${h},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
  const size = w * h;
  const diffs = [0];
  for (let i = 1; (i + 1) * size <= raw.length; i++) {
    let d = 0;
    for (let p = i * size, q = p - size; p < (i + 1) * size; p++, q++) d += Math.abs(raw[p] - raw[q]);
    diffs.push(d / size);
  }
  return diffs;
}

// ---------------------------------------------------------------------------------------------
// In-page overlay (serialized into the page, so it must be self-contained).

function markDataUrl(): string {
  return `data:image/svg+xml;base64,${readFileSync(path.join(ROOT, 'public', 'icons', 'lantern.svg')).toString('base64')}`;
}

function installOverlay({ css, mark, tag }: { css: string; mark: string; tag: string }) {
  (window as unknown as { __wtMark: string }).__wtMark = mark;
  addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style');
    s.textContent = css;
    document.head.append(s);
    const cap = Object.assign(document.createElement('div'), { id: 'wt-cap' });
    const cur = Object.assign(document.createElement('div'), { id: 'wt-cur' });
    cur.style.transform = 'translate(640px, 420px)';
    // The screencast sends a frame only when the compositor makes one, and can skip one; a change
    // followed by a still page (a card going up) then never reaches the film, which holds the frame
    // before it. A 1 px dot in the corner that changes its opacity four times a second keeps frames
    // coming, so the film catches up within 250 ms. At 1-2 % opacity it can't be seen.
    const beat = Object.assign(document.createElement('div'), { id: 'wt-beat' });
    document.body.append(cap, cur, beat);
    if (tag) document.body.append(Object.assign(document.createElement('div'), { id: 'wt-tag', textContent: tag }));
    let tick = false;
    setInterval(() => {
      tick = !tick;
      beat.style.opacity = tick ? '0.02' : '0.01';
    }, 250);
  });
}

/**
 * Where the recorder aims to end at the latest (judges stop at 3:00; it warns past 2:58).
 * LANTERN_LIMIT_S lowers it, to test the team laptop scene's skip.
 */
const LIMIT_SECONDS = Number(process.env.LANTERN_LIMIT_S) || 176;
/**
 * Fades, paints and the film's last frame in the scenes after the team laptop, on top of their
 * captions' times (about 4.5 s in the Nov 17 takes), with room to spare.
 */
const TAIL_MARGIN_SECONDS = 6;
/** The team laptop scene before Assess (caption, the sheet opening, a look at it) and after its result. */
const TEAM_OPEN_SECONDS = 2;
const TEAM_RESULT_SECONDS = 4;
/**
 * How long the take waits for the team laptop's result: 0.9 s with the simulated model; real Gemini
 * Nano, already warm from two assessments earlier in the take, takes a few seconds. LANTERN_TEAM_WAIT
 * overrides it (set it from the median of Diagnostics' on-device check).
 */
const TEAM_WAIT_SECONDS = Number(process.env.LANTERN_TEAM_WAIT) || 12;
/** Test only (harness, or live with LANTERN_FAKE_AI): makes the simulated model this slow for the team laptop's sample. */
const TEST_SLOW_TEAM_MS = FAKE_AI ? Number(process.env.LANTERN_TEST_SLOW_TEAM_MS) || 0 : 0;
/**
 * Test only (as above): the simulated Gemini Nano goes off script for the whole take, to check that
 * every scene degrades (a note, and the take goes on) the way it must when real Gemini Nano answers
 * differently. Comma-separated: the OFF_SCRIPT modes in e2e/fakeModel.ts (extract-fail,
 * triage-invalid, triage-error, triage-low), and `slow` (each on-device call takes 8 s; `slow=15`
 * makes it 15 s).
 */
const TEST_OFF_SCRIPT = FAKE_AI ? (process.env.LANTERN_TEST_PERTURB ?? '').split(',').map((m) => m.trim()).filter(Boolean) : [];
const TEST_SLOW = TEST_OFF_SCRIPT.find((m) => /^slow(=\d+(\.\d+)?)?$/.test(m));
for (const m of TEST_OFF_SCRIPT)
  if (m !== TEST_SLOW && !(m in OFF_SCRIPT)) throw new Error(`LANTERN_TEST_PERTURB: no mode "${m}" (try ${[...Object.keys(OFF_SCRIPT), 'slow', 'slow=15'].join(', ')}).`);
const TEST_SLOW_MS = TEST_SLOW ? 1000 * Number(TEST_SLOW.split('=')[1] ?? 8) : 0;
/** How long an on-device assessment may take in the film before the take notes it and goes on. */
const ASSESS_WAIT_MS = 90_000;
/**
 * What the first note's home must never show once it leaves the volunteer's device: the name in
 * NOTES.flood (*Maria (78) uses an oxygen concentrator*) and the house number typed with its street.
 */
const FIRST_NOTE_NAME = /\bMaria\b/;
const FIRST_NOTE_PRIVATE = /\bMaria\b|\b412\b/;
if (!FIRST_NOTE_NAME.test(NOTES.flood)) throw new Error('video: NOTES.flood no longer names Maria; update FIRST_NOTE_NAME.');
/** A filmed home as the payload preview and the queue must show it: its street and need, and what must never leave the device. */
interface Home {
  street: string;
  need: string;
  secret: RegExp;
  name: RegExp;
}
const FIRST_HOME: Home = { street: 'Elm Street', need: 'power_dependent_medical', secret: FIRST_NOTE_PRIVATE, name: FIRST_NOTE_NAME };
/**
 * The rescue cut's home: NOTES.trapped (*neighbors say James (64) trapped upstairs!!*, run 60) with the Tree on
 * roof sample, whose street is 27 Hawthorn Drive (public/samples/manifest.json).
 */
const RESCUE_STREET = '27 Hawthorn Drive';
const RESCUE_HOME: Home = { street: 'Hawthorn Drive', need: 'trapped', secret: /\bJames\b|\b27\b/, name: /\bJames\b/ };
/** Run 69: the teammate's report the demo syncs once the signal is back (src/data/sampleTeam.ts); the payload waits for it. */
const TEAMMATE_AREA = teammateReport('film', 0).area;
if (!RESCUE_HOME.name.test(NOTES.trapped)) throw new Error('video: NOTES.trapped no longer names James; update RESCUE_HOME.');

const OVERLAY_CSS = `
  /* Run 76: subtitle size, so the film reads with the sound off in a 640 px player (19 px was about 12 px
     there). Two lines and the small line still top out about 130 px above the frame's bottom, where the
     zooms (ABOVE_CAPTION, FILM.height - 120) already keep what they show. With left: 50%, an auto width
     stops at half the frame (512 px, three lines and a taller box at this size): max-content takes the max-width. */
  #wt-cap { position: fixed; left: 50%; bottom: 14px; transform: translate(-50%, 12px); width: max-content; max-width: min(900px, 86vw); z-index: 2147483000;
    padding: 10px 22px 11px; border-radius: 8px; background: rgba(15,16,18,.94); color: #f3f3f0; font: 600 26px/1.28 'Atkinson Hyperlegible Next', ui-sans-serif, system-ui, sans-serif;
    text-align: center; text-wrap: balance; box-shadow: 0 12px 40px rgba(0,0,0,.5); border: 1px solid rgba(255,255,255,.18); opacity: 0; transition: opacity .35s, transform .35s; pointer-events: none; }
  #wt-cap.on { opacity: 1; transform: translate(-50%, 0); }
  /* One line of the app's text marked for the film (CSS Custom Highlight: the app's DOM is untouched). */
  ::highlight(wt-line) { background-color: rgba(246,183,60,.3); color: #fff; }
  /* The app's toasts sit bottom-centre, under the caption: lift them above it for the take. */
  .toasts { bottom: 138px !important; }
  /* A sheet's backdrop is dimmed and blurred (3 px) over the whole screen. Software graphics can take
     seconds a frame to draw that blur: in a live take on the build box (Nov 18) the frames stopped for
     3.4 s when the team laptop sheet opened, and the picture trailed its captions by 4 s when the sheet
     closed; the same take without the blur, 0.8 s and 0.7 s. The film keeps the dim, not the blur. */
  .modal { -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }
  #wt-cap small { display: block; margin-top: 3px; font-weight: 500; font-size: 19px; line-height: 1.3; color: #b4b7bd; }
  /* The opening's caption (run 52): the hook, read in the first seconds by someone scrolling past, often
     on a phone, so larger, each sentence pair on its own line, and opaque (the row under it showed through). */
  #wt-cap.hook { width: max-content; max-width: min(940px, 92vw); padding: 14px 28px 15px; background: #0f1012; font-size: 27px; font-weight: 700; line-height: 1.28; white-space: pre-line; }
  #wt-cap.hook small { margin-top: 7px; font-size: 19px; line-height: 1.3; white-space: normal; }
  /* Run 65: the hybrid switch (routeHtml), in the sub-line's place. The unlit half stays readable. */
  #wt-cap .wt-route { display: flex; justify-content: center; align-items: center; gap: 7px; margin-top: 5px; font-size: 18px; font-weight: 600; line-height: 1.2; white-space: nowrap; }
  #wt-cap.hook .wt-route { margin-top: 9px; gap: 9px; font-size: 17px; }
  #wt-cap .wt-half { display: inline-flex; align-items: center; gap: 6px; padding: 1px 10px 1px 8px; border-radius: 4px; border: 1px dashed; opacity: .62; transition: opacity .45s, background-color .45s, border-color .45s; }
  #wt-cap.hook .wt-half { padding: 3px 12px 3px 9px; opacity: .8; }
  #wt-cap .wt-half svg { width: 1.1em; height: 1.1em; flex: none; }
  #wt-cap .wt-half.bare { padding-inline: 7px; }
  #wt-cap .wt-half b { font-weight: 800; }
  #wt-cap .wt-half.is-device { color: #4fd69c; border-color: rgba(79,214,156,.5); }
  #wt-cap .wt-half.is-cloud { color: #93b6ff; border-color: rgba(147,182,255,.5); }
  #wt-cap .wt-half.on { opacity: 1; border-style: solid; }
  #wt-cap .wt-half.is-device.on { background-color: rgba(79,214,156,.16); border-color: rgba(79,214,156,.8); }
  #wt-cap .wt-half.is-cloud.on { background-color: rgba(147,182,255,.16); border-color: rgba(147,182,255,.8); }
  #wt-cap .wt-sw { display: inline-flex; color: #a3a7ae; }
  #wt-cap .wt-sw svg { width: 1.05em; height: 1.05em; }
  #wt-card { position: fixed; inset: 0; z-index: 2147483001; display: grid; place-items: center; text-align: center; pointer-events: none;
    background: #0f1012; color: #f3f3f0; transition: opacity .6s; font-family: 'Atkinson Hyperlegible Next', ui-sans-serif, system-ui, sans-serif; }
  #wt-card.off { opacity: 0; }
  #wt-card > div > h1 { margin: 18px auto 10px; font-size: 46px; line-height: 1.1; max-width: 900px; }
  #wt-card > div > p { margin: 6px 0; font-size: 21px; color: #cdcfd3; }
  #wt-card > div > .who { margin: -2px 0 22px; font-size: 28px; font-weight: 700; color: #f5b83d; }
  #wt-card > div > .impact { max-width: 780px; margin: 0 auto; font-size: 23px; line-height: 1.4; color: #f3f3f0; text-wrap: balance; }
  #wt-card > div > .impact b { display: inline-block; margin-top: 8px; color: #fff; }
  #wt-card > div > .wt-src { margin-top: 10px; font-size: 14px; color: #a3a7ae; } /* not .src: the app has one (a filled tag) */
  #wt-card > div > .k { font-size: 17px; font-weight: 700; color: #f5b83d; }
  #wt-card > div > .s { margin-top: 26px; font-size: 15px; color: #a3a7ae; max-width: 820px; margin-inline: auto; }
  #wt-card > div > .mark { display: block; width: 72px; height: 72px; padding: 13px; border-radius: 12px; margin: 0 auto; background: #f5b83d; }
  /* The rescue cut's opening (run 46): the title card's mark, kicker and note, as a band over the stills. */
  #wt-open { position: fixed; left: 0; right: 0; top: 0; z-index: 2147483000; display: grid; grid-template-columns: auto auto 1fr; align-items: center; gap: 14px;
    padding: 14px 26px 15px; background: #0f1012; border-bottom: 1px solid rgba(255,255,255,.14);
    color: #f3f3f0; font-family: 'Atkinson Hyperlegible Next', ui-sans-serif, system-ui, sans-serif; pointer-events: none; }
  #wt-open .mark { width: 44px; height: 44px; padding: 8px; border-radius: 8px; box-sizing: border-box; background: #f5b83d; }
  #wt-open b { display: block; font-size: 26px; line-height: 1.05; }
  #wt-open .k { display: block; margin-top: 4px; font-size: 15px; font-weight: 700; color: #f5b83d; }
  #wt-open .s { margin: 0 0 0 16px; font-size: 15px; line-height: 1.35; color: #b4b7bd; }
  #wt-open .s b { display: block; font-size: 19px; line-height: 1.3; color: #f3f3f0; }
  /* Run 82: TAG, top right where the frames leave room (the zooms keep their text below about 40 px), under
     the band and the cards (theirs are higher), at the sub-line's size. */
  #wt-tag { position: fixed; top: 8px; right: 10px; z-index: 2147482999; display: flex; align-items: center; gap: 8px; padding: 4px 12px 5px 10px;
    border-radius: 6px; background: rgba(15,16,18,.9); border: 1px solid rgba(255,255,255,.2); color: #f3f3f0; pointer-events: none;
    font: 700 19px/1.25 'Atkinson Hyperlegible Next', ui-sans-serif, system-ui, sans-serif; }
  #wt-tag::before { content: ''; width: 9px; height: 9px; border-radius: 50%; background: #f5b83d; flex: none; }
  #wt-cur { position: fixed; left: 0; top: 0; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 50%; z-index: 2147483002; pointer-events: none;
    background: rgba(255,255,255,.9); box-shadow: 0 0 0 3px rgba(246,183,60,.85), 0 4px 14px rgba(0,0,0,.5); transition: transform .55s cubic-bezier(.3,.8,.3,1), opacity .3s; }
  #wt-cur.click { animation: wt-click .35s ease-out; }
  /* In the top layer (overlayOnTop) the popover UA styles would centre and frame them: undo those. */
  #wt-cap[popover], #wt-cur[popover], #wt-beat[popover], #wt-tag[popover] { inset: auto; margin: 0; overflow: visible; }
  #wt-tag[popover] { top: 8px; right: 10px; }
  #wt-cap[popover] { left: 50%; bottom: 14px; }
  #wt-cur[popover] { left: 0; top: 0; margin: -11px 0 0 -11px; border: 0; padding: 0; }
  #wt-beat[popover] { right: 0; bottom: 0; border: 0; padding: 0; }
  #wt-beat { position: fixed; right: 0; bottom: 0; width: 1px; height: 1px; background: #fff; opacity: .01; z-index: 2147483003; pointer-events: none; }
  @keyframes wt-click { 0% { box-shadow: 0 0 0 3px rgba(246,183,60,.85), 0 0 0 0 rgba(246,183,60,.6); } 100% { box-shadow: 0 0 0 3px rgba(246,183,60,.85), 0 0 0 22px rgba(246,183,60,0); } }
`;
