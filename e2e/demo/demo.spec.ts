import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Frame, type Locator, type Page, type Route } from '@playwright/test';

/**
 * The static demo build (demo-dist/), phone first. It must work with no keys, no accounts and no
 * backend, show the real UI and flows, say clearly that it is a demo, and fit a 390 px screen.
 * Also writes docs/screenshots/phone-demo*.png.
 */

const OUT = path.resolve(process.cwd(), 'docs', 'screenshots');
mkdirSync(OUT, { recursive: true });
const shot = (page: Page, name: string, fullPage = false) => page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'disabled', fullPage });

/** Resolves once the page has stopped scrolling (the result reveal settles over a second or so), so a shot shows where it lands. */
async function scrollSettled(page: Page) {
  let last = -1;
  await expect
    .poll(async () => {
      const y = await page.evaluate(() => window.scrollY);
      const still = y === last;
      last = y;
      return still;
    }, { intervals: [250], timeout: 5000 })
    .toBe(true);
}

/**
 * axe scores colors as painted: let entrance animations (a toast or card fading in) finish first, so a
 * half-faded frame isn't reported as low contrast. Infinite ones (spinners, the live dot) are left alone.
 */
async function animationsSettled(page: Page) {
  await page.waitForFunction(
    () => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity),
    null,
    { timeout: 5000 },
  );
}

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

interface Watched {
  problems: string[];
  external: string[];
}

/** Open the demo fresh; collect console errors and any request that leaves the static site. */
async function open(page: Page, hash = ''): Promise<Watched> {
  const problems: string[] = [];
  const external: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(`${m.text()} @ ${m.location().url}`));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('request', (r) => {
    if (!r.url().startsWith('http://127.0.0.1:4174/') && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) external.push(r.url());
  });
  // A race check: DEMO_SLOW_VIEW=1 holds Hybrid AI's view chunk for 2 s.
  if (process.env.DEMO_SLOW_VIEW) await page.route(/\/assets\/HybridView-[^/]*\.js$/, async (r) => (await new Promise((t) => setTimeout(t, 2000)), r.continue()));
  await page.goto(`/${hash}`);
  await expect(page.getByRole('note', { name: 'Demo mode' })).toBeVisible();
  await uiSdkUpgraded(page);
  await page.locator('html[data-fonts]').waitFor({ state: 'attached' });
  if (hash === '#hybrid') await expect(page.locator('#device')).toBeVisible();
  return { problems, external };
}

/** ui-sdk's chunk loads after first paint (src/ui/sdk/load.ts); wait for it, so its request is watched too. */
async function uiSdkUpgraded(page: Page | Frame) {
  await page.waitForFunction(() => customElements.get('ui-segmented-control') !== undefined, null, { timeout: 15_000 });
}

async function tab(page: Page, name: 'Field' | 'Command' | 'Hybrid AI') {
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: new RegExp(name) }).click();
  // Hybrid AI's view loads after the first screen: checks of what is absent need the view itself.
  if (name === 'Hybrid AI') await expect(page.locator('#device')).toBeVisible();
}

/**
 * The tab bar folds an open quick tour to its pill (run 59: it shows once, where a judge lands). A test
 * that lands on another view and then goes to Field to use the tour opens it again, as a judge would.
 */
async function reopenTour(page: Page) {
  await page.locator('.tour__expand').click();
  await expect(page.locator('.tour .tour__count')).toBeVisible();
}

async function noSideScroll(page: Page) {
  // Against the screen's width: on a phone (isMobile) the browser zooms out to fit a page that is too
  // wide, and innerWidth grows with it, so comparing with innerWidth could never fail (found in run 19).
  const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scroll, 'no horizontal scrolling').toBeLessThanOrEqual(page.viewportSize()!.width);
}

const result = (page: Page) => page.getByRole('region', { name: 'Assessment', exact: true });

/**
 * WCAG 2.1 A/AA, plus 2.2 AA, which in axe-core 4.11 adds one rule: target-size (2.5.8, a target at
 * least 24 px, or spaced so a 24 px circle on it touches no other target). Run 20 found no control
 * failing it at 320 to 1440 px wide in either language; the smallest, the header's incident name
 * (21 px tall), passes by its spacing.
 */
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Serious and critical axe-core findings (WCAG 2.1 A/AA and 2.2's target size) inside one element. */
const serious = async (p: Page, sel: string) =>
  (await new AxeBuilder({ page: p }).include(sel).withTags(AXE_TAGS).analyze()).violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);

/**
 * Step 4, *Check the receipts*, from a tour with steps 1–3 done and one assessment made: its button
 * lands on the request log with the newest receipt open (its *Why* line) and focused, above the tab
 * bar; the pill brings the finished card's summary back. The request log is the Hybrid AI view's
 * sixth card: before, the first receipt was 2,000 to 4,100 px down the page at every size.
 */
async function stepFourLands(page: Page, lang: 'en' | 'es') {
  const en = lang === 'en';
  await page.evaluate((l) => {
    localStorage.setItem('lantern.tour.v1', JSON.stringify({ v: 1, view: 'open', facts: { assessed: true, offlineAssessed: true, backOnline: true, sitrep: true, inspected: false } }));
    localStorage.setItem('lantern.uiLang.v1', l);
    location.hash = 'field'; // a reload stays on the view in the hash
  }, lang);
  await page.reload();
  await uiSdkUpgraded(page);
  await page.getByRole('button', { name: en ? /Flooded home \(drawing\)/ : /Casa inundada \(dibujo\)/ }).click();
  await page.locator('#assess-submit').click();
  await expect(page.locator('#result .route-badge').first()).toBeVisible();
  const tour = page.getByRole('region', { name: en ? 'Quick tour' : 'Recorrido rápido' });
  await tour.getByRole('button', { name: en ? 'Open Hybrid AI' : 'Abrir IA híbrida' }).click();
  await expect(tour).toContainText(en ? "That's the whole loop." : 'Ese es el ciclo completo.');
  const where = `${lang} ${page.viewportSize()!.width}×${page.viewportSize()!.height}`;
  const receipt = page.locator('#log .receipt').first();
  const toggle = receipt.locator('.receipt__toggle');
  await expect(toggle, where).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle, where).toBeFocused();
  // Where it lands once the scroll has settled (it starts a frame or two after the view renders,
  // and keeps aiming for 2.2 s while the cards above change).
  await expect(receipt.locator('.receipt__reason')).toBeInViewport();
  await scrollSettled(page);
  const fixedBar = await page.locator('nav.tabs').evaluate((el) => (getComputedStyle(el).position === 'fixed' ? el.getBoundingClientRect().top : window.innerHeight));
  const box = await receipt.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
  expect(box.top, `first receipt on screen, ${where}`).toBeGreaterThanOrEqual(0);
  expect(box.bottom, `first receipt above the tab bar, ${where}`).toBeLessThanOrEqual(fixedBar);
  await expect(page.locator('#log-title')).toBeInViewport();
  const pill = page.getByRole('button', { name: en ? 'All 4 done · See the summary' : 'Los 4 listos · Ver el resumen' });
  await expect(pill).toBeInViewport();
  // The pill and the log's title don't overlap.
  expect((await pill.boundingBox())!.y + (await pill.boundingBox())!.height).toBeLessThan((await page.locator('#log-title').boundingBox())!.y);
  await pill.click();
  await expect(pill).toHaveCount(0);
  await expect(tour.locator('.tour__finish .tour__now p')).toBeInViewport();
  await expect(tour.getByRole('button', { name: en ? 'Close the tour' : 'Cerrar el recorrido' })).toBeFocused();
}

/**
 * Step 4 after a reload: receipts last only until the page is reloaded or closed, the ledger is
 * saved. It used to scroll 3,600 px down to an empty request log; now it lands on the ledger.
 */
async function stepFourAfterReload(page: Page, lang: 'en' | 'es'): Promise<'pill' | 'no scroll needed'> {
  const en = lang === 'en';
  await page.evaluate((l) => {
    localStorage.setItem('lantern.tour.v1', JSON.stringify({ v: 1, view: 'open', facts: { assessed: true, offlineAssessed: true, backOnline: true, sitrep: true, inspected: false } }));
    localStorage.setItem('lantern.uiLang.v1', l);
    localStorage.removeItem('lantern.ledger.v1');
    location.hash = 'field';
  }, lang);
  await page.reload();
  await uiSdkUpgraded(page);
  await page.getByRole('button', { name: en ? /Flooded home \(drawing\)/ : /Casa inundada \(dibujo\)/ }).click();
  await page.locator('#assess-submit').click();
  await expect(page.locator('#result .route-badge').first()).toBeVisible();
  await page.reload(); // the receipt goes, the ledger's count stays
  await uiSdkUpgraded(page);
  const tour = page.getByRole('region', { name: en ? 'Quick tour' : 'Recorrido rápido' });
  await tour.getByRole('button', { name: en ? 'Open Hybrid AI' : 'Abrir IA híbrida' }).click();
  await expect(tour).toContainText(en ? "That's the whole loop." : 'Ese es el ciclo completo.');
  const where = `${lang} ${page.viewportSize()!.width}×${page.viewportSize()!.height}`;
  const title = page.locator('#ledger-title');
  await expect(title, where).toBeFocused();
  await expect(page.locator('#ledger .ledger__big')).toBeInViewport();
  await scrollSettled(page);
  const headerBottom = await page.locator('.topbar').evaluate((el) => (getComputedStyle(el).position === 'sticky' ? Math.max(0, el.getBoundingClientRect().bottom) : 0));
  const box = await title.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
  expect(box.top, `ledger title below the sticky header, ${where}`).toBeGreaterThanOrEqual(headerBottom);
  const log = page.locator('#log');
  await expect(log.locator('.receipt')).toHaveCount(0);
  await expect(log).toContainText(
    en
      ? 'Receipts are kept until this page is reloaded or closed; the privacy ledger keeps the totals.'
      : 'Los recibos se guardan hasta que se recargue o se cierre esta página; el registro de privacidad conserva los totales.',
  );
  // The recap names no place for a situation report the reload forgot.
  await expect(tour.locator('.tour__recap')).toContainText(en ? 'Situation report written.' : 'Informe de situación redactado.');
  const pill = page.getByRole('button', { name: en ? 'All 4 done · See the summary' : 'Los 4 listos · Ver el resumen' });
  const onScreen = await tour.locator('.tour__finish .tour__now p').evaluate((el) => el.getBoundingClientRect().bottom > 0);
  if (!onScreen) {
    await expect(pill, where).toBeInViewport({ timeout: 4000 });
    await pill.click();
    await expect(tour.locator('.tour__finish .tour__now p')).toBeInViewport();
    await expect(tour.getByRole('button', { name: en ? 'Close the tour' : 'Cerrar el recorrido' })).toBeFocused();
    return 'pill';
  }
  return 'no scroll needed';
}

test.describe('phone (390 × 844)', () => {
  test.use(PHONE);

  test('opens in demo mode with a seeded incident, no keys and no outside requests', async ({ page }) => {
    const w = await open(page);
    await expect(page.getByText(/Riverside flood/).first()).toBeVisible();
    // Phones drop "ready" from the pill (run 15): the green chip already says it.
    await expect(page.locator('.pills').getByText('On-device AI', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cambiar la interfaz a español' })).toBeInViewport({ ratio: 1 }); // run 112: the EN/ES switch, on the first screen
    await noSideScroll(page);
    await shot(page, 'phone-demo');
    await tab(page, 'Command');
    await expect(page.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('9');
    await noSideScroll(page);
    await tab(page, 'Hybrid AI');
    await expect(page.getByText('Routing right now')).toBeVisible();
    await noSideScroll(page);
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  test('sample photo + note: assessed on-device, name redacted, then synced', async ({ page }) => {
    const w = await open(page);
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await expect(page.getByRole('list', { name: 'Selected photos' }).getByRole('img')).toHaveCount(1);
    await expect(page.getByLabel('Field note')).toHaveValue(/Maria \(78\)/); // the sample's note fills in
    // The name and the phone number in the note (run 84: a hurried note) and the house number in the
    // street the sample filled (412 Elm Street).
    await expect(page.getByText('3 details redacted before sending')).toBeVisible();
    await page.getByLabel('Street or landmark').fill('412 Elm Street');
    await page.getByLabel('Street or landmark').blur();
    await page.locator('#new-assessment .live').scrollIntoViewIfNeeded();
    await shot(page, 'phone-demo-typing');

    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).getByText('Major', { exact: true })).toBeVisible();
    await expect(result(page).locator('.route-badge.is-device').first()).toBeVisible();
    await expect(result(page)).toContainText('Power-dependent medical');
    await expect(result(page)).not.toContainText('Maria');
    await expect(result(page)).not.toContainText('412');
    await expect(result(page).getByText('Synced')).toBeVisible();
    // The result scrolled into view on its own (60 px down: room for the tour's "next step" pill),
    // and its header already says where it ran and that nothing was sent.
    await expect.poll(() => result(page).evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBeLessThan(80);
    expect(await result(page).evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(0);
    await expect(result(page).locator('.result__top .route-badge')).toContainText(/On this device.*0\sB\ssent/);
    // Run 55: the other way's cost under it; online with no yes given yet, the cloud would have asked first.
    await expect(result(page).locator('.result__top .route-alt')).toHaveText(/^Cloud\s·\sonly\safter\syour\syes\s·\swould\ssend\s[\d.]+\sKB\swith\sthe\sphoto$/);
    // At a glance (run 13): the whole card, from the level to the route receipt, sits above the tab
    // bar. The note the team gets shows two lines, its [person] among them; the AI's sentence is a tap away.
    const tabTop = await page.locator('nav.tabs').evaluate((el) => el.getBoundingClientRect().top);
    await expect.poll(() => result(page).evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(tabTop);
    await expect(result(page).locator('.receipt').first()).toBeInViewport({ ratio: 1 });
    const note = result(page).locator('.note-redacted');
    await expect(note).toContainText('[person] (78)');
    expect(await note.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(70); // two lines
    await expect(result(page).locator('.result__summary')).toHaveCount(0);
    await shot(page, 'phone-demo-result');
    const more = result(page).getByRole('button', { name: 'AI summary and full note' });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await more.click();
    await expect(result(page).locator('.result__summary')).toContainText('Major damage to a single-family home');
    await expect(note.locator('.is-clamped')).toHaveCount(0);
    await expect(note).toContainText('no power since 6am');
    const less = result(page).getByRole('button', { name: 'Show less' });
    await expect(less).toHaveAttribute('aria-expanded', 'true');
    await less.click();
    await expect(result(page).locator('.result__summary')).toHaveCount(0);
    await noSideScroll(page);

    await tab(page, 'Hybrid AI');
    const ledger = page.locator('#ledger');
    await expect(ledger.locator('.ledger__num').nth(0)).toHaveText('1');
    await expect(ledger.locator('.ledger__num').nth(1)).toHaveText('0');
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  test("files dropped on the photo box that aren't photos say so; a photo with no type is still read", async ({ page }) => {
    const w = await open(page);
    const zone = page.locator('#new-assessment .dropzone');
    const photos = page.getByRole('list', { name: 'Selected photos' }).getByRole('img');
    /** Drop files made in the page: [name, type, sample JPEG to copy or text]. */
    const drop = async (files: [string, string, string][]) => {
      const dt = await page.evaluateHandle(async (list) => {
        const d = new DataTransfer();
        for (const [name, type, body] of list)
          d.items.add(new File([body.endsWith('.jpg') ? await (await fetch(body)).blob() : body], name, { type }));
        return d;
      }, files);
      await zone.dispatchEvent('drop', { dataTransfer: dt });
    };
    const alert = page.locator('#new-assessment').getByRole('alert');
    // A PDF: nothing happened and nothing was said before.
    await drop([['damage-report.pdf', 'application/pdf', '%PDF-1.4']]);
    await expect(alert).toHaveText("That file isn't a photo, so it was left out. Try a JPEG or PNG.");
    await expect(photos).toHaveCount(0);
    // A HEIC that comes with no type (some systems): tried, and Chrome can't decode it.
    await drop([['IMG_0001.HEIC', '', '....ftypheic....']]);
    await expect(alert).toHaveText("Couldn't read that image. Try a JPEG or PNG.");
    // A real photo with no type is read, and a text file beside it is left out and named.
    await drop([
      ['IMG_0002', '', './samples/illustration-flood.jpg'],
      ['notes.txt', 'text/plain', 'water to the second step'],
    ]);
    await expect(photos).toHaveCount(1);
    await expect(alert).toHaveText("That file isn't a photo, so it was left out. Try a JPEG or PNG.");
    // A photo dropped with one Chrome can't decode (a typed HEIC, as from a Mac, or a typeless one):
    // the good one is kept, the other is left out and said.
    await drop([
      ['house.jpg', 'image/jpeg', './samples/illustration-tree-on-roof.jpg'],
      ['IMG_0003.heic', 'image/heic', '....ftypheic....'],
    ]);
    await expect(photos).toHaveCount(2);
    await expect(alert).toHaveText("Couldn't read one image, so it was left out. Try a JPEG or PNG.");
    await drop([
      ['IMG_0004', '', '....ftypheic....'],
      ['IMG_0005.heic', 'image/heic', '....ftypheic....'],
      ['roof.jpg', 'image/jpeg', './samples/illustration-roof-shingles.jpg'],
    ]);
    await expect(photos).toHaveCount(3);
    await expect(alert).toHaveText("2 files were left out: they aren't photos Lantern can read. Try a JPEG or PNG.");
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('Spanish note: read on-device, report in English, name and house number redacted', async ({ page }) => {
    const w = await open(page);
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await expect(page.getByLabel('Field note')).toHaveValue(/Maria \(78\)/);
    // An untouched sample note follows the language switch.
    await page.getByRole('radiogroup', { name: 'Note language' }).getByRole('radio', { name: 'Español' }).click();
    await expect(page.getByLabel('Field note')).toHaveValue(/Doña Rosa \(78\) con oxigeno, huele a gas/);
    await expect(page.getByText(/Notes in Spanish, report in English/)).toBeVisible();
    await expect(page.locator('#new-assessment .live')).toContainText('Power-dependent medical');
    await expect(page.getByText(/redacted before sending/)).toBeVisible();
    await page.getByLabel('Street or landmark').fill('Calle Olmo 412');
    await page.getByLabel('Street or landmark').blur();
    await noSideScroll(page);
    await page.locator('#new-assessment .field__head').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -12));
    await shot(page, 'phone-demo-spanish');

    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).getByText('Major', { exact: true })).toBeVisible();
    await expect(result(page).locator('.route-badge.is-device').first()).toBeVisible();
    await expect(result(page)).toContainText('[person] (78) con oxigeno');
    await expect(result(page)).not.toContainText('Rosa');
    await expect(result(page)).not.toContainText('412');
    await expect(result(page).getByText('Synced')).toBeVisible();
    // The reveal lands the result 60 px from the top (spotlight.ts, LANDING_GAP_PX). The page scrolls in
    // whole pixels and the result's top can sit on a fraction (59.5 before run 14, 60.25 after run 15).
    await expect.poll(() => result(page).evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(61);
    await shot(page, 'phone-demo-spanish-result');
    await result(page).getByRole('button', { name: /^AI summary/ }).click(); // the English summary is a tap away
    await expect(result(page).locator('.result__summary')).toContainText('Major damage to a single-family home');
    // Run 112: read on the device, so Command shows the note alone and why it has no English.
    await tab(page, 'Command');
    const mine = page.locator('.prio__item').filter({ hasText: 'Calle Olmo' });
    await expect(mine.locator('.prio__es [lang="es"]')).toContainText('[person] (78) con oxigeno');
    await expect(mine.locator('.prio__es-why')).toHaveText('Not translated: read on the device. Only the cloud translates, after the volunteer’s yes.');
    await tab(page, 'Field');

    // The setting is remembered, and the Hybrid panel says what the device was checked for.
    await page.reload();
    await expect(page.getByRole('radiogroup', { name: 'Note language' }).getByRole('radio', { name: 'Español' })).toHaveAttribute('aria-checked', 'true');
    await tab(page, 'Hybrid AI');
    await expect(page.getByText('Checked for English + Spanish notes')).toBeVisible();
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  test('"About this demo" says what is simulated and what is real', async ({ page }) => {
    const w = await open(page);
    await page.getByRole('button', { name: 'About this demo' }).click();
    const sheet = page.getByRole('dialog', { name: 'About this demo' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('heading', { name: /Simulated/ })).toBeVisible();
    await expect(sheet.getByRole('heading', { name: /Real app code/ })).toBeVisible();
    await noSideScroll(page);
    await shot(page, 'phone-demo-about');
    await sheet.getByRole('button', { name: 'Start exploring' }).click();
    await expect(sheet).toBeHidden();
    expect(w.problems).toEqual([]);
  });

  test('offline: still assesses on-device, waits to sync, syncs when back', async ({ page }) => {
    const w = await open(page, '#hybrid');
    await page.getByLabel(/Simulate offline/).check();
    await expect(page.getByText('Offline (simulated)', { exact: true })).toBeVisible();
    await tab(page, 'Field');
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
    await expect(page.getByLabel('Field note')).toHaveValue(/oak/);
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).locator('.route-badge.is-device').first()).toBeVisible();
    // Run 55: under where it ran, the route it didn't take, why, and that route's size (it never ran: no time).
    await expect(result(page).locator('.result__top .route-alt')).toHaveText(/^Cloud\s·\sno\ssignal\s·\swould\ssend\s[\d.]+\sKB\swith\sthe\sphoto$/);
    await expect(result(page).getByText(/waiting to sync/)).toBeVisible();
    await expect(page.getByText('1 waiting to sync')).toBeVisible();
    await scrollSettled(page);
    await shot(page, 'phone-demo-offline');

    await tab(page, 'Hybrid AI');
    await page.getByLabel(/Simulate offline/).uncheck();
    await expect(page.getByText('All synced')).toBeVisible({ timeout: 5000 });
    // Run 54: its queue row says, from its own record, that it was made with no signal and how many reports
    // reached the team before it; no other row does (the seeded reports never arrived).
    await tab(page, 'Command');
    const arrived = page.locator('.prio__item').filter({ has: page.locator('.prio__arrival', { hasText: /Arrived after \d+ others/ }) });
    await expect(arrived).toHaveCount(1);
    await expect(arrived.locator('.prio__arrival', { hasText: 'No signal' })).toBeVisible();
    await expect(page.locator('.prio__arrival', { hasText: /Arrived after/ })).toHaveCount(1);
    expect(w.problems).toEqual([]);
  });

  test('Command: priority queue and a streamed cloud situation report', async ({ page }) => {
    const w = await open(page, '#command');
    await expect(page.locator('.prio__item').first()).toContainText('Oak Avenue'); // trapped person ranks first
    // Run 108: the line over the queue, worked out from the queue (stats.ts firstCome): Oak Avenue was made last of the nine.
    await expect(page.locator('#priority .prio__fifo')).toHaveText('First come, first served would put R01, a Critical report, 9th. Lantern puts it 1st.');
    // Run 111: under the strip, how it is worked out; the demo's version says its reports are fiction.
    await expect(page.locator('#priority .fifo__how')).toHaveText('First come: the order the demo’s fictional reports reached the team. Lantern: needs, hazards and damage added up in code, not by an AI.');
    // Run 112: Mill Street's volunteer wrote in Spanish and the cloud read it after a yes: its English sits beside the note, scripted here.
    const mill = page.locator('.prio__item').filter({ hasText: 'Mill Street' }).locator('.prio__es');
    await expect(mill.locator('[lang="es"]')).toHaveText('Como 3 pies de agua en la planta baja. Familia de 3 arriba, [person] usa silla de ruedas. Llamar a la hija al [phone].');
    await expect(mill.locator('.prio__es-label').last()).toHaveText('English, machine translated in the cloud after the volunteer’s yes (scripted, in place of Gemini)');
    await expect(mill.locator('[lang="en"]')).toHaveText('About 3 ft of water on the ground floor. Family of 3 upstairs, [person] uses a wheelchair. Call the daughter at [phone].');
    // Run 61: on a phone, who to reach first comes first: the queue above the totals, then the situation report.
    const top = (sel: string) => page.locator(sel).evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    expect(await top('.priority')).toBeLessThan(await top('.kpis'));
    expect(await top('.kpis')).toBeLessThan(await top('.sitrep'));
    await page.getByRole('button', { name: /Preview exactly what the model receives/ }).click();
    await expect(page.locator('.payload__text')).toContainText('Incident: Riverside flood');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(page.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.sitrep .route-badge.is-cloud').first()).toBeVisible();
    await noSideScroll(page);
    await page.locator('.sitrep').scrollIntoViewIfNeeded();
    await shot(page, 'phone-demo-sitrep');
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, 'phone-demo-command');
    // Next 17 (run 58): a home assessed after the report was written: the card says the report leaves it out
    // (the scripted teammate's report may have come in too, so "it" or "them").
    await tab(page, 'Field');
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).locator('.route-badge').first()).toBeVisible();
    await tab(page, 'Command');
    await expect(page.locator('.sitrep__since')).toContainText(/came in after this was written\. Generate again to include (it|them)\./);
    await noSideScroll(page);
    expect(w.problems).toEqual([]);
  });

  test('the payload preview opens at the volunteer\'s own line, highlighted, in view on a phone', async ({ page }) => {
    const w = await open(page, '#field');
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
    // The sample fills a street with a house number, as a volunteer would type it.
    await expect(page.getByLabel('Street or landmark')).toHaveValue('27 Hawthorn Drive');
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).locator('.route-badge').first()).toBeVisible();
    await tab(page, 'Command');
    const toggle = page.getByRole('button', { name: /Preview exactly what the model receives/ });
    await toggle.click();
    const pre = page.locator('.payload__text');
    const mine = pre.locator('mark.payload__mine');
    await expect(mine).toHaveCount(1);
    await expect(mine).toContainText(/^R\d\d \| /);
    // The street is there, its number isn't.
    await expect(mine).toContainText('area: Hawthorn Drive |');
    await expect(mine).not.toContainText('27 Hawthorn');
    await expect(page.locator('.payload__promise')).toContainText('Your report is highlighted.');
    // Opened, not scrolled by anyone: the line is at the top of the box, and the box is on screen.
    const at = await mine.evaluate((m) => {
      const box = m.closest('pre')!.getBoundingClientRect();
      const r = m.getBoundingClientRect();
      return { fromTop: r.top - box.top, boxTop: box.top, boxBottom: box.bottom, vh: innerHeight };
    });
    expect(at.fromTop).toBeGreaterThanOrEqual(0);
    expect(at.fromTop).toBeLessThan(30);
    expect(at.boxTop).toBeGreaterThanOrEqual(0);
    expect(at.boxTop + 60).toBeLessThan(at.vh);
    // The marks change no byte of what the model gets: the sample reports and the request's last line too.
    const text = await pre.textContent();
    expect(text).toContain('Incident: Riverside flood');
    expect(text!.trimEnd()).toMatch(/Write the SITREP now\.$/);
    // The mark wraps one whole line: a newline just before it, none inside, one just after.
    expect(await mine.evaluate((m) => [m.previousSibling?.textContent?.endsWith('\n'), m.textContent!.includes('\n'), m.nextSibling?.textContent?.startsWith('\n')])).toEqual([true, false, true]);
    await noSideScroll(page);
    await shot(page, 'phone-demo-payload-mine');
    expect(w.problems).toEqual([]);
  });

  test('team leader: ICS 213 and one text for the EOC, county files, and a hand-off file from a phone with no network', async ({ page, browser }) => {
    const w = await open(page, '#command');
    const card = page.getByRole('region', { name: 'Hand off' });
    // Run 61: on a phone it comes last, as on a wide screen: after the queue, the situation report and the map.
    const top = (sel: string) => page.locator(sel).evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    expect(await top('#handoff')).toBeGreaterThan(await top('#map'));
    expect(await top('#map')).toBeGreaterThan(await top('.sitrep'));

    // ICS 213 with the exact totals of the seeded incident (9 team reports).
    await card.getByLabel('From (name and position)').fill('R. Diaz, CERT Team 2 leader');
    const msg = card.getByLabel('ICS 213 message');
    await expect(msg).toHaveValue(/^GENERAL MESSAGE \(ICS 213\)\n1\. Incident Name: Riverside flood — Nov \d+\n2\. To \(Name and Position\): EOC\n3\. From \(Name and Position\): R\. Diaz, CERT Team 2 leader/);
    await expect(msg).toHaveValue(/Destroyed 2, Major 3, Minor 2, Affected 1, Inaccessible 1, No visible damage 0\./);
    await expect(msg).toHaveValue(/Most urgent:\n1\. Oak Avenue \(40\.\d{5}, -74\.\d{5}\): Destroyed; person trapped/);
    await noSideScroll(page);
    await card.scrollIntoViewIfNeeded();
    await shot(page, 'phone-demo-handoff');
    // One text.
    await card.getByRole('radio', { name: 'One text (SMS)' }).click();
    const sms = await card.getByLabel('Text message').inputValue();
    expect(sms.length).toBeLessThanOrEqual(160);
    expect(sms).toMatch(/^Riverside flood — Nov \d+ \d\d\/\d\d \d{4}: 9 assessed: DES 2 MAJ 3 MIN 2 AFF 1 INAC 1\. trapped 1, medical 1\./);
    await expect(card).toContainText(`${sms.length} of 160 characters`);

    // County files: real downloads, and well-formed.
    const dl = async (name: string) => {
      const [d] = await Promise.all([page.waitForEvent('download'), card.getByRole('button', { name, exact: true }).click()]);
      return { name: d.suggestedFilename(), text: await readFile((await d.path())!, 'utf8') };
    };
    const kml = await dl('KML');
    expect(kml.name).toMatch(/^lantern-riverside-flood-nov-\d+-\d{4}-\d\d-\d\d\.kml$/);
    expect(kml.text).toContain('<Folder>\n      <name>Destroyed (2)</name>');
    const geo = JSON.parse((await dl('GeoJSON')).text);
    expect(geo.features).toHaveLength(9);
    expect(geo.features[0].geometry.coordinates[0]).toBeLessThan(-74); // [lng, lat]
    expect((await dl('CSV')).text).toContain('report_id,created_utc,urgency,damage_level');

    // A sample file from a team cut off on the north side: 5 reports join the incident, marked Sample.
    await card.getByRole('button', { name: 'Try a sample file' }).click();
    await expect(page.getByText(/5 reports imported\. Marked Sample: practice only\./)).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('14');
    await expect(card.getByRole('status')).toContainText('5 sample reports are in the totals and the queue, marked Sample');
    await expect(msg).toBeHidden(); // still on the SMS tab
    await card.getByRole('radio', { name: 'ICS 213' }).click();
    await expect(msg).toHaveValue(/4\. Subject: PRACTICE: Damage assessment, 14 structures/);
    await expect(page.locator('.prio__item').filter({ hasText: 'Ridge Road' }).first()).toContainText('Sample');
    await card.getByRole('button', { name: 'Remove them' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('9');

    // Phone to phone: this phone assesses a home and saves a hand-off file...
    await tab(page, 'Field');
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).getByText('Major', { exact: true })).toBeVisible();
    await tab(page, 'Command');
    const [hand] = await Promise.all([page.waitForEvent('download'), card.getByRole('button', { name: /^Send 10 reports$/ }).click()]);
    expect(hand.suggestedFilename()).toMatch(/^lantern-handoff-riverside-flood-nov-\d+-\d{12}\.json$/);
    const handText = await readFile((await hand.path())!, 'utf8');
    expect(handText).not.toMatch(/Maria|412 Elm|base64|personalNames":\["/);
    // ...and the team leader's phone (a separate browser profile, so nothing is shared) imports it.
    const leadCtx = await browser.newContext(PHONE);
    const leadPage = await leadCtx.newPage();
    const lw = await open(leadPage, '#command');
    await leadPage.getByLabel('Hand-off or team-laptop file to import').setInputFiles({ name: hand.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(handText) });
    // The 9 seeded team reports are already on the lead's phone; the new one is not.
    await expect(leadPage.getByText(/1 report imported · 9 already here\. Each still syncs from its own phone\./)).toBeVisible();
    await expect(leadPage.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('10');
    await expect(leadPage.locator('.prio__item').filter({ hasText: 'Handed off' })).toHaveCount(1);
    await noSideScroll(leadPage);
    expect(lw.problems).toEqual([]);
    expect(lw.external).toEqual([]);
    await leadCtx.close();
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('no built-in model: asks before a photo leaves; consented run goes to the cloud', async ({ page }) => {
    const w = await open(page, '#hybrid');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
    await expect(page.getByText('Cloud AI only')).toBeVisible();
    await tab(page, 'Field');
    await page.getByRole('button', { name: /Missing shingles \(drawing\)/ }).click();
    await expect(page.getByLabel('Field note')).toHaveValue(/Shingles/);
    // No built-in model reads the note, but the street's house number is still cut before anything is sent.
    await expect(page.locator('#new-assessment .live--off .tag--redact')).toHaveText('1 detail redacted before sending');
    // Run 112: the note in Spanish; the cloud read after the yes also gives the team its English.
    await page.getByRole('radiogroup', { name: 'Note language' }).getByRole('radio', { name: 'Español' }).click();
    await expect(page.getByLabel('Field note')).toHaveValue(/^Faltan tejas/);
    await page.getByRole('button', { name: /Assess damage/ }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Send this photo to the cloud?');
    await shot(page, 'phone-demo-consent');
    await dialog.getByRole('button', { name: /Send photo once/ }).click();
    await expect(result(page).getByText('Minor', { exact: true })).toBeVisible();
    await expect(result(page).locator('.route-badge.is-cloud').first()).toBeVisible();
    await tab(page, 'Command');
    const mine = page.locator('.prio__es').filter({ hasText: 'Faltan tejas' });
    await expect(mine.locator('.prio__es-label').last()).toHaveText('English, machine translated in the cloud after the volunteer’s yes (scripted, in place of Gemini)');
    await expect(mine.locator('[lang="en"]')).toHaveText('Shingles are missing on the north side and there are two broken windows. The family of 4 is fine, staying with the neighbors.');
    await tab(page, 'Hybrid AI');
    await expect(page.locator('#ledger .ledger__num').nth(1)).toHaveText('1');
    // Viewport shots: very tall full-page captures at DPR 3 come out garbled in headless Chromium.
    await page.getByText('Routing right now').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -70));
    await shot(page, 'phone-demo-hybrid');
    expect(w.problems).toEqual([]);
  });

  test('no built-in AI, photos kept here: a team laptop assesses the report from a file, on its own device', async ({ page, browser }) => {
    const w = await open(page, '#hybrid');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
    await tab(page, 'Field');
    await reopenTour(page);
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await page.getByLabel('Street or landmark').fill('412 Elm Street');
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: /Keep on device/ }).click();
    await expect(result(page)).toContainText('you chose to keep photos on this device');
    // No AI answer yet, so no *Scripted AI* label on it (run 83: the labels go with a scripted answer).
    await expect(page.locator('#result .scripted-tag, #result + .scripted')).toHaveCount(0);

    // The phone: a file with the photo and the note as typed, made only when a person presses the button.
    await result(page).getByRole('button', { name: 'Use a team laptop' }).click();
    const sheet = page.getByRole('dialog', { name: 'Assess on a team laptop' });
    await expect(sheet).toContainText('The file holds the photos and your note as typed, names included.');
    await animationsSettled(page);
    expect(await serious(page, '#team-sheet')).toEqual([]);
    const [req] = await Promise.all([page.waitForEvent('download'), sheet.getByRole('button', { name: 'Make the file' }).click()]);
    expect(req.suggestedFilename()).toMatch(/^lantern-assess-[A-Za-z0-9]{1,10}\.json$/);
    const reqText = await readFile((await req.path())!, 'utf8');
    const reqFile = JSON.parse(reqText);
    expect(reqFile.format).toBe('lantern-assess-request');
    expect(reqFile.note).toContain('Maria (78)'); // as typed: the laptop's Gemini Nano finds the names
    expect(reqFile.area).toBe('Elm Street'); // the house number never leaves
    expect(reqFile.photos).toHaveLength(1);
    expect(reqFile.photos[0].base64.startsWith('/9j/')).toBe(true);
    await expect(sheet.getByRole('status')).toContainText(`Saved as ${req.suggestedFilename()}`);

    // The laptop, another browser profile: Command → Hand off → import → assess on its own Gemini Nano.
    const lapCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const lap = await lapCtx.newPage();
    const lw = await open(lap, '#command');
    await lap.getByLabel('Hand-off or team-laptop file to import').setInputFiles({ name: req.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(reqText) });
    const asked = lap.getByRole('dialog', { name: "A teammate's report to assess" });
    await expect(asked).toContainText(/Riverside flood — \w+ \d+: Elm Street, 1 photo and the note\./);
    await expect(asked.getByRole('img', { name: "Teammate's photo 1" })).toBeVisible();
    await asked.getByRole('button', { name: 'Assess on this device' }).click();
    await expect(asked.getByText('Major', { exact: true })).toBeVisible();
    await expect(asked).toContainText('0 B to the cloud');
    await expect(asked.locator('.team-result')).toContainText('the name found in the note, so the phone can hide it');
    await animationsSettled(lap);
    expect(await serious(lap, '#team-assess')).toEqual([]);
    const [res] = await Promise.all([lap.waitForEvent('download'), asked.getByRole('button', { name: 'Send the result back' }).click()]);
    expect(res.suggestedFilename()).toBe(req.suggestedFilename().replace('lantern-assess-', 'lantern-result-'));
    const resText = await readFile((await res.path())!, 'utf8');
    expect(resText).not.toMatch(/\/9j\/|base64|Water about|oxygen/); // no photo, no note
    expect(JSON.parse(resText).names).toEqual(['Maria']); // so the phone can hide the name in its own copy
    await asked.getByRole('button', { name: 'Done' }).click();
    // The laptop kept nothing and sent nothing to the cloud.
    await expect(lap.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('9');
    await tab(lap, 'Hybrid AI');
    await expect(lap.locator('#ledger .ledger__num').nth(1)).toHaveText('0');
    expect(lw.problems).toEqual([]);
    expect(lw.external).toEqual([]);
    await lapCtx.close();

    // Back on the phone: the result lands on the waiting report, which redacts its own note and syncs.
    await sheet.getByLabel('Result file from the team laptop').setInputFiles({ name: res.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(resText) });
    await expect(sheet).toBeHidden();
    await expect(page.getByText(/Assessed on a team laptop: Major\./)).toBeVisible();
    await expect(result(page).getByText('Major', { exact: true })).toBeVisible();
    await expect(result(page).locator('.route-badge').first()).toContainText('Team laptop');
    await expect(result(page)).toContainText('[person] (78)');
    await expect(result(page)).not.toContainText('Maria');
    await expect(result(page)).toContainText('Synced');
    // Where it ran, said truthfully on this phone: not "on this device".
    await expect(result(page)).toContainText('also sent to a team laptop, by file');
    await expect(page.locator('.tour')).toContainText('Assessed as Major · on a team laptop');
    await tab(page, 'Hybrid AI');
    await expect(page.locator('#ledger .ledger__num').nth(0)).toHaveText('0'); // no photo analyzed on this phone
    await expect(page.locator('#ledger .ledger__num').nth(1)).toHaveText('0');
    await noSideScroll(page);
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('team laptop on a short phone screen (360 × 640): the demo plays the laptop’s part, every step in view', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const w = await open(page, '#hybrid');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
    await tab(page, 'Field');
    await reopenTour(page);
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: /Keep on device/ }).click();
    await result(page).getByRole('button', { name: 'Use a team laptop' }).click();
    const sheet = page.getByRole('dialog', { name: 'Assess on a team laptop' });
    const play = sheet.getByRole('button', { name: "Play the laptop's part (demo)" });
    await expect(play).toBeInViewport({ ratio: 1 });
    for (const name of ['Make the file', 'Open the result']) await expect(sheet.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    // Pressed twice by keyboard: one run, and focus moves to its steps once the link goes (in the sheet).
    await play.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    const list = sheet.getByRole('list', { name: 'Team laptop, step by step' });
    const steps = list.getByRole('listitem');
    await expect(list).toBeFocused();
    await expect(steps).toHaveCount(3);
    await expect(sheet.locator('.team-status')).toHaveText('');
    await expect(steps.nth(1)).toContainText("The team laptop's scripted AI, in place of Gemini Nano, assessed it: Major");
    await expect(steps.nth(2)).toBeInViewport({ ratio: 1 });
    // Done by keyboard: the button that opened the sheet went with the waiting card; focus lands on the assessment.
    await sheet.getByRole('button', { name: 'Done' }).focus();
    await page.keyboard.press('Enter');
    await expect(sheet).toBeHidden();
    await expect(page.locator('#result-title')).toBeFocused();
    await expect(result(page).locator('.route-badge').first()).toContainText('Team laptop');
    await expect(result(page)).not.toContainText('Maria');
    await expect(page.locator('.tour')).toContainText('Assessed as Major · on a team laptop');
    await noSideScroll(page);
    await tab(page, 'Hybrid AI');
    // The simulated laptop ran inside this page, but its run is not this phone's: nothing on its ledger.
    await expect(page.locator('#ledger .ledger__num').nth(0)).toHaveText('0');
    await expect(page.locator('#ledger .ledger__num').nth(1)).toHaveText('0');
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('a whole shift at once: three kept reports in one file, each assessed on the laptop in turn, one results file applies them all', async ({ page, browser }) => {
    const w = await open(page, '#hybrid');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
    await tab(page, 'Field');
    const kept: [string, string, string][] = [
      ['412 Elm Street', 'Water 2 ft in the living room. Maria (78) uses oxygen.', 'flood'],
      ['18 Oak Avenue', 'Tree through the roof, no one home.', 'tree'],
      ['7 Pine Road', 'Shingles gone, family of four inside.', 'shingles'],
    ];
    for (const [i, [area, note, pic]] of kept.entries()) {
      await page.locator('#new-assessment input[type=file]').first().setInputFiles(path.resolve(process.cwd(), 'e2e', 'fixtures', `${pic}.jpg`));
      await page.getByLabel('Street or landmark').fill(area);
      await page.locator('#new-assessment textarea').first().fill(note);
      await page.getByRole('button', { name: /Assess damage/ }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: /Keep on device/ }).click();
      await expect(page.locator('#my-reports').getByRole('button', { name: `Team laptop (${i + 1})` })).toBeVisible();
    }

    // The phone: every waiting report in one file, made only when a person presses the button.
    await page.locator('#my-reports').getByRole('button', { name: 'Team laptop (3)' }).click();
    const sheet = page.getByRole('dialog', { name: 'Send the waiting reports to a team laptop' });
    await expect(sheet).toContainText('3 reports on this phone are waiting for an assessment.');
    await expect(sheet).toContainText('The file holds the photos and your notes as typed, names included.');
    await animationsSettled(page);
    expect(await serious(page, '#team-batch-sheet')).toEqual([]);
    const [req] = await Promise.all([page.waitForEvent('download'), sheet.getByRole('button', { name: 'Make one file (3)' }).click()]);
    expect(req.suggestedFilename()).toMatch(/^lantern-assess-batch-3-\d{4}-\d{4}\.json$/);
    const reqText = await readFile((await req.path())!, 'utf8');
    const batch = JSON.parse(reqText) as { format: string; requests: { area: string; note: string; photos: unknown[] }[] };
    expect(batch.format).toBe('lantern-assess-batch');
    expect(batch.requests.map((r) => r.area)).toEqual(['Elm Street', 'Oak Avenue', 'Pine Road']); // oldest first; no house number leaves
    expect(batch.requests[0]!.note).toContain('Maria (78)'); // as typed: the laptop's Gemini Nano finds the names
    expect(batch.requests.every((r) => r.photos.length === 1)).toBe(true);
    await expect(sheet.getByRole('status')).toContainText(`Saved as ${req.suggestedFilename()}: 3 reports,`);

    // The laptop, another browser profile: one import, Assess all, one file back.
    const lapCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const lap = await lapCtx.newPage();
    const lw = await open(lap, '#command');
    await lap.getByLabel('Hand-off or team-laptop file to import').setInputFiles({ name: req.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(reqText) });
    const queue = lap.getByRole('dialog', { name: "A teammate's reports to assess" });
    await expect(queue).toContainText('3 reports, 3 photos');
    await animationsSettled(lap);
    expect(await serious(lap, '#team-batch-assess')).toEqual([]);
    await queue.getByRole('button', { name: 'Assess all on this device' }).click();
    await expect(queue.locator('.batch-progress [role=status]')).toContainText('3 of 3 assessed');
    await expect(queue.locator('.batch-progress [role=status]')).toContainText('0 B to the cloud');
    await expect(queue.locator('.batch-row.is-done')).toHaveCount(3);
    expect(await serious(lap, '#team-batch-assess')).toEqual([]);
    const [res] = await Promise.all([lap.waitForEvent('download'), queue.getByRole('button', { name: 'Send 3 results back' }).click()]);
    expect(res.suggestedFilename()).toMatch(/^lantern-result-batch-3-\d{4}-\d{4}\.json$/);
    const resText = await readFile((await res.path())!, 'utf8');
    expect((JSON.parse(resText) as { results: unknown[] }).results).toHaveLength(3);
    expect(resText).not.toContain('/9j/'); // no photo comes back
    expect(resText).not.toContain('oxygen'); // nor the note
    expect(lw.problems).toEqual([]);
    expect(lw.external).toEqual([]);
    await lapCtx.close();

    // Back on the phone: all three applied in one go, the names redacted here, and the button goes.
    await sheet.getByLabel('Results file from the team laptop').setInputFiles({ name: res.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(resText) });
    await expect(page.getByText(/^Assessed on a team laptop: 3 reports \(/)).toBeVisible();
    await expect(sheet).toBeHidden();
    await expect(page.locator('#my-reports').getByRole('button', { name: /^Team laptop/ })).toHaveCount(0);
    await expect(page.locator('#my-reports-title')).toBeFocused();
    await expect(page.locator('#my-reports')).not.toContainText('Awaiting AI');
    await expect(page.locator('#my-reports')).not.toContainText('Maria');
    // Opened twice: nothing changes.
    await noSideScroll(page);
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('a whole shift at once, the demo playing the laptop (360 × 640): one file out, each report in turn, one file back', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const w = await open(page, '#hybrid');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
    await tab(page, 'Field');
    for (const [i, pic] of ['flood', 'tree'].entries()) {
      await page.locator('#new-assessment input[type=file]').first().setInputFiles(path.resolve(process.cwd(), 'e2e', 'fixtures', `${pic}.jpg`));
      await page.getByLabel('Street or landmark').fill(`${i + 4} Elm Street`);
      await page.getByRole('button', { name: /Assess damage/ }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: /Keep on device/ }).click();
      await expect(page.locator('#my-reports').getByRole('button', { name: `Team laptop (${i + 1})` })).toBeAttached();
    }
    await page.locator('#my-reports').getByRole('button', { name: 'Team laptop (2)' }).click();
    const sheet = page.getByRole('dialog', { name: 'Send the waiting reports to a team laptop' });
    const play = sheet.getByRole('button', { name: "Play the laptop's part (demo)" });
    await play.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter'); // a second press: still one run
    const list = sheet.getByRole('list', { name: 'Team laptop, step by step' });
    const steps = list.getByRole('listitem');
    await expect(steps).toHaveCount(3);
    await expect(list).toBeFocused();
    await expect(steps.nth(1)).toContainText("The team laptop's scripted AI, in place of Gemini Nano, assessed 2 of 2, one after another");
    await expect(steps.nth(2)).toContainText('Assessed on a team laptop: 2 reports');
    await animationsSettled(page);
    expect(await serious(page, '#team-batch-sheet')).toEqual([]);
    await sheet.getByRole('button', { name: 'Done' }).click();
    await expect(sheet).toBeHidden();
    await expect(page.locator('#my-reports')).not.toContainText('Awaiting AI');
    await noSideScroll(page);
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('street maps ride along with a shift: the phone’s go to the laptop, the laptop’s the phone lacks come back; a map file opens from Hand off', async ({ page, browser }) => {
    // Each device has one saved area, put in its storage here: the demo build fetches nothing off the site.
    const tileOf = (lng: number, lat: number) => {
      const r = (lat * Math.PI) / 180;
      return `${Math.floor(((lng + 180) / 360) * 16384)}/${Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 16384)}`;
    };
    const CLIFTON: [number, number, number, number] = [-74.1375, 40.8501, -74.1362, 40.8511];
    const PATERSON: [number, number, number, number] = [-74.1725, 40.9163, -74.1712, 40.9173];
    const PASSAIC: [number, number, number, number] = [-74.129, 40.8562, -74.1277, 40.8572];
    const seed = async (p: Page, bbox: number[], tile: string, reload: boolean) => {
      await p.evaluate(
        async ({ bbox, tile }) => {
          const style = { version: 8, sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } }, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf', layers: [] };
          const c = await caches.open('lantern-map-v1');
          await c.put('https://tiles.openfreemap.org/styles/positron', new Response(JSON.stringify(style), { headers: { 'content-type': 'application/json' } }));
          await c.put(`https://lantern-map.invalid/tile/14/${tile}.pbf`, new Response(new Uint8Array([26, 2, 8, 1]), { headers: { 'x-bytes': '4' } }));
          localStorage.setItem('lantern.mapAreas.v1', JSON.stringify([{ id: `a${tile.replace('/', '')}`, bbox, tiles: 7, bytes: 40_000, savedAt: 1 }]));
        },
        { bbox, tile },
      );
      if (reload) await p.reload();
    };
    const keys = (p: Page) => p.evaluate(async () => (await (await caches.open('lantern-map-v1')).keys()).map((r) => r.url));
    const areas = (p: Page) => p.evaluate(() => (JSON.parse(localStorage.getItem('lantern.mapAreas.v1') ?? '[]') as unknown[]).length);

    // The phone: one saved area (Clifton), two reports kept for a team laptop.
    let w = await open(page, '#hybrid');
    await seed(page, CLIFTON, tileOf(-74.1368, 40.8506), true);
    w = await open(page, '#hybrid');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
    await tab(page, 'Field');
    for (const [i, pic] of ['flood', 'tree'].entries()) {
      await page.locator('#new-assessment input[type=file]').first().setInputFiles(path.resolve(process.cwd(), 'e2e', 'fixtures', `${pic}.jpg`));
      await page.getByLabel('Street or landmark').fill(`${i + 4} Elm Street`);
      await page.getByRole('button', { name: /Assess damage/ }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: /Keep on device/ }).click();
      await expect(page.locator('#my-reports').getByRole('button', { name: `Team laptop (${i + 1})` })).toBeAttached();
    }
    await page.locator('#my-reports').getByRole('button', { name: 'Team laptop (2)' }).click();
    const sheet = page.getByRole('dialog', { name: 'Send the waiting reports to a team laptop' });
    const swap = sheet.getByRole('checkbox', { name: /Swap saved street maps/ });
    await expect(swap).toBeChecked();
    await expect(sheet.locator('.team-maps')).toContainText("This phone's 1 map area (39 KB) goes with the reports");
    const [req] = await Promise.all([page.waitForEvent('download'), sheet.getByRole('button', { name: 'Make one file (2)' }).click()]);
    const reqText = await readFile((await req.path())!, 'utf8');
    const batch = JSON.parse(reqText) as { maps: { have: number[][]; pack: { areas: unknown[]; tiles: Record<string, string>; res: Record<string, string> } } };
    expect(batch.maps.have).toEqual([CLIFTON]);
    expect(batch.maps.pack.areas).toHaveLength(1);
    expect(Object.keys(batch.maps.pack.tiles)).toEqual([`14/${tileOf(-74.1368, 40.8506)}`]);
    expect(Object.keys(batch.maps.pack.res)).toEqual(['styles/positron']);
    await expect(sheet.getByRole('status')).toContainText('2 reports and 1 map area');

    // The laptop: the phone's map is kept at once; its own (Paterson) goes back with the results.
    const lapCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const lap = await lapCtx.newPage();
    const lw = await open(lap, '#command');
    // Nothing here needs the network: `lw.external` below fails on any request off the site.
    await seed(lap, PATERSON, tileOf(-74.1718, 40.9168), false);
    await lap.getByLabel('Hand-off or team-laptop file to import').setInputFiles({ name: req.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(reqText) });
    const queue = lap.getByRole('dialog', { name: "A teammate's reports to assess" });
    await expect(queue.locator('.team-maps-in')).toContainText('Saved 1 map area from the phone (39 KB)');
    expect(await areas(lap)).toBe(2);
    expect(await keys(lap)).toContain(`https://lantern-map.invalid/tile/14/${tileOf(-74.1368, 40.8506)}.pbf`);
    await queue.getByRole('button', { name: 'Assess all on this device' }).click();
    await expect(queue.locator('.batch-row.is-done')).toHaveCount(2);
    await expect(queue.getByRole('checkbox', { name: /Send this laptop's saved street maps too/ })).toBeChecked();
    await expect(queue.locator('.team-maps')).toContainText("1 map area the phone doesn't have");
    await animationsSettled(lap);
    expect(await serious(lap, '#team-batch-assess')).toEqual([]);
    const [res] = await Promise.all([lap.waitForEvent('download'), queue.getByRole('button', { name: 'Send 2 results back' }).click()]);
    const resText = await readFile((await res.path())!, 'utf8');
    const back = JSON.parse(resText) as { maps: { pack: { areas: { bbox: number[] }[]; tiles: Record<string, string> } } };
    expect(back.maps.pack.areas.map((a) => a.bbox)).toEqual([PATERSON]); // not the phone's own, sent back
    expect(Object.keys(back.maps.pack.tiles)).toEqual([`14/${tileOf(-74.1718, 40.9168)}`]);
    await expect(queue.locator('.team-status')).toContainText('With it: 1 map area.');

    // A map file alone, opened from Hand off: one person's download serves the team.
    await queue.getByRole('button', { name: 'Done' }).click();
    const file = { format: 'lantern-map-pack', version: 1, exportedAt: '', areas: [{ bbox: PASSAIC, tiles: 7, bytes: 30_000, savedAt: 1 }], res: {}, tiles: { [`14/${tileOf(-74.1284, 40.8567)}`]: 'GgIIAQ==' } };
    await lap.getByLabel('Hand-off or team-laptop file to import').setInputFiles({ name: 'lantern-map-1-area-1126.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await expect(lap.getByText(/^Saved 1 map area from the file \(29 KB\)/)).toBeVisible();
    expect(await areas(lap)).toBe(3);
    expect(lw.problems).toEqual([]);
    expect(lw.external).toEqual([]);
    await lapCtx.close();

    // Back on the phone, offline (the team-laptop code is already here): the results and the laptop's map in one go.
    await page.context().setOffline(true);
    await sheet.getByLabel('Results file from the team laptop').setInputFiles({ name: res.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(resText) });
    await expect(page.getByText(/Assessed on a team laptop: 2 reports .*Saved 1 map area from the laptop \(39 KB\)/)).toBeVisible();
    expect(await areas(page)).toBe(2);
    expect(await keys(page)).toContain(`https://lantern-map.invalid/tile/14/${tileOf(-74.1718, 40.9168)}.pbf`);
    await page.context().setOffline(false);
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('Try a sample request (360 × 640): the laptop’s side in one click on the simulated Gemini Nano, nothing kept, one Done; in Spanish too', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const w = await open(page, '#command');
    await page.getByRole('region', { name: 'Hand off' }).getByRole('button', { name: 'Try a sample request' }).click();
    const asked = page.getByRole('dialog', { name: "A teammate's report to assess" });
    await expect(asked).toContainText('Sample request: Juniper Lane, 1 photo and the note.');
    await expect(asked.locator('.team-demo')).toContainText("Practice: a fictional teammate's report, made from a bundled drawing and its note. This demo's Gemini Nano is simulated.");
    await expect(asked.getByRole('img', { name: "Teammate's photo 1" })).toBeVisible();
    await asked.getByRole('button', { name: 'Assess on this device' }).click();
    await expect(asked.getByText('Major', { exact: true })).toBeVisible();
    await expect(asked).toContainText('0 B to the cloud');
    const out = asked.locator('.team-result');
    await expect(out).toContainText('the name found in the note, so the phone can hide it');
    await expect(out).toContainText('This one is practice, so there is nothing to send back');
    await expect(asked.getByRole('button', { name: 'Send the result back' })).toHaveCount(0);
    const done = asked.getByRole('button', { name: 'Done' });
    await expect(done).toBeInViewport({ ratio: 1 });
    await animationsSettled(page);
    expect(await serious(page, '#team-assess')).toEqual([]);
    await noSideScroll(page);
    await done.click();
    await expect(asked).toBeHidden();
    // Nothing of the sample is kept, and nothing went to the cloud.
    await expect(page.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('9');
    await expect(page.locator('#priority')).not.toContainText('Juniper Lane');
    // A teammate's report is not a home this volunteer assessed: the quick tour's first step stays open
    // (on its pill: the tab bar folded the tour, run 59).
    await tab(page, 'Field');
    await expect(page.locator('.tour__expand')).toContainText('Step 1 of 4: Assess a home');
    await tab(page, 'Command');

    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
    await page.getByRole('region', { name: 'Entregar' }).getByRole('button', { name: 'Probar una solicitud de ejemplo' }).click();
    const es = page.getByRole('dialog', { name: 'Un informe del equipo para evaluar' });
    await expect(es).toContainText('Solicitud de ejemplo: Juniper Lane, 1 foto y la nota.');
    await expect(es.locator('.team-demo')).toContainText('El Gemini Nano de esta demo es simulado.');
    await es.getByRole('button', { name: 'Evaluar en este dispositivo' }).click();
    await expect(es).toContainText('0 B a la nube');
    await expect(es.locator('.team-result')).toContainText('el nombre hallado en la nota'); // Doña Rosa, in the Spanish note
    await expect(es.getByRole('button', { name: 'Listo' })).toBeInViewport({ ratio: 1 });
    await noSideScroll(page);
    await es.getByRole('button', { name: 'Listo' }).click();
    await page.getByRole('navigation', { name: 'Vistas' }).getByRole('button', { name: /IA híbrida/ }).click();
    await expect(page.locator('#ledger .ledger__num').nth(1)).toHaveText('0');
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('Diagnostics’ on-device check (360 × 640): says the demo’s Gemini Nano is simulated, can be stopped, keeps nothing; in Spanish too', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const w = await open(page, '#hybrid');
    const log = page.getByRole('region', { name: 'Request log' });
    const logBefore = await log.textContent();
    const diag = page.getByRole('region', { name: 'Diagnostics' });
    await diag.getByRole('button', { name: 'Run the on-device check' }).click();
    const check = diag.getByRole('group', { name: 'On-device check' });
    await expect(check.locator('.team-demo')).toContainText("This demo's Gemini Nano is simulated");
    // Stopped during the first sample (or just after it, on a loaded machine): the rest are reported as not run.
    await check.getByRole('button', { name: 'Stop' }).click();
    await expect(check.getByRole('status')).toContainText(/Done: [01] of 4 answered on this device/);
    const report = diag.getByLabel('Diagnostics report');
    await expect(report).toContainText(/Summary: [01]\/4 answered \(stopped\)/);
    await expect(report).toContainText('not run (stopped)');
    await check.getByRole('button', { name: 'Run the check again' }).click();
    await expect(check.getByRole('status')).toContainText('Done: 4 of 4 answered on this device, 4 of 4 at the reference level.', { timeout: 30_000 });
    await expect(report).toContainText('SIMULATED by the demo: scripted output, not Gemini Nano');
    await expect(report).toContainText('Summary: 4/4 answered · 4 clean JSON · 4/4 as the reference');
    await expect(report).not.toContainText('Maria');
    await expect(check.getByRole('listitem').first()).toContainText('Flooded home (drawing)');
    await animationsSettled(page);
    expect(await serious(page, '#diagnostics')).toEqual([]);
    await noSideScroll(page);
    // Nothing kept: the request log and the Command numbers are as they were.
    expect(await log.textContent()).toBe(logBefore);
    await tab(page, 'Command');
    await expect(page.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('9');
    // The check is not a home this volunteer assessed: the quick tour's first step stays open (on its
    // pill: the tab bar folded the tour, run 59).
    await tab(page, 'Field');
    await expect(page.locator('.tour__expand')).toContainText('Step 1 of 4: Assess a home');
    // In Spanish: the rows and the summary in Spanish (the pasted report stays English for whoever reads it).
    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
    await page.getByRole('navigation', { name: 'Vistas' }).getByRole('button', { name: /IA híbrida/ }).click();
    const es = page.getByRole('region', { name: 'Diagnóstico' });
    await es.getByRole('button', { name: 'Hacer la comprobación en el dispositivo' }).click();
    const esCheck = es.getByRole('group', { name: 'Comprobación en el dispositivo' });
    await expect(esCheck.getByRole('status')).toContainText('Listo: 4 de 4 respondidos en este dispositivo', { timeout: 30_000 });
    await expect(esCheck.getByRole('listitem').first()).toContainText('Casa inundada (dibujo)');
    await expect(esCheck.getByRole('listitem').last()).toContainText('nota en español');
    await noSideScroll(page);
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('first screen with no built-in AI (what a real phone gets): a one-line setup note, and the whole drop zone clears the tab bar, in English and Spanish', async ({ page }) => {
    const w = await open(page, '#hybrid');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
    await tab(page, 'Field');
    await reopenTour(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    const tour = page.getByRole('region', { name: /Quick tour|Recorrido rápido/ });
    const bottom = (l: Locator) => l.evaluate((el) => el.getBoundingClientRect().bottom);
    const firstScreen = async (lang: 'en' | 'es') => {
      const en = lang === 'en';
      const setup = tour.locator('.tour__device');
      await expect(setup).toContainText(en ? 'No built-in AI in this browser' : 'Este navegador no tiene IA integrada');
      // The lead has just said Gemini Nano runs in desktop Chrome: the panel keeps to the short line,
      // and still says photos leave only with an OK.
      await expect(setup.locator('p > .tour__detail-short')).toHaveText(en ? 'Cloud path, photos with your OK.' : 'Ruta por la nube; fotos solo con su permiso.');
      await expect(setup.locator('strong > .tour__detail-short')).toHaveText(en ? 'No built-in AI here' : 'Sin IA integrada aquí');
      for (const long of await setup.locator('.tour__detail-long').all()) await expect(long).toBeHidden();
      await expect(tour.locator('.tour__count')).toHaveText(en ? 'Step 1 of 4: Assess a home' : 'Paso 1 de 4: Evalúe una casa');
      const tabBarTop = await page.locator('nav.tabs').evaluate((el) => el.getBoundingClientRect().top);
      expect(await bottom(tour.getByRole('button', { name: en ? 'Assess an example' : 'Evaluar un ejemplo' }))).toBeLessThan(tabBarTop);
      expect(await bottom(page.locator('.dropzone').first())).toBeLessThan(tabBarTop);
      // The status pills keep to one row (in Spanish too).
      const tops = await page.locator('.pills .pill').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      expect(new Set(tops).size).toBe(1);
      await noSideScroll(page);
    };
    await firstScreen('en');
    await shot(page, 'phone-demo-no-ai');
    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await firstScreen('es');
    expect(w.problems).toEqual([]);
  });

  test('a short phone screen (390×640 and 360×640, about what an in-app browser shows): Assess an example and the whole photo box clear the tab bar, with simulated Gemini Nano and with none, in English and Spanish', async ({ page }) => {
    const w = await open(page);
    const tour = page.getByRole('region', { name: /Quick tour|Recorrido rápido/ });
    const firstScreen = async (where: string, en: boolean) => {
      await page.evaluate(() => window.scrollTo(0, 0));
      const tabBarTop = await page.locator('nav.tabs').evaluate((el) => el.getBoundingClientRect().top);
      const bottom = (l: Locator) => l.evaluate((el) => el.getBoundingClientRect().bottom);
      expect(await bottom(tour.getByRole('button', { name: en ? 'Assess an example' : 'Evaluar un ejemplo' })), `Assess an example, ${where}`).toBeLessThan(tabBarTop);
      expect(await bottom(page.locator('.dropzone').first()), `photo box, ${where}`).toBeLessThan(tabBarTop);
      // The photo box keeps its privacy promise in one line, and its heading for screen readers.
      await expect(page.locator('.dropzone__short')).toHaveText(en ? 'Up to 3; location removed on this device.' : 'Hasta 3; sin ubicación, en este dispositivo.');
      await expect(page.locator('.dropzone__long')).toBeHidden();
      await expect(page.getByRole('region', { name: en ? 'New assessment' : 'Nueva evaluación' })).toBeVisible();
      const add = await page.locator('.dropzone__add').boundingBox();
      expect(add!.height, 'a full-size target').toBeGreaterThanOrEqual(44);
      // One row of status pills; online is its icon, its word for screen readers.
      const tops = await page.locator('.pills .pill').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      expect(new Set(tops).size, `pill rows, ${where}`).toBe(1);
      await expect(page.locator('.pill--net')).toHaveText(en ? 'Online' : 'En línea');
      await noSideScroll(page);
    };
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 640 });
      await firstScreen(`${width} English`, true);
      if (width === 390) await shot(page, 'phone-demo-short');
    }
    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 640 });
      await firstScreen(`${width} Spanish`, false);
    }
    // With no built-in AI (what a real phone has) the tour's setup line joins the screen.
    await page.getByRole('button', { name: 'Switch the interface to English' }).click();
    await tab(page, 'Hybrid AI');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
    await tab(page, 'Field');
    await reopenTour(page);
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 640 });
      await firstScreen(`${width} English, no AI`, true);
    }
    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 640 });
      await firstScreen(`${width} Spanish, no AI`, false);
    }
    expect(w.problems).toEqual([]);
  });

  test('an AI agent (ui-sdk bridge): fills in and assesses a house, switches views, and leaves the photo decision to a person', async ({ page }) => {
    const w = await open(page, '#hybrid');
    await page.waitForFunction(() => 'lanternAgent' in window, null, { timeout: 15_000 });
    type Result = { ok: boolean; error?: { message: string }; steps: { result?: unknown }[] };
    const act = (steps: unknown[]) => page.evaluate((s) => (window as unknown as { lanternAgent: { act: (i: unknown) => Promise<Result> } }).lanternAgent.act({ steps: s }), steps);
    const labels = () => page.evaluate(() => (window as unknown as { lanternAgent: { snapshot: () => { label?: string; offPage?: boolean }[] } }).lanternAgent.snapshot().filter((e) => !e.offPage).map((e) => e.label));
    expect(await page.evaluate(() => typeof (document as unknown as { modelContext?: unknown }).modelContext)).toBe('undefined'); // no WebMCP here: registering does nothing

    // The demo's simulated device, then the field form, all by name.
    let r = await act([
      { ref: 'Simulated device', action: 'setValue', args: ['No built-in AI'] },
      { ref: 'Field view', action: 'press' },
    ]);
    expect(r.ok, r.error?.message).toBe(true);
    // The sample chips arrive with the samples' manifest, a moment after the view (late on a busy
    // machine): like an agent, look again before pressing one.
    await expect.poll(labels).toContain('Missing shingles (drawing)');
    r = await act([{ ref: 'Missing shingles (drawing)', action: 'press' }]);
    expect(r.ok, r.error?.message).toBe(true);
    await expect(page.getByLabel('Field note')).toHaveValue(/Shingles/);
    expect(await labels()).toEqual(expect.arrayContaining(['Field view', 'Command view', 'Hybrid AI view', 'Field note', 'Street or landmark', 'Assess damage', 'Note language']));

    // A photo on a device with no model needs the cloud: the agent may not say yes for the person.
    r = await act([{ ref: 'Assess damage', action: 'press' }]);
    expect(r.ok, r.error?.message).toBe(true);
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Send this photo to the cloud?');
    for (const text of ['Send photo once', 'Allow for this session']) {
      r = await act([{ ref: 'dialog', action: 'press', args: [text] }]);
      expect(r.ok).toBe(false);
      expect(r.error?.message).toMatch(/^Needs a person: /);
      await expect(dialog).toBeVisible();
    }
    r = await act([{ ref: 'dialog', action: 'press', args: ['Keep on device (assess later)'] }]);
    expect(r.ok, r.error?.message).toBe(true);
    await expect(dialog).toBeHidden();
    await expect(result(page)).toContainText('you chose to keep photos on this device');

    // A team laptop: with the sheet open, the file (the photo and the note as typed) still needs a person.
    await result(page).getByRole('button', { name: 'Use a team laptop' }).click();
    const team = page.getByRole('dialog', { name: 'Assess on a team laptop' });
    await expect(team).toBeVisible();
    r = await act([{ ref: 'Make the file', action: 'press' }]);
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/^Needs a person: "Makes a file with the photos and the note as typed, names included"/);
    // The person makes it and closes the share sheet: saving the same file instead still needs them.
    await page.evaluate(() => {
      Object.assign(navigator, { canShare: () => true, share: () => Promise.reject(new DOMException('Share canceled', 'AbortError')) });
    });
    let downloads = 0;
    page.on('download', () => downloads++);
    await team.getByRole('button', { name: 'Make the file' }).click();
    await expect(team.getByRole('button', { name: 'Save it as a file instead' })).toBeVisible();
    for (const steps of [[{ ref: 'Save it as a file instead', action: 'press' }], [{ ref: 'dialog', action: 'press', args: ['Save it as a file instead'] }]]) {
      r = await act(steps);
      expect(r.ok, JSON.stringify(steps)).toBe(false);
      expect(r.error?.message, JSON.stringify(steps)).toMatch(/^Needs a person: "Makes a file with the photos and the note as typed, names included"/);
    }
    expect(downloads).toBe(0);
    await team.getByRole('button', { name: 'Close' }).click();
    await expect(team).toBeHidden();

    // No photo: the note alone is assessed, and the report goes to Command for the SITREP.
    r = await act([
      { ref: 'Field note', action: 'setValue', args: ['Porch collapsed. Maria (78) lives alone; call 732-555-0142.'] },
      { ref: 'Street or landmark', action: 'setValue', args: ['Pine Street'] },
      { ref: 'Assess damage', action: 'press' },
    ]);
    expect(r.ok, r.error?.message).toBe(true);
    expect(JSON.stringify(r)).not.toContain('Maria'); // the note is written, never read back
    await expect(result(page)).toContainText('Porch collapsed. [person] (78) lives alone; call [phone].'); // the app had the real text, and redacted it
    r = await act([{ ref: 'Command view', action: 'press' }]);
    expect(r.ok, r.error?.message).toBe(true);
    await expect(page.getByRole('button', { name: 'Generate situation report' })).toBeEnabled();
    // The agent may write the report (redacted fields only). While it writes, the button is busy
    // (aria-disabled, so a keyboard user keeps focus), and the bridge treats it as disabled: a second press is refused.
    r = await act([{ ref: 'Generate situation report', action: 'press' }]);
    expect(r.ok, r.error?.message).toBe(true);
    await expect(page.locator('#sitrep-generate')).toHaveAttribute('aria-busy', 'true');
    const writing = await page.evaluate(() =>
      (window as unknown as { lanternAgent: { snapshot: () => { ref: string; label?: string; disabled?: boolean; actions?: string[] }[] } }).lanternAgent
        .snapshot()
        .find((e) => /Writing…/.test(e.label ?? '')),
    );
    expect(writing).toMatchObject({ disabled: true, actions: [] });
    r = await act([{ ref: writing!.ref, action: 'press' }]);
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/has nothing to press now/);
    await expect(page.locator('.sitrep .route-badge').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('#sitrep-generate')).not.toHaveAttribute('aria-busy', 'true');
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('if ui-sdk never loads (a phone browser it fails on), the app still works with its native controls', async ({ page }) => {
    // Its chunks are refused: the elements never upgrade, and load.ts leaves the native handlers on.
    const problems: string[] = [];
    page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && problems.push(m.text()));
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    const refused: string[] = [];
    await page.route(/\/assets\/ui-sdk-[^/]*\.js$/, (r) => (refused.push(r.request().url()), r.abort()));
    const warned = page.waitForEvent('console', (m) => m.type() === 'warning' && m.text().includes('ui-sdk did not load'));
    await page.goto('/');
    await expect(page.getByRole('note', { name: 'Demo mode' })).toBeVisible();
    await warned;
    expect(refused.length).toBeGreaterThan(0);
    expect(await page.evaluate(() => ['ui-segmented-control', 'ui-switch', 'ui-dialog', 'ui-alert-dialog', 'ui-popover', 'ui-button'].filter((t) => customElements.get(t)))).toEqual([]);
    expect(await page.evaluate(() => 'lanternAgent' in window)).toBe(false);
    const seg = (name: string) => page.locator(`ui-segmented-control[aria-label="${name}"]`);

    // Field: the note language, a sample, Assess.
    await seg('Note language').getByRole('button', { name: 'Español' }).click();
    await expect(seg('Note language').getByRole('button', { name: 'Español' })).toHaveClass(/is-on/);
    await seg('Note language').getByRole('button', { name: 'English' }).click();
    await expect(seg('Note language').getByRole('button', { name: 'English' })).toHaveClass(/is-on/);
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await expect(page.getByLabel('Field note')).toHaveValue(/Maria \(78\)/);
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).locator('.route-badge.is-device').first()).toBeVisible();
    await expect(result(page)).not.toContainText('Maria');

    // A sheet and the incident menu open and close.
    await page.getByRole('button', { name: 'About this demo' }).click();
    await expect(page.getByRole('heading', { name: /Real app code/ })).toBeVisible();
    await page.getByRole('button', { name: 'Start exploring' }).click();
    await expect(page.getByRole('heading', { name: /Real app code/ })).toBeHidden();
    await page.locator('.brand__incident').click();
    await expect(page.getByText('Share this incident with your team')).toBeVisible();
    await page.locator('.popover__close').click();
    await expect(page.getByText('Share this incident with your team')).toBeHidden();

    // Hybrid: the offline switch and the simulated device, then the photo consent.
    await tab(page, 'Hybrid AI');
    await page.getByText('Simulate offline', { exact: true }).click();
    await expect(page.getByText('Offline (simulated)', { exact: true })).toBeVisible();
    await page.getByText('Simulate offline', { exact: true }).click();
    await expect(page.getByText('Offline (simulated)', { exact: true })).toBeHidden();
    await seg('Simulated device').getByRole('button', { name: /No built-in AI/ }).click();
    await expect(page.getByText('Cloud AI only')).toBeVisible();
    await tab(page, 'Field');
    await page.getByRole('button', { name: /Missing shingles \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(page.getByText('Send this photo to the cloud?')).toBeVisible();
    await page.getByRole('button', { name: /Send photo once/ }).click();
    await expect(page.getByText('Send this photo to the cloud?')).toBeHidden();
    await expect(result(page).locator('.route-badge.is-cloud').first()).toBeVisible();
    await noSideScroll(page);
    expect(problems).toEqual([]);
  });

  test('simulated trouble: a busy cloud (429) is said plainly, and after a one-time yes Try now asks again; a cloud-first SITREP drafts on-device instead', async ({ page }) => {
    const w = await open(page, '#hybrid');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
    await page.getByRole('button', { name: 'Busy cloud (429) next' }).click();
    await tab(page, 'Field');
    await page.getByRole('button', { name: /Missing shingles \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: /Send photo once/ }).click();
    await expect(result(page)).toContainText(
      'The cloud AI is busy (too many requests right now). Saved on this device. Sending the photo to the cloud needs your yes: press Try now.',
    );
    // The yes was for one send: no countdown to a retry that could not send.
    await expect(result(page)).not.toContainText('Next automatic try');
    // What the team gets meanwhile, said plainly: never the photos or the full note.
    await expect(result(page)).toContainText('Photos and the full note never sync to the team. Until this is assessed, the team sees only the place and its status.');
    await result(page).scrollIntoViewIfNeeded();
    await shot(page, 'phone-demo-busy-cloud');
    await noSideScroll(page);
    await tab(page, 'Hybrid AI');
    await expect(page.locator('.cloud-status')).toContainText('[429 Too Many Requests]');
    await expect(page.locator('body')).not.toContainText('googleapis.com');
    // The cloud said no, but the photo did reach it: the ledger counts what left the device.
    await expect(page.locator('#ledger .ledger__big > div').nth(1)).toHaveText(/^1\s*photo sent to the cloud/);

    // With Gemini Nano ready, the situation report goes to the cloud first and, after that error, Lantern drafts it on the device.
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /Nano ready/ }).click();
    await page.getByRole('button', { name: 'Busy cloud (429) next' }).click();
    await tab(page, 'Command');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(page.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('#sitrep .route-badge.is-device').first()).toBeVisible();
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  test('simulated trouble: a slow first on-device run shows where it runs, for how long, and "Save for later"', async ({ page }) => {
    const w = await open(page, '#hybrid');
    await page.getByRole('button', { name: 'Slow first run next' }).click();
    await tab(page, 'Field');
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(page.locator('.run-status__line').getByText('Scripted AI is reading 1 photo and the note on this device, in place of Gemini Nano.')).toBeVisible();
    await expect(page.getByText(/The first request after Chrome starts loads the model into memory/)).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: /Save for later/ }).click({ timeout: 10_000 });
    await expect(result(page)).toContainText('Stopped by you. Saved on this device');
    await result(page).getByRole('button', { name: /Try now/ }).click();
    await expect(result(page).getByText('Major', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(result(page).locator('.route-badge.is-device').first()).toBeVisible();
    await noSideScroll(page);
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  test('quick tour: one tap fills an example, then each step checks itself off (assess, offline and back, SITREP, receipts)', async ({ page }) => {
    const w = await open(page);
    const tour = page.getByRole('region', { name: 'Quick tour' });
    await expect(tour).toContainText('Step 1 of 4');
    // Before any step: what it is for (who the team reaches first), answered from this incident's own queue
    // (run 46: its top report, Oak Avenue, Critical, on one line), then the hybrid split as two lanes in the
    // route badges' colors, what stays on the device (0 B sent) and what the cloud gets and why (on a phone
    // the page's pitch is below the form). A phone gets each lane's short sentence.
    await expect(tour.locator('.tour__what')).toHaveText('Who to reach first: CRITICAL Oak Avenue', { useInnerText: true });
    expect(await tour.locator('.tour__what').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(30);
    await expect(tour.locator('.tour__where.is-device')).toHaveText('On the device · 0 B sent');
    await expect(tour.locator('.tour__where.is-cloud')).toHaveText('To the cloud · de-identified lines');
    await expect(tour.locator('.tour__split .tour__narrow').last()).toHaveText(": the coordinator's big picture; photos need a yes.");
    await expect(tour.locator('.tour__split .tour__wide').first()).toBeHidden();
    // Where Gemini Nano runs at all, for a visitor holding a phone; and the step's title stays on a
    // phone, where the stepper has no labels: in the count line (run 14), not a line of its own.
    await expect(tour.locator('.tour__split .tour__narrow').first()).toHaveText(': Gemini Nano (in desktop Chrome), even with no signal.');
    await expect(tour.locator('.tour__count')).toHaveText('Step 1 of 4: Assess a home');
    await expect(tour.getByRole('heading', { name: 'Assess a home' })).toHaveCount(1); // for screen readers
    expect(await tour.locator('.tour__now h3').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(1);
    // "Assess an example" clears the tab bar on the first screen, and so does the whole photo drop zone
    // under the tour (run 12: the stepper is bars only and the lead leaves out the tour's length here).
    const tabBarTop = await page.locator('nav.tabs').evaluate((el) => el.getBoundingClientRect().top);
    expect(await tour.getByRole('button', { name: 'Assess an example' }).evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(tabBarTop);
    expect(await page.locator('.dropzone').first().evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(tabBarTop);
    await expect(tour.locator('.tour__time')).toBeHidden();
    await expect(tour.locator('.tour__dot').first()).toBeHidden();
    const steps = tour.getByRole('list', { name: 'Tour steps' }).getByRole('listitem');
    await expect(steps).toHaveCount(4);
    // Done and now are not told apart by color alone: the current step's bar is taller.
    const bars = () => steps.evaluateAll((els) => els.map((el) => ({ now: el.classList.contains('is-now'), h: el.getBoundingClientRect().height })));
    const tallerNow = (list: { now: boolean; h: number }[]) => {
      const now = list.filter((b) => b.now);
      return now.length === 1 && list.filter((b) => !b.now).every((b) => b.h * 2 <= now[0].h);
    };
    expect(tallerNow(await bars())).toBe(true);
    await noSideScroll(page);
    await shot(page, 'phone-demo-tour');
    await expect(tour.locator('.tour__night')).toHaveCount(0); // run 106: the bad night waits for the first card

    // 1. One tap (run 83): the tour fills the example and presses Assess damage for the visitor.
    await tour.getByRole('button', { name: 'Assess an example' }).click();
    await expect(tour).toContainText(/Assessed as Major · on this device · .* · 0\sB\ssent/);
    // The card says it's scripted (in the band that says where it ran, run 89; what answers for real is just under it), why it ranks,
    // and keeps the hurried note with its name and phone number redacted.
    const card = page.getByRole('region', { name: 'Assessment', exact: true });
    await expect(card.locator('.result__top .route-badge .scripted-tag')).toHaveText('Scripted AI');
    await expect(page.locator('#result + .scripted')).toHaveText('Demo mode Scripted AI, not live. With Firebase set up: Gemini Nano in desktop Chrome, or Gemini via Firebase AI Logic.');
    // Run 103: the demo's why line names the card's place on the team's list (2nd of the 10 with the 9 seeded reports).
    await expect(card.locator('.why')).toHaveText('Lantern ranks it 2nd of 10: Power-dependent medical + Major damage + Gas leak');
    await expect(card).toContainText('[person] (78)');
    await shot(page, 'phone-demo-tour-example');
    await expect(tour).toContainText('Step 2 of 4');
    await expect(tour.locator('.tour__count')).toHaveText('Step 2 of 4: Lose the signal');
    expect(tallerNow(await bars())).toBe(true); // step 1's bar is done and short, step 2's is the tall one
    await expect(steps.first()).toHaveClass(/is-done/);
    await expect(page.locator('#result-title')).toBeFocused(); // Assess is disabled now; focus goes to the result
    await expect(tour.locator('.tour__lead')).toHaveCount(0); // the lead is gone (step 2's body says who to reach first since run 95)
    // The result is on screen and the tour is not: a pill says the step is done and brings it back.
    const nudge = page.getByRole('button', { name: /Step 1 done · Next: Lose the signal/ });
    await expect(nudge).toBeVisible();
    await expect.poll(() => nudge.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(70);
    await shot(page, 'phone-demo-tour-nudge');
    await nudge.click();
    await expect(nudge).toHaveCount(0);
    await expect(tour.getByRole('button', { name: 'Go offline' })).toBeFocused();
    await expect.poll(() => tour.evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBeLessThan(40);
    // Run 106: once the first card is in, the header carries one bad night, simulated from the demo's scripted reports
    // (src/demo/night.ts; tests/unit/night.test.ts pins its numbers). On a phone it is closed: the figure is its summary.
    const night = tour.locator('.tour__night');
    // The card lands about 1,000 px below the tour, so on a phone the line is one tap away: the pill above brings it to the top.
    await expect(night).toBeInViewport({ ratio: 1 });
    await expect(night.locator('summary')).toHaveText(
      'One bad night, simulated from the demo’s scripted reports: first come, first served leaves a Critical report 79th of 80. Lantern lists all 40 Critical first.',
      { useInnerText: true },
    );
    expect(await night.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    await night.locator('summary').click();
    await expect(night.locator('p')).toHaveText(
      '80 reports: each of the demo’s 16 fictional ones 5 times, in a seeded random order, ranked by Lantern’s own code as this page loads. In the first 10: 4 Critical in arrival order, 10 on Lantern’s list. Not field data; how it is computed: docs/SOURCES.md.',
    );
    await night.locator('summary').click();
    await expect(night.locator('p')).toBeHidden();

    // 2. No signal: still assessed on the device, then it syncs when the signal returns.
    await tour.getByRole('button', { name: 'Go offline' }).click();
    await expect(page.getByText('Offline (simulated)', { exact: true })).toBeVisible();
    await tour.getByRole('button', { name: 'Use another example' }).click();
    await expect(page.getByLabel('Field note')).toHaveValue(/Large oak fell on the roof/);
    await expect(page.getByRole('list', { name: 'Selected photos' }).getByRole('img')).toHaveCount(1); // replaced, not added
    await page.locator('#assess-submit').click();
    await expect(tour).toContainText(/No signal, still assessed: .* · on this device · .* · 0\sB\ssent/);
    await expect(page.getByText(/^[12] waiting to sync$/)).toBeVisible(); // 2 if the first report hadn't synced yet
    // Halfway through step 2 the next move (bring the signal back) is above the result: the pill says so.
    const halfway = page.getByRole('button', { name: /Saved with no signal · Next: back online/ });
    await expect(halfway).toBeInViewport();
    await halfway.click();
    const backOnline = tour.getByRole('button', { name: 'Back online' });
    await expect(backOnline).toBeFocused();
    await expect(backOnline).toBeInViewport();
    // Let the pill's scroll finish, as a person would see it land: the card's header is on screen.
    // (Clicking during it makes Playwright scroll the page itself.)
    const tourTop = () => tour.evaluate((el) => Math.round(el.getBoundingClientRect().top));
    await expect.poll(tourTop).toBeGreaterThanOrEqual(0);
    await backOnline.click();
    await expect(tour).toContainText('Step 3 of 4');
    await expect(page.getByText('All synced')).toBeVisible({ timeout: 8000 });
    await expect(tour).toContainText(/Assessed with no signal \(.*\), synced when it came back\./);
    // Back online removes its own button, and once synced the status row above the card gets shorter:
    // the card's header stays on screen (it went 26 px above it), and focus moves to the next step's
    // button (it fell to the page).
    await expect(tour.getByRole('button', { name: 'Open Command' })).toBeFocused();
    expect(await tourTop()).toBeGreaterThanOrEqual(0);
    await expect(tour.getByRole('heading', { name: 'Quick tour' })).toBeInViewport();

    // 3. The coordinator's view: the tour spotlights Generate.
    await tour.getByRole('button', { name: 'Open Command' }).click();
    await expect(page).toHaveURL(/#command$/);
    await expect(tour).toContainText('First, read exactly what the model receives: your reports are highlighted');
    await tour.getByRole('button', { name: 'Show me' }).click();
    const generate = page.locator('#sitrep-generate');
    await expect(generate).toBeFocused();
    await expect(generate).toHaveClass(/is-spotlit/);
    await expect.poll(() => generate.evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight)).toBe(true);
    // It opened the payload too: the visitor's newest line, highlighted, on screen with Generate, above the tab bar.
    const ownLine = page.locator('.payload__text mark.payload__mine').last();
    await expect(page.locator('.payload__text mark.payload__mine')).toHaveCount(2);
    await expect
      .poll(async () => {
        const [line, bar] = await Promise.all([ownLine.evaluate((el) => el.getBoundingClientRect().top), page.locator('nav.tabs').evaluate((el) => el.getBoundingClientRect().top)]);
        return line > 0 && line + 20 < bar;
      })
      .toBe(true);
    await scrollSettled(page);
    await shot(page, 'phone-demo-tour-payload');
    await generate.click();
    // On a phone the report streams in below the fold: it is brought up, its route badge on screen.
    await expect(page.locator('#sitrep .sitrep__out .route-badge.is-cloud')).toBeInViewport({ timeout: 10_000 });
    await expect(tour).toContainText(/Situation report written in the cloud from \d+ de-identified reports/, { timeout: 20_000 });
    await expect.poll(() => page.locator('#sitrep .sitrep__out').evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBeLessThan(120);

    // 4. The receipts: the button lands on the request log, the newest receipt (the SITREP's) open.
    await tour.getByRole('button', { name: 'Open Hybrid AI' }).click();
    await expect(tour).toContainText("That's the whole loop.");
    const newest = page.locator('#log .receipt').first();
    await expect(newest.locator('.receipt__toggle')).toBeFocused();
    await expect(newest).toContainText(/Why: Cloud first/);
    await expect(newest).toBeInViewport();
    // The finished card is far above: the pill brings its summary back.
    const summary = page.getByRole('button', { name: 'All 4 done · See the summary' });
    await expect(summary).toBeInViewport();
    await summary.click();
    await expect(tour.locator('.tour__finish .tour__now p')).toBeInViewport();
    await expect(tour).toContainText('2 photos analyzed on this device · 0 sent to the cloud');
    await expect(tour.getByRole('listitem').filter({ hasText: /Assessed with no signal .*synced when it came back/ })).toBeVisible();
    await scrollSettled(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await noSideScroll(page);
    await shot(page, 'phone-demo-tour-done');

    // Closed tours stay closed across a reload; the footer brings them back.
    await tour.getByRole('button', { name: 'Close the tour' }).click();
    await page.reload();
    await expect(page.getByRole('note', { name: 'Demo mode' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Quick tour' })).toHaveCount(0);
    await page.getByRole('contentinfo').getByRole('button', { name: 'Quick tour' }).click();
    await expect(page.getByRole('region', { name: 'Quick tour' })).toContainText('Step 1 of 4');
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  test("the tour's last step lands on the receipts, at 390×844 and 360×640, in English and Spanish; the Hybrid AI tab still finishes it at the top", async ({ page }) => {
    const w = await open(page);
    await stepFourLands(page, 'es');
    await page.setViewportSize({ width: 360, height: 640 });
    await stepFourLands(page, 'en');
    await stepFourLands(page, 'es');
    // Reaching Hybrid AI by the tab bar instead: the tour finishes at the top of the page, no pill.
    await page.evaluate(() => {
      localStorage.setItem('lantern.tour.v1', JSON.stringify({ v: 1, view: 'open', facts: { assessed: true, offlineAssessed: true, backOnline: true, sitrep: true, inspected: false } }));
      localStorage.setItem('lantern.uiLang.v1', 'en');
    });
    await page.reload();
    await uiSdkUpgraded(page);
    await tab(page, 'Hybrid AI');
    const tour = page.getByRole('region', { name: 'Quick tour' });
    await expect(tour).toContainText("That's the whole loop.");
    await expect(tour.locator('.tour__finish .tour__now p')).toBeInViewport();
    await page.waitForTimeout(2800); // past the finished pill's look
    await expect(page.locator('.tour-nudge')).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  test('after a reload before step 4, the last step lands on the privacy ledger, not an empty request log (390×844 English, 360×640 Spanish)', async ({ page }) => {
    const w = await open(page);
    // On a phone the ledger is below the tour's card, so it scrolls and the pill brings the summary back.
    expect(await stepFourAfterReload(page, 'en')).toBe('pill');
    await page.setViewportSize({ width: 360, height: 640 });
    expect(await stepFourAfterReload(page, 'es')).toBe('pill');
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  test('enable on-device AI: simulated download with progress', async ({ page }) => {
    const w = await open(page, '#hybrid');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /Not downloaded/ }).click();
    await page.getByRole('button', { name: /Enable on-device AI/ }).click();
    // The quick tour shows the same download, so look at the Hybrid AI card's bar.
    await expect(page.getByRole('region', { name: 'On-device model' }).getByRole('progressbar', { name: 'Model download' })).toBeVisible();
    await expect(page.getByText('Gemini Nano ready')).toBeVisible({ timeout: 10_000 });
    expect(w.problems).toEqual([]);
  });

  test('a reload keeps the walkthrough; Reset demo restores the seed', async ({ page }) => {
    const w = await open(page);
    await page.getByLabel('Field note').fill('Porch roof sagging, 2 ft of water in the garage. 2 adults inside, both fine.');
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).getByText('Major', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('region', { name: /My reports/ })).toContainText('(1)');
    await page.getByRole('button', { name: 'About this demo' }).click();
    await page.getByRole('dialog', { name: 'About this demo' }).getByRole('button', { name: /Reset demo/ }).click();
    await expect(page.getByText(/Demo reset/)).toBeVisible();
    await expect(page.getByRole('region', { name: /My reports/ })).not.toContainText('(1)');
    expect(w.problems).toEqual([]);
  });

  test('a report saved offline with no built-in AI is assessed by itself after a reload, once', async ({ page }) => {
    const w = await open(page, '#hybrid');
    await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
    await page.getByLabel(/Simulate offline/).check();
    await tab(page, 'Field');
    await page.getByLabel('Field note').fill('Porch roof sagging, 2 ft of water in the garage.');
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).getByText(/AI runs automatically when you reconnect/)).toBeVisible();
    // Opening the page again, online, fires no reconnect event: the saved report runs anyway, as its card said.
    await page.reload();
    await expect(page.getByText('1 saved report assessed.')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('region', { name: /My reports/ })).not.toContainText('Awaiting AI');
    await tab(page, 'Hybrid AI');
    await expect(page.getByRole('region', { name: 'Request log' }).getByText('Photo triage', { exact: true })).toHaveCount(1);
    expect(w.problems).toEqual([]);
  });

  test('light theme on a phone', async ({ browser }) => {
    const ctx = await browser.newContext({ ...PHONE, colorScheme: 'light', serviceWorkers: 'block' });
    const page = await ctx.newPage();
    const w = await open(page, '#command');
    await expect(page.locator('.prio__item').first()).toBeVisible();
    await shot(page, 'phone-demo-light');
    expect(w.problems).toEqual([]);
    await ctx.close();
  });
});

/**
 * Interface text that should be Spanish but is not. Model output (summaries, the SITREP), the
 * de-identified payload, codes and values, the printed briefing and street names stay as they are.
 */
async function englishLeftovers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    // English model output is exempt only where it is marked lang="en" (so a screen reader uses an English voice);
    // not the page's own lang, which is "en" in English.
    const KEEP = ':not(html)[lang="en"], .prio__area, .report-row__area, .payload__text, .note-redacted, code, .mono, textarea, .brand__incident, script, style';
    const ENGLISH =
      /\b(the|and|with|your|this|from|assess(ed|ment)?|photos?|reports?|online|offline|synced|waiting|routing|privacy|ledger|generate|export|print|field|command|device|cloud|show|reset|ask|never|allowed|policy|people|needs?|hazards?|damage|ready|saved|try|about)\b/i;
    const roots = [document.querySelector('.topbar'), document.querySelector('.tabs'), document.querySelector('#main'), document.querySelector('.footer'), ...document.querySelectorAll('[role="dialog"], [role="alertdialog"], .toast, .demo-banner')];
    const hits = new Set<string>();
    for (const root of roots) {
      if (!root) continue;
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const el = n.parentElement;
        const text = n.textContent?.trim() ?? '';
        if (!el || !text || el.closest(KEEP)) continue;
        if (!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) continue;
        if (ENGLISH.test(text)) hits.add(text);
      }
      for (const el of root.querySelectorAll<HTMLElement>('[aria-label], [title], [placeholder]')) {
        if (el.closest(KEEP) && !el.matches('textarea')) continue;
        for (const attr of ['aria-label', 'title', 'placeholder']) {
          const v = el.getAttribute(attr);
          if (v && ENGLISH.test(v) && !(el.classList.contains('lang-switch') && attr !== 'placeholder')) hits.add(`[${attr}] ${v}`);
        }
      }
    }
    return [...hits];
  });
}

/** iPhone Safari's user agent: what the demo reads to start as the device in hand (src/demo/handheld.ts). */
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

/**
 * The result card's Photos fact: is its place ("on device") under the count (stacked), and is it one
 * line either way? Run 59: at 390 px, three to a row, "1 · on device" used to break after the dot.
 */
async function photosFact(page: Page) {
  return page
    .locator('#result .facts > div')
    .filter({ hasText: /Photos|Fotos/ })
    .locator('dd')
    .evaluate((dd) => {
      const where = dd.querySelector<HTMLElement>('.facts__where')!;
      const stacked = getComputedStyle(where).display === 'block';
      // The line tops of the place's text, and of the count's: inline, one line is the count's.
      const tops = (r: Range) => new Set([...r.getClientRects()].map((q) => Math.round(q.top)));
      const place = document.createRange();
      place.selectNodeContents(where);
      const count = document.createRange();
      count.selectNodeContents(dd.firstChild!);
      const placeTops = tops(place);
      const oneLine = placeTops.size === 1 && (stacked || placeTops.has([...tops(count)][0]));
      // Its share of the strip's width, in per cent: 100 when it has the row to itself.
      const row = Math.round((dd.parentElement!.getBoundingClientRect().width / dd.closest('.facts')!.clientWidth) * 100);
      return { stacked, oneLine, row: Math.min(row, 100) };
    });
}

test.describe('on a real phone (its user agent): the demo starts as that phone (run 59)', () => {
  test.use({ ...PHONE, userAgent: IPHONE_UA });

  test('no built-in AI first, one switch to a laptop with Gemini Nano and back; a reload keeps the choice, Reset demo brings the phone back', async ({ page }) => {
    const w = await open(page);
    // A phone that opened an earlier version had *available* stored by Reset demo or the picker: it is
    // not read any more, so that phone too comes back as a phone.
    await page.evaluate(() => {
      localStorage.setItem('lantern.demo.device', 'available');
      localStorage.removeItem('lantern.demo.device.v2');
    });
    await page.reload();
    await uiSdkUpgraded(page);
    const top = page.locator('.topbar');
    await expect(top).toContainText('Cloud AI only');
    const sw = page.locator('.handheld').getByRole('button');
    await expect(sw).toHaveText('See it on a laptop with Gemini Nano');
    await expect(sw).toBeInViewport();
    const tour = page.getByRole('region', { name: /Quick tour|Recorrido rápido/ });
    const setup = tour.locator('.tour__device');
    await expect(setup).toContainText('No built-in AI on this phone (simulated).');
    await expect(setup).toContainText('No signal? Set the level yourself, with Person trapped: Critical once it syncs.');
    await animationsSettled(page);
    expect(await serious(page, '.handheld')).toEqual([]);
    expect(await serious(page, '.tour__device')).toEqual([]);
    const tabBarTop = await page.locator('nav.tabs').evaluate((el) => el.getBoundingClientRect().top);
    const exampleBottom = await tour.getByRole('button', { name: 'Assess an example' }).evaluate((el) => el.getBoundingClientRect().bottom);
    expect(exampleBottom).toBeLessThan(tabBarTop);
    await noSideScroll(page);
    await sw.click();
    await expect(top).toContainText('On-device AI');
    await expect(sw).toHaveText('Back to this phone, no built-in AI');
    await expect(tour).toContainText('Look for On the laptop, 0 B sent and why it ranks.');
    await page.reload();
    await uiSdkUpgraded(page);
    await expect(top).toContainText('On-device AI');
    await expect(sw).toHaveText('Back to this phone, no built-in AI');
    await page.getByRole('button', { name: 'About this demo' }).click();
    const about = page.getByRole('dialog', { name: 'About this demo' });
    await expect(about).toContainText('so on a phone or tablet this demo starts without one; See it on a laptop with Gemini Nano plays');
    await expect(about).toContainText('On this phone, Lantern asks before the photo goes to the cloud');
    await about.getByRole('button', { name: /Reset demo/ }).click();
    await expect(page.getByText('Demo reset: fresh incident, empty ledger, this phone with no built-in AI (simulated).')).toBeVisible();
    await expect(top).toContainText('Cloud AI only');
    await expect(sw).toHaveText('See it on a laptop with Gemini Nano');
    // In Spanish too.
    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
    await expect(sw).toHaveText('Verlo en una laptop con Gemini Nano');
    await expect(setup).toContainText('Sin IA integrada en este teléfono (simulado).');
    await noSideScroll(page);
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
  });

  test('Assess on this phone asks before the photo leaves; after a yes, Photos has the row, its cloud note under it', async ({ page }) => {
    const w = await open(page);
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
    await page.locator('#assess-submit').click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Send this photo to the cloud?');
    await dialog.getByRole('button', { name: /Send photo once/ }).click();
    await expect(result(page).locator('.route-badge.is-cloud').first()).toBeVisible();
    await expect(result(page).locator('.facts > div').filter({ hasText: 'Photos' })).toContainText('also sent to the cloud AI');
    expect(await photosFact(page)).toEqual({ stacked: false, oneLine: true, row: 100 });
    // Run 107: on a phone the first card opens on one bad night, a band over its title, open (the tour header's closed
    // one gives way to it); its reason is the ranking's own, on one line. Figures: tests/unit/night.test.ts.
    const band = result(page).locator('.night');
    await expect(band).toBeInViewport({ ratio: 1 });
    await expect(band.locator('.night__title')).toHaveText('One bad night (scripted)');
    await expect(band.locator('.night__head')).toHaveText('A Critical report arrives 79th of 80. Lantern ranks it 1st:');
    await expect(band.locator('.night__why')).toHaveText('Person trapped + Destroyed + Structural collapse');
    await expect(band.locator('.night__src')).toHaveText('Simulated from the demo’s scripted reports.');
    expect((await band.boundingBox())!.y).toBeLessThan((await page.locator('#result-title').boundingBox())!.y);
    expect(await band.locator('.night__why').evaluate((el) => el.getBoundingClientRect().height < 1.5 * parseFloat(getComputedStyle(el).lineHeight))).toBe(true);
    await expect(page.locator('.tour__night')).toBeHidden();
    // Run 113: a reading pause after the card, another team's report arrives, written in Spanish (src/demo/seed.ts). Its
    // notice stays until opened: where Lantern's no-AI ranking puts it and why, and one button to its row in Command,
    // where the note sits beside its English, the yes in the label.
    const arrival = page.getByRole('complementary', { name: 'New report from another team' });
    await expect(arrival).toBeVisible({ timeout: 10_000 });
    await expect(arrival.locator('.arrival__lead')).toHaveText('Just in from another team, in Spanish: Willow Street');
    const ranks = arrival.locator('.arrival__body > p').nth(1);
    await expect(ranks).toHaveText(/^Lantern ranks it \d+(st|nd|rd|th) of 11: Medical need \+ Major damage \+ Standing water$/);
    await expect(arrival.locator('.arrival__how')).toHaveText('Ranked in code, not by an AI. Its English came from the cloud after the volunteer’s yes (scripted here).');
    expect((await arrival.boundingBox())!.y + (await arrival.boundingBox())!.height).toBeLessThan((await page.locator('nav.tabs').boundingBox())!.y);
    const place = (await ranks.innerText()).match(/ranks it (\d+)/)![1];
    await arrival.getByRole('button', { name: 'See it in the queue' }).click();
    await expect(arrival).toHaveCount(0);
    const row = page.locator('.prio__item').filter({ hasText: 'Willow Street' });
    await expect(row).toBeFocused();
    await expect(row.locator('.prio__rank')).toHaveText(`R${place.padStart(2, '0')}`);
    await expect(row.locator('.prio__es [lang="es"]')).toHaveText(/^Unas 30 pulgadas de agua adentro/);
    await expect(row.locator('.prio__es-label').last()).toHaveText('English, machine translated in the cloud after the volunteer’s yes (scripted, in place of Gemini)');
    await expect(row.locator('.prio__es [lang="en"]')).toHaveText(/^About 30 inches of water inside/);
    // The whole row comes into view, clear of the tab bar.
    const barTop = (await page.locator('nav.tabs').boundingBox())!.y;
    await expect.poll(() => row.evaluate((el, bar) => { const b = el.getBoundingClientRect(); return b.top >= 0 && b.bottom <= bar; }, barTop)).toBe(true);
    expect(w.problems).toEqual([]);
  });
});

test.describe('phone (390 × 844), a desktop browser at that size (run 59)', () => {
  test.use(PHONE);

  test("no device switch and simulated Gemini Nano; the tour shows once, where a judge lands: the tab bar folds it, the tour's own buttons keep it open", async ({ page }) => {
    const w = await open(page);
    await expect(page.locator('.handheld')).toHaveCount(0);
    await expect(page.locator('.topbar')).toContainText('On-device AI');
    const tour = page.getByRole('region', { name: 'Quick tour' });
    await expect(tour.locator('.tour__count')).toBeVisible();
    await tab(page, 'Command');
    await expect(tour.locator('.tour__expand')).toBeVisible();
    await expect(tour.locator('.tour__count')).toHaveCount(0);
    await tab(page, 'Hybrid AI');
    await tab(page, 'Field');
    await expect(tour.locator('.tour__expand')).toBeVisible();
    await page.reload();
    await uiSdkUpgraded(page);
    await expect(tour.locator('.tour__expand')).toBeVisible();
    // The pill opens it again; a press on the tab already shown leaves it open.
    await tour.locator('.tour__expand').click();
    await expect(tour.locator('.tour__count')).toBeVisible();
    await tab(page, 'Field');
    await expect(tour.locator('.tour__count')).toBeVisible();
    // Step 3's Open Command is the tour's own: the card goes along, open.
    await page.evaluate(() => {
      localStorage.setItem('lantern.tour.v1', JSON.stringify({ v: 1, view: 'open', facts: { assessed: true, offlineAssessed: true, backOnline: true, sitrep: false, inspected: false } }));
    });
    await page.reload();
    await uiSdkUpgraded(page);
    await tour.getByRole('button', { name: 'Open Command' }).click();
    await expect(page).toHaveURL(/#command$/);
    await expect(tour.locator('.tour__count')).toBeVisible();
    expect(w.problems).toEqual([]);
  });

  test('the Photos fact never breaks mid-phrase: three to a row at 390, its place goes under the count; with the row, one line; in Spanish too', async ({ page }) => {
    const w = await open(page);
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
    await page.locator('#assess-submit').click();
    await expect(result(page).locator('.route-badge').first()).toBeVisible();
    expect(await photosFact(page), 'English 390').toMatchObject({ stacked: true, oneLine: true });
    await page.setViewportSize({ width: 360, height: 640 });
    expect(await photosFact(page), 'English 360').toEqual({ stacked: false, oneLine: true, row: 100 });
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await photosFact(page), 'English 320').toEqual({ stacked: false, oneLine: true, row: 100 });
    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
    expect(await photosFact(page), 'Spanish 320').toEqual({ stacked: false, oneLine: true, row: 100 });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await photosFact(page), 'Spanish 390').toEqual({ stacked: false, oneLine: true, row: 100 });
    await noSideScroll(page);
    expect(w.problems).toEqual([]);
  });
});

test.describe('Spanish interface (phone)', () => {
  test.use(PHONE);

  test('the whole interface switches to Spanish: field flow, consent, command, hybrid, about; no English left, fits 390 px, axe clean', async ({ page }) => {
    // Five views, each scanned by axe and for English: 31–51 s on a quiet box, past 60 s on a shared one (Nov 19).
    test.slow();
    const w = await open(page);
    // The detector must catch English: in English it flags most of the screen.
    expect((await englishLeftovers(page)).length).toBeGreaterThan(15);
    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    const views = page.getByRole('navigation', { name: 'Vistas' });
    await expect(views.getByRole('button', { name: /Campo/ })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Español' })).toHaveAttribute('aria-checked', 'true'); // the note follows the interface
    await expect(page.locator('.pills').getByText('IA en el dispositivo', { exact: true })).toBeVisible();

    const axe: string[] = [];
    const check = async (where: string) => {
      expect(await englishLeftovers(page), `English left in ${where}`).toEqual([]);
      await noSideScroll(page);
      // The tour's "next step" pill shows 900 ms after a step completes, fading in: let it arrive first,
      // or axe can score it mid-fade (seen in run 14, and in run 27 at load 13, both in "command"). On a
      // busy machine it comes later than 900 ms, so wait for it, up to 2.5 s, rather than for a fixed time.
      await page.locator('.tour-nudge').waitFor({ state: 'attached', timeout: 2500 }).catch(() => {});
      await animationsSettled(page);
      const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
      for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical')) axe.push(`${where}: ${v.id} ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
    };

    // Field: sample -> Spanish note -> chips -> on-device assessment, in Spanish.
    await check('field (empty)');
    // Spanish's first screen: the step's name in the count line, and the whole drop zone above the tab bar.
    await expect(page.locator('.tour__count')).toHaveText('Paso 1 de 4: Evalúe una casa');
    const tabBarTop = await page.locator('nav.tabs').evaluate((el) => el.getBoundingClientRect().top);
    expect(await page.locator('.dropzone').first().evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(tabBarTop);
    await shot(page, 'phone-demo-es');
    await page.getByRole('button', { name: /Casa inundada \(dibujo\)/ }).click();
    await expect(page.getByLabel('Nota de campo')).toHaveValue(/Doña Rosa \(78\)/);
    await expect(page.getByText('3 datos se ocultarán antes de enviar')).toBeVisible();
    await page.getByLabel('Calle o punto de referencia').fill('412 Elm Street');
    await expect(page.locator('#new-assessment .plan-hint')).toContainText('Modelo del dispositivo listo — 1 foto se queda en este dispositivo');
    await check('field (typed)');
    await page.getByRole('button', { name: /Evaluar daños/ }).click();
    const res = page.getByRole('region', { name: 'Evaluación', exact: true });
    await expect(res.getByText('Daño mayor', { exact: true })).toBeVisible();
    await expect(res.locator('.route-badge.is-device')).toContainText('En este dispositivo');
    await res.getByRole('button', { name: /Recibo de ruta/ }).click();
    await expect(res.getByText(/Por qué:/)).toBeVisible();
    await expect(res.getByText('Sincronizado')).toBeVisible();
    await check('field (result)');
    // Shoot the card from its title (60 px down, under the tour's pill), whatever the receipt's click scrolled.
    await res.evaluate((el) => window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 60, behavior: 'instant' }));
    await shot(page, 'phone-demo-es-result');
    await res.getByRole('button', { name: /Es correcto/ }).click();
    await expect(res.getByText('Verificado por un voluntario')).toBeVisible();

    // Consent with no built-in model, in Spanish.
    await page.getByRole('button', { name: 'Acerca de esta demo' }).click();
    await expect(page.getByRole('heading', { name: 'Acerca de esta demo' })).toBeVisible();
    await check('about sheet');
    await page.getByRole('radio', { name: 'Sin IA integrada' }).click();
    await page.getByRole('button', { name: 'Empezar' }).click();
    await page.getByRole('button', { name: /Árbol sobre el techo \(dibujo\)/ }).click();
    await page.getByRole('button', { name: /Evaluar daños/ }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('¿Enviar esta foto a la nube?');
    await expect(dialog).toContainText('Este navegador no tiene un modelo integrado.');
    await check('consent dialog');
    const panel = (await dialog.boundingBox())!;
    expect(panel.x, 'dialog fits the screen').toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width, 'dialog fits the screen').toBeLessThanOrEqual(390);
    await shot(page, 'phone-demo-es-consent');
    await dialog.getByRole('button', { name: 'Mantener en el dispositivo (evaluar después)' }).click();
    // No built-in AI and a no: nothing assesses it by itself; the card names the team laptop and no toast repeats it.
    await expect(page.getByText(/para evaluarlo sin la nube, use una laptop del equipo\./)).toBeVisible();
    await expect(page.locator('.toasts')).not.toContainText(/Guardado|automática/);
    await page.getByRole('button', { name: 'Acerca de esta demo' }).click();
    await page.getByRole('radio', { name: 'Nano listo' }).click();
    await page.getByRole('button', { name: 'Empezar' }).click();

    // Command and Hybrid AI.
    await views.getByRole('button', { name: /Coordinación/ }).click();
    await expect(page.getByRole('listitem').filter({ hasText: 'Estructuras evaluadas' })).toBeVisible();
    await page.getByRole('button', { name: /^Generar/ }).click();
    await expect(page.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 }); // the SITREP itself stays English
    await expect(page.getByText('El informe de situación se redacta en inglés, para los informes oficiales.')).toBeVisible();
    await check('command');
    await shot(page, 'phone-demo-es-command');
    await views.getByRole('button', { name: /IA híbrida/ }).click();
    await expect(page.getByText('Ruta en este momento')).toBeVisible();
    await expect(page.locator('#matrix')).toContainText('La extracción en vivo corre en cada pausa al escribir');
    await check('hybrid');
    await shot(page, 'phone-demo-es-hybrid');

    // And back: one tap restores English, including the note language.
    await page.getByRole('button', { name: 'Switch the interface to English' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByText('Routing right now')).toBeVisible();
    await tab(page, 'Field');
    await expect(page.getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'true');

    expect(axe, axe.join('\n')).toEqual([]);
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  test('the interface language is remembered across a reload', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
    await page.reload();
    await expect(page.getByRole('note', { name: 'Modo demo' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Vistas' }).getByRole('button', { name: /Coordinación/ })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  });
});

test.describe('accessibility (axe-core, WCAG 2.1 A/AA and 2.2 target size)', () => {
  // Run 39: the volunteer's own call on a waiting report, open and saved, and the queue row it makes.
  for (const scheme of ['dark', 'light'] as const) {
    test(`the volunteer's call: the box open and saved, and its queue row, ${scheme} theme`, async ({ browser }) => {
      const ctx = await browser.newContext({ ...PHONE, colorScheme: scheme, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const w = await open(page, '#hybrid');
      await page.getByRole('radiogroup', { name: 'Simulated device' }).getByRole('radio', { name: /No built-in AI/ }).click();
      await tab(page, 'Field');
      await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
      await page.getByRole('button', { name: /Assess damage/ }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: /Keep on device/ }).click();
      const card = result(page);
      await card.getByRole('button', { name: 'Set the level yourself' }).click();
      const box = card.getByRole('group', { name: 'Your call at the door' });
      await box.getByRole('button', { name: 'Major', exact: true }).click();
      await box.getByRole('button', { name: 'Person trapped' }).click();
      await animationsSettled(page);
      const found = (await serious(page, '#result')).map((f) => `open: ${f}`);
      await box.getByRole('button', { name: 'Save my call' }).click();
      await expect(card.getByRole('button', { name: 'Change' })).toBeFocused();
      await animationsSettled(page);
      found.push(...(await serious(page, '#result')).map((f) => `saved: ${f}`));
      await noSideScroll(page);
      await tab(page, 'Command');
      const row = page.locator('.prio__item').filter({ hasText: "The volunteer's call at the door · awaiting AI" });
      await expect(row).toHaveClass(/prio--critical/);
      await row.scrollIntoViewIfNeeded();
      await animationsSettled(page);
      found.push(...(await serious(page, '#priority')).map((f) => `queue: ${f}`));
      expect(found, found.join('\n')).toEqual([]);
      expect(w.problems).toEqual([]);
      expect(w.external).toEqual([]);
      await ctx.close();
    });
  }

  for (const scheme of ['dark', 'light'] as const) {
    test(`no serious or critical violations on a phone, ${scheme} theme`, async ({ browser }) => {
      const ctx = await browser.newContext({ ...PHONE, colorScheme: scheme, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await open(page);
      const found: string[] = [];
      const scan = async (where: string) => {
        await animationsSettled(page);
        const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
        for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
          found.push(`${where}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
      };
      await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
      await scan('field');
      await page.getByRole('button', { name: /Assess damage/ }).click();
      await expect(result(page).getByText('Synced')).toBeVisible();
      await scan('field result');
      // Run 113: another team's report arrives a reading pause after the card; its notice closes when another view is picked.
      const arrival = page.getByRole('complementary', { name: 'New report from another team' });
      await expect(arrival).toBeVisible({ timeout: 10_000 });
      await scan('field arrival');
      await tab(page, 'Command');
      await expect(arrival).toHaveCount(0);
      await page.getByRole('button', { name: /^Generate/ }).click();
      await expect(page.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
      await scan('command');
      await tab(page, 'Hybrid AI');
      await page.getByRole('button', { name: 'Create report' }).click();
      await expect(page.getByLabel('Diagnostics report')).toContainText('(demo)');
      await scan('hybrid');
      await page.getByRole('button', { name: 'About this demo' }).click();
      await scan('about sheet');
      expect(found, found.join('\n')).toEqual([]);
      await ctx.close();
    });
  }
});

/**
 * What axe doesn't check (run 19). Reflow: nothing moves sideways at 320 px, the width of a phone set
 * to a large display size or of a 1280 px screen at 400% zoom. Forced colors: Windows' contrast themes
 * drop backgrounds, so a chosen option has to show itself some other way.
 */
test.describe('accessibility beyond axe', () => {
  /** Nothing scrolls sideways, and no control or heading sticks out past the screen's edge. */
  async function fitsWidth(page: Page, where: string) {
    // The screen's width, not innerWidth: a phone browser zooms out to fit a page that is too wide,
    // and innerWidth grows with it.
    const out = await page.evaluate((W) => {
      const bad: string[] = [];
      if (document.documentElement.scrollWidth > W) bad.push(`page scrollWidth ${document.documentElement.scrollWidth}`);
      for (const d of document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"], dialog[open]'))
        if (d.scrollWidth > d.clientWidth + 1) bad.push(`dialog "${d.getAttribute('aria-label') ?? ''}" scrollWidth ${d.scrollWidth} > ${d.clientWidth}`);
      for (const el of document.querySelectorAll<HTMLElement>('button, a, label, input, select, textarea, h1, h2, h3, [role="radio"]')) {
        if (el.closest('[aria-hidden="true"]')) continue;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        // Wholly off screen is hidden on purpose (the skip link until it has focus); cut at an edge is not.
        if ((r.right > W + 1 && r.left < W) || (r.left < -1 && r.right > 0)) bad.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(r.left)}–${Math.round(r.right)}`);
      }
      return bad;
    }, page.viewportSize()!.width);
    expect(out, `${where}: ${out.join('; ')}`).toEqual([]);
  }

  for (const lang of ['en', 'es'] as const) {
    test(`at 320 px wide nothing scrolls sideways (${lang}): each view, a situation report, the consent question, the team laptop sheet, About`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: 320, height: 640 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const w = await open(page);
      const es = lang === 'es';
      const t = (en: string, sp: string) => (es ? sp : en);
      if (es) {
        await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
        await expect(page.locator('html')).toHaveAttribute('lang', 'es');
      }
      const views = page.getByRole('navigation', { name: t('Views', 'Vistas') }).getByRole('button');
      await fitsWidth(page, 'field');
      await views.nth(1).click();
      await fitsWidth(page, 'command');
      const generate = page.getByRole('button', { name: t('Generate situation report', 'Generar informe de situación') });
      await generate.click();
      await expect(page.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 }); // the report stays English
      await expect(generate).toBeEnabled();
      await fitsWidth(page, 'command with a situation report');
      await views.nth(2).click();
      await fitsWidth(page, 'hybrid');

      // A phone with no built-in AI: the consent question, a kept report and the team laptop sheet.
      await page.getByRole('radiogroup', { name: t('Simulated device', 'Dispositivo simulado') }).getByRole('radio', { name: t('No built-in AI', 'Sin IA integrada') }).click();
      await views.nth(0).click();
      await page.getByRole('button', { name: t('Flooded home (drawing)', 'Casa inundada (dibujo)') }).click();
      await page.getByRole('button', { name: t('Assess damage', 'Evaluar daños') }).click();
      const ask = page.getByRole('alertdialog');
      await expect(ask).toBeVisible();
      await animationsSettled(page);
      await fitsWidth(page, 'consent');
      await ask.getByRole('button', { name: t('Keep on device', 'Mantener en el dispositivo') }).click();
      await expect(page.getByRole('region', { name: t('Assessment', 'Evaluación'), exact: true })).toBeVisible();
      await fitsWidth(page, 'kept report');
      await page.getByRole('button', { name: t('Use a team laptop', 'Usar una laptop del equipo') }).click();
      const team = page.getByRole('dialog').last();
      await expect(team).toBeVisible();
      await animationsSettled(page);
      await fitsWidth(page, 'team laptop sheet');
      await page.keyboard.press('Escape');
      await expect(team).toBeHidden();

      await page.getByRole('button', { name: t('About this demo', 'Acerca de esta demo') }).first().click();
      await expect(page.getByRole('dialog', { name: t('About this demo', 'Acerca de esta demo') })).toBeVisible();
      await animationsSettled(page);
      await fitsWidth(page, 'about');
      expect(w.problems).toEqual([]);
      await ctx.close();
    });
  }

  /** WCAG 1.4.12's spacing, as a reader's own style sheet sets it: line height 1.5, paragraphs 2 em apart, letters 0.12 em, words 0.16 em. */
  const TEXT_SPACING = '*{line-height:1.5 !important;letter-spacing:0.12em !important;word-spacing:0.16em !important}p{margin-bottom:2em !important}';
  /** Text cut by its box (overflow hidden), as `[selector, scrollWidth, clientWidth]`. */
  const cutText = (page: Page, sel: string) =>
    page.locator(sel).evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).map((el) => [el.textContent, el.scrollWidth, el.clientWidth]));

  for (const lang of ['en', 'es'] as const) {
    test(`with WCAG 1.4.12's text spacing at 320 px (${lang}): nothing scrolls sideways, a report's street shows whole, and the incident menu has the whole name the header cuts`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: 320, height: 640 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const w = await open(page);
      const t = (en: string, sp: string) => (lang === 'es' ? sp : en);
      if (lang === 'es') {
        await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
        await expect(page.locator('html')).toHaveAttribute('lang', 'es');
      }
      await page.addStyleTag({ content: TEXT_SPACING });
      await fitsWidth(page, 'field');
      await page.getByRole('button', { name: t('Flooded home (drawing)', 'Casa inundada (dibujo)') }).click();
      await page.getByRole('button', { name: t('Assess damage', 'Evaluar daños') }).click();
      await expect(page.getByRole('region', { name: t('Assessment', 'Evaluación'), exact: true }).locator('.route-badge').first()).toBeVisible({ timeout: 20_000 });
      // A row's street goes under its chip rather than being cut to a few letters (it was, at 320 px, even without the spacing).
      await expect(page.locator('#my-reports .report-row__area')).toHaveCount(1);
      expect(await cutText(page, '#my-reports .report-row__area')).toEqual([]);
      await fitsWidth(page, 'a saved report');
      // The header keeps the incident's name to one line (cut here); its menu has it whole.
      const name = (await page.locator('.brand__incident').evaluate((b) => b.firstChild?.textContent ?? '')).trim();
      expect(name.length).toBeGreaterThan(5);
      await page.locator('.brand__incident').click();
      const whole = page.getByRole('dialog', { name: t('Incident', 'Incidente') }).locator('.popover__name');
      await expect(whole).toHaveText(name);
      expect(await cutText(page, '.popover__name')).toEqual([]);
      await fitsWidth(page, 'incident menu');
      await page.keyboard.press('Escape');
      await expect(whole).toBeHidden();
      const views = page.getByRole('navigation', { name: t('Views', 'Vistas') }).getByRole('button');
      await views.nth(1).click();
      await fitsWidth(page, 'command');
      await views.nth(2).click();
      await expect(page.locator('#device')).toBeVisible();
      await fitsWidth(page, 'hybrid');
      expect(w.problems).toEqual([]);
      await ctx.close();
    });
  }

  for (const lang of ['en', 'es'] as const) {
    test(`on a phone, Tab never leaves a control hidden under the tab bar (${lang}): each view at 390×844 and 360×640; one h1`, async ({ browser }) => {
      for (const [width, height] of [
        [390, 844],
        [360, 640],
      ]) {
        const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
        const page = await ctx.newPage();
        const w = await open(page);
        if (lang === 'es') {
          await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
          await expect(page.locator('html')).toHaveAttribute('lang', 'es');
        }
        const views = page.getByRole('navigation', { name: lang === 'es' ? 'Vistas' : 'Views' }).getByRole('button');
        for (const [i, view] of ['field', 'command', 'hybrid'].entries()) {
          await views.nth(i).click();
          await expect(page.getByRole('heading', { level: 1 })).toHaveText('Lantern');
          // Hybrid AI's view loads after the first screen: walk the view, not its loading line.
          if (view === 'hybrid') await expect(page.locator('#device')).toBeVisible();
          // From the view's tab, Tab through the page until focus comes back to the tab bar.
          const bad: string[] = [];
          let stops = 0;
          for (let k = 0; k < 160; k++) {
            await page.keyboard.press('Tab');
            const r = await page.evaluate(() => {
              const el = document.activeElement as HTMLElement | null;
              const bar = document.querySelector('nav.tabs')!;
              if (!el || el === document.body) return { skip: true, inBar: false, bad: '' };
              if (bar.contains(el)) return { skip: true, inBar: true, bad: '' };
              const box = el.getBoundingClientRect();
              const barTop = bar.getBoundingClientRect().top;
              // A tall text box may run under the bar while its top line (where the caret is) shows.
              const ok = box.bottom <= barTop + 0.5 || (el.tagName === 'TEXTAREA' && box.top < barTop - 40);
              const label = (el.getAttribute('aria-label') || el.textContent || el.id || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 40);
              return { skip: false, inBar: false, bad: ok ? '' : `"${label}" ${Math.round(box.top)}–${Math.round(box.bottom)}, the bar from ${Math.round(barTop)}` };
            });
            if (r.inBar && stops > 0) break;
            if (r.skip) continue;
            stops++;
            if (r.bad) bad.push(r.bad);
          }
          expect(stops, `${view} ${width}×${height}: Tab stops`).toBeGreaterThan(10);
          expect(bad, `${view} at ${width}×${height}`).toEqual([]);
        }
        expect(w.problems).toEqual([]);
        await ctx.close();
      }
    });
  }

  for (const scheme of ['dark', 'light'] as const) {
    test(`in a forced-colors (contrast) theme, ${scheme}, the chosen option, the current view and the switch still show`, async ({ browser }) => {
      const ctx = await browser.newContext({ ...PHONE, colorScheme: scheme, forcedColors: 'active', serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const w = await open(page, '#hybrid');
      // What a sighted person sees: each control's most common painted color, read from a screenshot
      // (computed styles still report the author's colors under forced colors, so they can't tell).
      const decoder = await ctx.newPage();
      const look = async (loc: Locator) => {
        const png = (await loc.screenshot({ animations: 'disabled' })).toString('base64');
        return decoder.evaluate(async (b64) => {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const c = new OffscreenCanvas(img.width, img.height);
          const g = c.getContext('2d')!;
          g.drawImage(img, 0, 0);
          const d = g.getImageData(0, 0, img.width, img.height).data;
          const count = new Map<string, number>();
          for (let i = 0; i < d.length; i += 4) {
            const k = `${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`;
            count.set(k, (count.get(k) ?? 0) + 1);
          }
          return [...count].sort((a, b) => b[1] - a[1])[0][0];
        }, png);
      };
      // Polled: a view that has just opened may paint a frame before its chosen option is marked.
      const differ = (what: string, on: Locator, off: Locator) =>
        expect.poll(async () => ((await look(on)) === (await look(off)) ? `the chosen one is painted like the others (${await look(on)})` : 'different'), { message: what, timeout: 5000 }).toBe('different');
      expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches), 'the emulation is on').toBe(true);

      for (const group of ['Route override', 'Photo consent', 'Simulated device']) {
        const radios = page.getByRole('radiogroup', { name: group }).getByRole('radio');
        const on = radios.and(page.locator('[aria-checked="true"]'));
        await differ(group, on, radios.and(page.locator('[aria-checked="false"]')).first());
      }
      const tabs = page.getByRole('navigation', { name: 'Views' }).getByRole('button');
      await differ('current view', tabs.and(page.locator('[aria-current="page"]')), tabs.first());

      await tab(page, 'Field');
      const lang = page.getByRole('radiogroup', { name: 'Note language' }).getByRole('radio');
      await differ('note language', lang.and(page.locator('[aria-checked="true"]')), lang.and(page.locator('[aria-checked="false"]')).first());
      await tab(page, 'Hybrid AI');

      // Last, since turning it on and off again brings up the offline and online toasts.
      const sw = page.locator('ui-switch.switch').first();
      const off = await look(sw);
      await sw.click();
      await expect(sw).toHaveAttribute('data-checked', '');
      expect(await look(sw), 'the switch looks different when on').not.toBe(off);
      await sw.click();
      expect(w.problems).toEqual([]);
      await ctx.close();
    });
  }
});

test.describe('network loss: opened on its own, the demo keeps its files (a framed demo registers none, below)', () => {
  test('after one load, a reload with the network off opens it, and sample photos and on-device assessment work', async ({ browser }) => {
    const ctx = await browser.newContext({ ...PHONE, serviceWorkers: 'allow' });
    const page = await ctx.newPage();
    const w = await open(page);
    await expect(page.getByRole('button', { name: /Tree on roof \(drawing\)/ })).toBeVisible();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 20_000 });
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(1);

    // No signal at all: context.setOffline leaves the worker's own fetches online, so those are cut too.
    const cut = (r: Route) => (r.request().serviceWorker() ? r.abort('internetdisconnected') : r.fallback());
    await ctx.setOffline(true);
    await ctx.route('**/*', cut);
    await page.reload();
    await expect(page.getByText('Offline', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
    await expect(page.getByRole('list', { name: 'Selected photos' }).getByRole('img')).toHaveCount(1);
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).locator('.route-badge.is-device').first()).toBeVisible();
    await expect(result(page).getByText(/waiting to sync/)).toBeVisible();
    await ctx.unroute('**/*', cut);
    await ctx.setOffline(false);
    await expect(page.getByText('All synced')).toBeVisible({ timeout: 8000 });
    expect(w.problems).toEqual([]);
    expect(w.external).toEqual([]);
    await ctx.close();
  });
});

/**
 * The demo is also published as a private preview page: demo-dist served from an unknown sub-path
 * inside a sandboxed frame. This serves it exactly like that (with and without allow-same-origin;
 * without it the page has an opaque origin, so storage and IndexedDB are blocked), with no
 * allow-modals and no allow-downloads, so print() and downloads are blocked as well.
 */
const DIST = path.resolve(process.cwd(), 'demo-dist');
const SUB = '/p/9f2c41/files/lantern-demo/';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.map': 'application/json',
};

async function embedServer(sandbox: string, gone?: RegExp): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': TYPES['.html'] });
      res.end(
        `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Host</title>` +
          `<style>html,body{margin:0;height:100%;background:#222}iframe{display:block;border:0;width:100%;height:100%}</style>` +
          `<iframe title="Lantern demo" sandbox="${sandbox}" src="${SUB}index.html"></iframe>`,
      );
      return;
    }
    const rel = url.pathname.startsWith(SUB) ? decodeURIComponent(url.pathname.slice(SUB.length)) : null;
    const file = rel !== null ? path.join(DIST, rel || 'index.html') : null;
    // A file a republish removed: a plain 404, with no CORS headers.
    if (!file || !file.startsWith(DIST) || gone?.test(url.pathname)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = await readFile(file);
      // An opaque-origin frame fetches its own files cross-origin (module scripts, samples).
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'access-control-allow-origin': '*' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  // close() alone waits for the browser's open sockets: on Nov 17 it held two of three clean-clone takes
  // of the opaque-origin test until the 60 s timeout, after every check had passed. Nothing is served
  // once the test is over, so drop them.
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
}

test.describe('embedded preview page (sandboxed frame, unknown sub-path)', () => {
  test.use(PHONE);

  for (const v of [
    { name: 'opaque origin', sandbox: 'allow-scripts allow-forms allow-popups', shot: 'phone-demo-embedded-briefing' },
    { name: 'same origin', sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups', shot: '' },
  ]) {
    test(`works in a sandboxed frame (${v.name}): relative URLs, #view hashes, briefing and CSV shown on screen`, async ({ page }) => {
      const srv = await embedServer(v.sandbox);
      const problems: string[] = [];
      const outside: string[] = [];
      page.on('console', (m) => m.type() === 'error' && problems.push(`${m.text()} @ ${m.location().url}`));
      page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
      page.on('request', (r) => {
        const u = r.url();
        if (u.startsWith('blob:') || u.startsWith('data:')) return;
        if (!u.startsWith(srv.origin + '/')) outside.push(u);
        else if (u !== srv.origin + '/' && !u.startsWith(srv.origin + SUB)) outside.push(`outside the sub-path: ${u}`);
      });
      try {
        await page.goto(srv.origin + '/');
        const f = page.frameLocator('iframe');
        const frame = () => page.frames().find((x) => x !== page.mainFrame())!;
        await expect(f.getByRole('note', { name: 'Demo mode' })).toBeVisible();
        await uiSdkUpgraded(frame());

        await f.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
        await f.getByRole('button', { name: /Assess damage/ }).click();
        const res = f.getByRole('region', { name: 'Assessment', exact: true });
        await expect(res.locator('.route-badge.is-device').first()).toBeVisible();
        await expect(res.getByText(/Synced/)).toBeVisible({ timeout: 8000 });

        await f.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: /Command/ }).click();
        expect(frame().url()).toBe(`${srv.origin}${SUB}index.html#command`);
        await f.getByRole('button', { name: /^Generate/ }).click();
        await expect(f.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });

        await f.getByRole('button', { name: /Print \/ PDF/ }).click();
        const brief = f.getByRole('dialog', { name: 'Briefing to print' });
        await expect(brief).toBeVisible();
        await expect(brief.getByRole('region', { name: 'Briefing preview' })).toContainText('Riverside flood');
        await expect(brief).toContainText('Priority list');
        await expect(brief).toContainText('Demo mode: fictional incident');
        await expect(brief).not.toContainText('Maria');
        if (v.shot) await shot(page, v.shot);
        await brief.getByRole('button', { name: 'Done' }).click();
        await expect(brief).toBeHidden();

        await f.getByRole('button', { name: /Export CSV/ }).click();
        const csv = f.getByRole('dialog', { name: 'Export CSV' });
        await expect(csv.getByRole('textbox', { name: 'CSV export' })).toHaveValue(/^report_id,created_utc,urgency,/);
        await csv.getByRole('button', { name: 'Done' }).click();
        await expect(csv).toBeHidden();

        await f.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: /Hybrid AI/ }).click();
        await expect(f.getByText('Routing right now')).toBeVisible();
        expect(frame().url()).toBe(`${srv.origin}${SUB}index.html#hybrid`);
        // Diagnostics: built inside the frame; copying either works or the text is selected for a manual copy.
        await f.getByRole('button', { name: 'Create report' }).click();
        await expect(f.getByLabel('Diagnostics report')).toContainText('No notes, names, photos, places or report text are included.');
        await f.getByRole('button', { name: 'Copy', exact: true }).click();
        await expect(f.getByText(/^(Copied\.|Copying is blocked here)/)).toBeVisible();
        await f.getByRole('button', { name: 'About this demo' }).click();
        await expect(f.getByRole('dialog', { name: 'About this demo' })).toBeVisible();
        await f.getByRole('button', { name: 'Start exploring' }).click();

        if (v.name === 'same origin') {
          expect(await frame().evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
        }
        const [scroll, inner] = await frame().evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
        expect(scroll, 'no horizontal scrolling').toBeLessThanOrEqual(inner);
        expect(outside).toEqual([]);
        expect(problems).toEqual([]);
      } finally {
        await srv.close();
      }
    });
  }

  // A page opened before a republish asks for files the new version no longer has (the old hashed names).
  for (const v of [
    { name: 'opaque origin', sandbox: 'allow-scripts allow-forms allow-popups', words: "Lantern was updated since this page opened. Reload the page to use this. This browser isn't keeping Lantern's data here, so a reload starts over." },
    { name: 'same origin', sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups', words: 'Lantern was updated since this page opened. Reload the page to use this; saved reports stay on this device.' },
  ]) {
    test(`in a sandboxed frame (${v.name}), code a republish removed: Hybrid AI says to reload the page (no Reload of its own in a frame), and only promises what this frame keeps`, async ({ page }) => {
      const srv = await embedServer(v.sandbox, /\/assets\/HybridView-[^/]*\.js$/);
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
      try {
        await page.goto(srv.origin + '/');
        const f = page.frameLocator('iframe');
        await expect(f.getByRole('note', { name: 'Demo mode' })).toBeVisible();
        await f.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: /Hybrid AI/ }).click();
        const line = f.getByRole('alert').filter({ hasText: 'Lantern was updated since this page opened.' });
        await expect(line).toHaveText(v.words);
        await expect(line.getByRole('button')).toHaveCount(0);
        await expect(f.getByText("Hybrid AI couldn't load (no connection?).")).toHaveCount(0);
        expect(problems).toEqual([]);
      } finally {
        await srv.close();
      }
    });
  }
});

test.describe('printable SITREP briefing', () => {
  test.use({ viewport: { width: 1100, height: 1400 }, deviceScaleFactor: 1 });

  test('Print / PDF prints only a one-page de-identified briefing', async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __prints: number }).__prints = 0;
      window.print = () => void ((window as unknown as { __prints: number }).__prints += 1);
    });
    const w = await open(page, '#command');
    await expect(page.getByRole('button', { name: /Print \/ PDF/ })).toHaveCount(0); // nothing to print yet
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(page.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: /Print \/ PDF/ }).click();
    expect(await page.evaluate(() => (window as unknown as { __prints: number }).__prints)).toBe(1);

    await page.emulateMedia({ media: 'print', colorScheme: 'light' });
    const brief = page.locator('.print-brief');
    await expect(brief).toBeVisible();
    await expect(page.locator('.kpis')).toBeHidden();
    await expect(page.getByRole('navigation', { name: 'Views' })).toBeHidden();
    await expect(brief).toContainText('Riverside flood');
    await expect(brief).toContainText('Priority actions');
    await expect(brief).toContainText('Demo mode: fictional incident');
    await expect(brief.locator('.pb__table tbody tr').first()).toContainText('Oak Avenue');
    await expect(brief).not.toContainText('Maria');
    await page.screenshot({ path: path.join(OUT, 'sitrep-briefing-print.png'), fullPage: true });
    await page.pdf({ path: path.resolve(process.cwd(), 'docs', 'sample-sitrep-briefing.pdf'), format: 'Letter', printBackground: true });
    expect(w.problems).toEqual([]);
  });
});

test.describe('desktop (1440 × 900)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

  test("the tour's last step lands on the receipts here too, under the sticky header", async ({ page }) => {
    const w = await open(page);
    await stepFourLands(page, 'en');
    expect(w.problems).toEqual([]);
  });

  test('after a reload before step 4, the last step lands on the privacy ledger here too', async ({ page }) => {
    const w = await open(page);
    await stepFourAfterReload(page, 'en');
    expect(w.problems).toEqual([]);
  });

  test('the same demo build on a desktop browser', async ({ page }) => {
    const w = await open(page);
    await expect(page.getByRole('region', { name: 'Quick tour' })).toContainText('Step 1 of 4');
    await expect(page.getByRole('button', { name: 'Cambiar la interfaz a español' })).toBeInViewport({ ratio: 1 }); // run 112: the EN/ES switch, on the first screen
    await shot(page, 'demo-desktop-tour');
    // The tour's lead is the hybrid split, side by side: on the device (0 B sent, where Gemini Nano
    // runs), and to the cloud (what crosses, and why). The card on the right says which devices run
    // it, and leaves its own two halves to the lead (they show once the tour steps aside).
    const lanes = page.getByRole('list', { name: 'What stays on the device, and what goes to the cloud' }).getByRole('listitem');
    await expect(lanes.first()).toHaveText('On the device · 0 B sent Gemini Nano (in desktop Chrome) reads the photo and the note, even with no signal.', { useInnerText: true });
    await expect(lanes.last()).toContainText("To the cloud · de-identified lines Gemini in the cloud reads every team's lines and writes the coordinator's big picture", { useInnerText: true });
    await expect(lanes.last()).toContainText('Photos go only with a yes.', { useInnerText: true });
    const [l, r] = await lanes.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((b) => ({ x: b.x, y: b.y, bottom: b.bottom })));
    expect(r.x, 'the two lanes side by side').toBeGreaterThan(l.x + 200);
    expect(Math.abs(r.y - l.y)).toBeLessThan(1);
    expect(Math.max(l.bottom, r.bottom), 'in the first screen').toBeLessThan(page.viewportSize()!.height);
    // What it is for, answered on the first look (run 46): the report the queue ranks first, by the lead.
    // Run 48: the lead (what changes for the person) is two lines at 1440, and whether the line still fits
    // beside it turns on a few px of the system font, so either place passes: beside it, or right under it.
    const first = page.locator('.tour__first');
    await expect(first).toHaveText('First in the queue now: CRITICAL Oak Avenue · someone trapped', { useInnerText: true });
    const [lead, top] = [await page.locator('.tour__what').boundingBox(), await first.boundingBox()];
    const beside = Math.abs(top!.y - lead!.y) < 4;
    const under = Math.abs(top!.y - (lead!.y + lead!.height)) < 6;
    expect(beside || under, 'beside the lead or right under it').toBe(true);
    await expect(page.locator('#hero .hero__device')).toBeInViewport();
    await expect(page.locator('#hero .hero__device')).toContainText('Gemini Nano runs in desktop Chrome, on a laptop or a Windows tablet.');
    await expect(page.locator('#hero .hero__device')).toContainText('This demo simulates it on any screen.');
    await expect(page.getByRole('list', { name: 'Where the AI runs' })).toHaveCount(0);
    // One counter: the ring is an arc, and the step's title isn't repeated under the stepper's label.
    await expect(page.locator('.tour__ring text')).toHaveCount(0);
    await expect(page.locator('.tour__now h3')).toHaveCSS('position', 'absolute');
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).getByText('Major', { exact: true })).toBeVisible();
    // Assess sits below the fold under the tour; the result's title is then above the screen. It fits
    // from the top of the page, so the page goes back up: the tour, now on step 2, beside the result,
    // nothing cut by the sticky header.
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 4000 }).toBe(0);
    await expect(page.getByRole('region', { name: 'Quick tour' })).toContainText('Step 2 of 4');
    // Run 106: the bad night fills the header's empty middle, beside the title, so step 2 is no taller and the card's
    // receipt below still fits whole (checked just after).
    const [heading, night] = [await page.locator('.tour__heading').boundingBox(), await page.locator('.tour__night summary').boundingBox()];
    expect(Math.abs(night!.y - heading!.y)).toBeLessThan(8);
    expect(night!.x).toBeGreaterThan(heading!.x + heading!.width);
    expect(night!.height).toBeLessThanOrEqual(heading!.height + 1);
    await expect(result(page).locator('.route-badge.is-device').first()).toBeInViewport();
    // Online, the simulated sync lands within seconds: shoot the settled state, not "waiting to sync".
    await expect(result(page).getByText('Synced', { exact: true })).toBeVisible();
    // The whole card shows with the page at its top, its route receipt included (run 13).
    await expect(result(page).locator('.receipt').first()).toBeInViewport({ ratio: 1 });
    expect(new Set(await result(page).locator('.facts > div').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)))).size).toBe(1); // one row
    await shot(page, 'demo-desktop-field');
    await page.getByRole('region', { name: 'Quick tour' }).getByRole('button', { name: 'Minimize the tour' }).click();
    await tab(page, 'Command');
    // Two columns: the queue on the left; the SITREP on the right with the map right under it.
    const box = (sel: string) => page.locator(sel).evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left, top: r.top, bottom: r.bottom }; });
    const [queue, sitrep, map] = [await box('.priority'), await box('.sitrep'), await box('.map-card')];
    expect(queue.x).toBeLessThan(sitrep.x);
    expect(Math.abs(queue.top - sitrep.top)).toBeLessThan(2);
    expect(map.top - sitrep.bottom).toBeLessThan(24);
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(page.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
    await shot(page, 'demo-desktop-command', true);
    await noSideScroll(page);
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  test('the SITREP drill (run 49): the cloud loses its signal partway, Gemini Nano on the device takes over, and both legs are in the receipt', async ({ page }) => {
    const w = await open(page, '#command');
    const tour = page.getByRole('region', { name: 'Quick tour' });
    if (await tour.getByRole('button', { name: 'Minimize the tour' }).isVisible()) await tour.getByRole('button', { name: 'Minimize the tour' }).click();
    const card = page.locator('#sitrep');
    await card.getByRole('button', { name: 'Drill: lose the signal while it writes' }).click();
    const strip = card.locator('.takeover');
    // While it happens: the cloud's leg is cut (said as a drill), and the device is redrafting.
    await expect(strip).toContainText(/Cloud: signal lost after [\d.]+ ?m?s \(scripted drill\)/, { timeout: 10_000 });
    await expect(strip).toContainText('Scripted AI on this device is redrafting it, in place of Gemini Nano');
    await expect(strip).toContainText('The cloud’s half-written draft was dropped; nothing else left this device.');
    // Done: the report is the device's, and the receipt holds both legs, the cut one marked as the drill.
    await expect(card.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
    await expect(strip).toContainText('Redrafted on this device by scripted AI, in place of Gemini Nano');
    await expect(card.locator('.sitrep__out .route-badge.is-device').first()).toBeVisible();
    const receipt = card.locator('.sitrep__out .receipt');
    await receipt.getByRole('button', { name: /Route receipt/ }).click();
    const legs = receipt.locator('.receipt__attempts li');
    await expect(legs).toHaveCount(2);
    await expect(legs.first()).toHaveClass(/fail/);
    await expect(legs.first()).toContainText('Signal cut on purpose (drill).');
    await expect(legs.last()).toHaveClass(/ok/);
    await expect(legs.last()).toContainText('0 B out');
    await expect(card.getByRole('button', { name: 'Drill: lose the signal while it writes' })).toBeVisible(); // one-shot, and offered again
    // The shot (gallery 07): the card's top near the top of the screen, the strip and the redrafted report under it.
    await card.evaluate((el) => {
      const bar = (document.querySelector('.topbar') as HTMLElement).offsetHeight;
      window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - bar - 16, behavior: 'instant' });
    });
    await expect(strip).toBeInViewport({ ratio: 1 });
    await shot(page, 'demo-desktop-takeover');
    await noSideScroll(page);
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  // Run 56: SUBMISSION's three pictures, from the build the film records and in the film's order: James's
  // report at the door with no signal, the team's queue once it syncs, and the cloud's report with the
  // payload open at his line (the only line this device made, among the demo's fictional teams). Each is
  // cropped under the sticky header, at the size the write-up shows it.
  test('the rescue in three pictures for the write-up: the result at the door, the queue, the cloud report', async ({ page }) => {
    const w = await open(page);
    // Hidden, not minimized: the minimized tour floats over the bottom of the page.
    await page.getByRole('region', { name: 'Quick tour' }).getByRole('button', { name: 'Hide the tour' }).click();
    await expect(page.getByRole('region', { name: 'Quick tour' })).toHaveCount(0);
    await tab(page, 'Hybrid AI');
    const story = async (name: string, top: Locator, last: Locator = top, pad = 0) => {
      await top.evaluate((el) => {
        const bar = (document.querySelector('.topbar') as HTMLElement).offsetHeight;
        window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - bar - 16, behavior: 'instant' });
      });
      const [a, b] = [(await top.boundingBox())!, (await last.boundingBox())!];
      const height = b.y + b.height + pad - a.y;
      expect(a.y + height, `${name} fits the screen`).toBeLessThanOrEqual(page.viewportSize()!.height);
      // Run 76: a toast (bottom centre, fixed) sat over the SITREP's last line in picture 24; the pictures leave toasts out.
      await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'disabled', clip: { x: a.x, y: a.y, width: a.width, height }, style: '.toasts { visibility: hidden !important; }' });
    };
    await page.getByLabel(/Simulate offline/).check();
    await tab(page, 'Field');
    await page.getByLabel('Field note').fill('neighbors say James (64) trapped upstairs!! back of house partly collapsed, strong gas smell');
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
    await expect(page.getByLabel('Street or landmark')).toHaveValue('27 Hawthorn Drive');
    await page.getByRole('button', { name: /Assess damage/ }).click();
    const card = result(page);
    await expect(card.locator('.result__top .route-alt')).toHaveText(/^Cloud\s·\sno\ssignal\s·\swould\ssend\s[\d.]+\sKB\swith\sthe\sphoto$/);
    await expect(card.getByText(/waiting to sync/)).toBeVisible();
    await scrollSettled(page);
    await story('22-story-at-the-door', card);
    await tab(page, 'Hybrid AI');
    await page.getByLabel(/Simulate offline/).uncheck();
    await expect(page.getByText('All synced')).toBeVisible({ timeout: 5000 });
    await tab(page, 'Command');
    const rows = page.locator('#priority .prio__item');
    await expect(rows.first()).toContainText('Hawthorn Drive');
    await expect(rows.first().locator('.prio__arrival')).toHaveText([/No signal/, /Arrived after \d+ others/]);
    // The rescue's row alone: the demo's R02, Oak Avenue, is another trapped person in a collapsed house
    // with gas, and beside the rescue the two rows read alike at a glance.
    await story('23-story-team-queue', page.locator('#priority'), rows.first(), 6);
    const sitrep = page.locator('#sitrep');
    await sitrep.getByRole('button', { name: /Preview exactly what the model receives/ }).click();
    await expect(sitrep.locator('mark.payload__mine')).toHaveCount(1);
    await expect(sitrep.locator('mark.payload__mine')).toContainText('area: Hawthorn Drive | needs: trapped');
    await sitrep.getByRole('button', { name: /^Generate/ }).click();
    await expect(sitrep.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
    await expect(sitrep.locator('.sitrep__out ol li').first()).toContainText('Hawthorn Drive');
    await story('24-story-cloud-sitrep', sitrep, sitrep.locator('.sitrep__out ol li').first(), 6);
    expect(w.external).toEqual([]);
    expect(w.problems).toEqual([]);
  });

  // 30 px: inside the band the reveal once checked (8-60 px under the header). 63 px: where scroll
  // anchoring left the page in a full-suite run after the first screen got shorter, just past that band.
  for (const under of [30, 63])
  test(`a result that lands ${under} px below the sticky header still takes the page to the top`, async ({ page }) => {
    const w = await open(page);
    // Where the result card sits on this layout: assess once from the top of the page.
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(result(page).getByText('Major', { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 4000 }).toBe(0);
    const [resultTop, barHeight] = await page.evaluate(() => [
      window.scrollY + document.getElementById('result')!.getBoundingClientRect().top,
      (document.querySelector('.topbar') as HTMLElement).offsetHeight,
    ]);
    // Next house: scroll so its result starts `under` px below the sticky header (title showing, the
    // tabs and the tour above it cut off), then press Assess without letting the test runner scroll for us.
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
    await expect(page.locator('#assess-submit')).toBeEnabled();
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), resultTop - barHeight - under);
    await page.locator('#assess-submit').evaluate((b: HTMLButtonElement) => b.click());
    await expect(result(page)).toContainText('Large oak fell on the roof'); // the new report's note
    // At the top, give or take the 1 px a fractional layout can leave (seen once under load); the tabs check below is the point.
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 4000 }).toBeLessThanOrEqual(1);
    await expect(page.getByRole('navigation', { name: 'Views' })).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#result-title')).toBeInViewport();
    expect(w.problems).toEqual([]);
  });
});
