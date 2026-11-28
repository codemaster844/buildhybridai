import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { NOTES } from './harness';
import { assess, boot, fixture, hideTour, openTab } from './helpers';

/**
 * Regenerates docs/screenshots/*.png from the production build:
 *   npx playwright install chromium && npm run screenshots
 * Model output is scripted (see harness.ts), so images are deterministic. Firestore is the local
 * emulator (`npm run screenshots` starts it and builds with VITE_USE_EMULATORS=true; Java 11+), so
 * the device's writes are acknowledged and an online shot reads *All synced*, as on a real project.
 * The harness still answers sign-in (its unsigned token, which the emulator accepts). Without the
 * emulator every write would wait forever and an online shot would say *5 waiting to sync*.
 */
const OUT = path.resolve(process.cwd(), 'docs', 'screenshots');
mkdirSync(OUT, { recursive: true });
const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST;
/**
 * Waits until the emulator has acknowledged every write. Called after each write and before a test
 * places the page: on a phone the header's status row is two lines while anything waits to sync and
 * one when all is synced, and the app scrolls to make up for it (`useSteadyBelow`), so a write
 * acknowledged after the page was placed would move the shot.
 */
const synced = (page: Page) => expect(page.locator('.topbar')).toContainText(/All synced|Sincronizado/, { timeout: 15_000 });
async function shot(page: Page, name: string, fullPage = false) {
  // An online shot shows what a real project shows: nothing left waiting to sync. This also catches
  // a build made without the emulator flag (its writes go nowhere).
  if (await page.evaluate(() => navigator.onLine)) await synced(page);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'disabled', fullPage });
}

test.beforeAll(() => {
  if (!EMULATOR) throw new Error('Run the screenshots with `npm run screenshots`: they need the local Firestore emulator it starts.');
});

// The incident id and the volunteer are the same in every test: start each one from an empty database.
test.beforeEach(async () => {
  const res = await fetch(`http://${EMULATOR}/emulator/v1/projects/demo-lantern/databases/(default)/documents`, { method: 'DELETE' });
  expect(res.ok).toBe(true);
});

// A test's last write has to reach the emulator before the next test empties it: one still in flight when the page
// closed landed after that DELETE (run 79: the slow-first-run test's stopped report showed up in shot 20's My reports,
// about 1 run in 8). So an online page waits for *All synced* before it closes; a wait only, it never fails a test.
test.afterEach(async ({ page }) => {
  if (!(await page.evaluate(() => navigator.onLine).catch(() => false))) return;
  await page.locator('.topbar').getByText(/All synced|Sincronizado/).first().waitFor({ timeout: 15_000 }).catch(() => {});
});

// Feature screenshots show the app as a returning user sees it; '13-first-visit-tour' shows the tour.
test.beforeEach(async ({ page }, info) => {
  if (!/quick tour/i.test(info.title)) await hideTour(page);
});

const INCIDENT = 'Riverside flood — Nov 14';
const HOME = { latitude: 40.8506, longitude: -74.1365 };
const near = (dLat: number, dLng: number) => ({ latitude: HOME.latitude + dLat, longitude: HOME.longitude + dLng });

/**
 * Oak Avenue's note (run 56): someone trapped there too, so before the rescue arrives the queue and the
 * coordinator's shots still put a trapped person first (gallery 05's caption), but not a copy of James's
 * note: with the same note its row read word for word like the rescue's in shot 21 and the thumbnail.
 * It ranks between the rescue (Destroyed, gas, collapse: 18) and Elm Street (13): Major, trapped, smoke.
 */
const OAK_AVENUE = 'Roof caved in over the back bedroom. An older man is stuck there; neighbors can hear him. Smell of smoke.';

async function seed(page: Page, context: BrowserContext) {
  await context.grantPermissions(['geolocation']);
  await assess(page, { note: OAK_AVENUE, area: 'Oak Avenue', photo: 'tree', gps: near(0.004, -0.006), context });
  await assess(page, { note: NOTES.basement, area: 'River Road', gps: near(-0.003, 0.002), context });
  await assess(page, { note: NOTES.shingles, area: 'Birch Lane', photo: 'shingles', gps: near(0.001, 0.007), context });
  await assess(page, { note: NOTES.tree, area: 'Maple Court', gps: near(-0.005, -0.003), context });
  await synced(page);
}

test('desktop walkthrough', async ({ page, context }) => {
  test.setTimeout(120_000);
  const { problems } = await boot(page, { device: 'available', deviceLatency: 400, cloudLatency: 900, incidentName: INCIDENT });
  await seed(page, context);

  // 1. Live on-device extraction while typing, before anything is submitted.
  await page.locator('input[type=file]').setInputFiles(fixture('flood'));
  await page.getByLabel('Field note').fill(NOTES.flood);
  await page.getByLabel('Street or landmark').fill('412 Elm Street');
  await expect(page.getByText(/redacted before sending/)).toBeVisible();
  // Back to the top, as a volunteer scrolls up to start the next home; the wheel also ends the
  // app's own scroll to the last seeded result, so the shot doesn't depend on timing.
  await page.mouse.wheel(0, -5000);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await shot(page, '01-field-live-extraction');

  // 2. The on-device result with its route receipt.
  await page.getByRole('button', { name: /Assess damage/ }).click();
  await expect(page.getByLabel('Field note')).toHaveValue('', { timeout: 20_000 });
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(result.getByText('Major', { exact: true })).toBeVisible();
  await synced(page);
  await result.getByRole('button', { name: /Route receipt/ }).click();
  // The result's reveal takes the page to its top (see shot 6); the wheel ends its look loop.
  await page.mouse.wheel(0, -5000);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await shot(page, '02-field-on-device-result');

  // 3. Command view with a streamed cloud SITREP.
  await openTab(page, 'Command');
  await page.getByRole('button', { name: /Preview exactly what the model receives/ }).click();
  await page.getByRole('button', { name: /^Generate/ }).click();
  await expect(page.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
  await synced(page); // the SITREP is saved too
  // A full-page shot: from the top, so the sticky header sits there (Generate may have brought the
  // report up; the wheel ends that scroll's settle loop).
  await page.mouse.wheel(0, -5000);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await shot(page, '03-command-sitrep', true);

  // 4. Hybrid inspector: device, privacy ledger, live route matrix, Remote Config policy.
  await openTab(page, 'Hybrid AI');
  await expect(page.getByText('Routing right now')).toBeVisible();
  await shot(page, '04-hybrid-inspector', true);

  // 5. Airplane mode: same matrix, routes flip; assessment still works on-device.
  await page.context().setOffline(true);
  await expect(page.getByText('Offline', { exact: true }).first()).toBeVisible();
  await shot(page, '05-hybrid-offline-routes');
  await openTab(page, 'Field');
  // The gallery hero and the Devpost thumbnail crop this result, so it is the rescue the video and
  // SUBMISSION follow (run 40): James trapped at 27 Hawthorn Drive, read offline, the name to redact.
  await assess(page, { note: NOTES.trapped, area: '27 Hawthorn Drive', photo: 'tree' });
  await expect(page.getByText(/waiting to sync/).first()).toBeVisible();
  // On a laptop the result's reveal takes the page to its top within 700 ms (a run-14 probe: 3 takes
  // in 6 start 39 px down, all 6 at 0 by 700 ms and still at 3 s). A shot taken before that cuts the
  // header, and waiting for 250 ms of stillness can land between the reveal's looks, so go there with
  // the wheel, which also ends the look loop.
  await page.mouse.wheel(0, -5000);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await shot(page, '06-field-offline-on-device');
  await page.context().setOffline(false);

  // 21. What that report is for (run 46): back online, the team's queue puts it first, Critical, above
  // Oak Avenue (someone trapped there too, an earlier report) and the rest, with its street and no house
  // number. The Devpost thumbnail crops this row: the outcome, before how.
  await synced(page);
  await openTab(page, 'Command');
  const top = page.locator('#priority .prio__item').first();
  await expect(top).toContainText('Hawthorn Drive');
  await expect(top).toContainText('Person trapped');
  await expect(top).not.toContainText(/\b27\b|James/);
  await expect(top).toHaveClass(/prio--critical/);
  // Run 54: it reached the team last (the emulator's server time for the write), and says so on its row.
  await expect(top.locator('.prio__arrival')).toHaveText([/No signal/, /Arrived after 5 others/]);
  await expect(page.locator('#priority .prio__arrival', { hasText: /Arrived after/ })).toHaveCount(1);
  await expect(page.locator('#priority .prio__item').nth(1)).toContainText('Oak Avenue');
  // Run 56: the coordinator writes the report again now the rescue is in, so the report beside the queue
  // agrees with it (shot 3's was written before it arrived; its R01 was Oak Avenue).
  const sitrep = page.locator('#sitrep');
  await sitrep.getByRole('button', { name: /^Generate/ }).click();
  await expect(sitrep.locator('ol li').first()).toContainText('Hawthorn Drive', { timeout: 20_000 });
  await expect(sitrep.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
  await synced(page);
  // The queue's heading just under the sticky header, as a coordinator scrolls to it.
  await page.mouse.wheel(0, -5000);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await page.locator('#priority').evaluate((el) => window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 96, behavior: 'instant' }));
  await shot(page, '21-command-rescue-queue');

  expect(problems).toEqual([]);
});

test('consent before a photo leaves the device', async ({ page }) => {
  const { problems } = await boot(page, { device: 'unsupported', incidentName: INCIDENT });
  await page.locator('input[type=file]').setInputFiles(fixture('tree'));
  await page.getByLabel('Field note').fill(NOTES.trapped);
  await page.getByRole('button', { name: /Assess damage/ }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await shot(page, '07-consent-dialog');
  await page.getByRole('alertdialog').getByRole('button', { name: /Keep on device/ }).click();
  expect(problems).toEqual([]);
});

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  test('field view on a phone', async ({ page }) => {
    const { problems } = await boot(page, { device: 'available', deviceLatency: 300, incidentName: INCIDENT });
    await assess(page, { note: NOTES.flood, area: 'Elm Street', photo: 'flood' });
    await synced(page);
    await page.getByRole('region', { name: 'Assessment', exact: true }).scrollIntoViewIfNeeded();
    await shot(page, '08-mobile-result');
    expect(problems).toEqual([]);
  });

  test('route receipt on a phone: where it ran, why, and 0 B sent', async ({ page }) => {
    const { problems, cloudCalls } = await boot(page, { device: 'available', deviceLatency: 300, incidentName: INCIDENT });
    await assess(page, { note: NOTES.flood, area: 'Elm Street', photo: 'flood' });
    await synced(page);
    const result = page.getByRole('region', { name: 'Assessment', exact: true });
    await result.getByRole('button', { name: /Route receipt/ }).click();
    await expect(result.getByText(/Why:/)).toBeVisible();
    await result.getByText(/Why:/).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shot(page, '16-mobile-route-receipt');
    expect(cloudCalls).toHaveLength(0);
    expect(problems).toEqual([]);
  });

  test('coordinator on a phone: a cloud SITREP from de-identified lines', async ({ page }) => {
    // Run 65: a phone has no Gemini Nano, so this one has none either: the hero's inset, tagged *Phone*,
    // must not offer the drill or say Gemini Nano runs the report here. Its photos go after a yes.
    const { problems } = await boot(page, { device: 'unsupported', cloudLatency: 700, incidentName: INCIDENT });
    // The gallery hero's inset: the cloud's first action is the rescue its main screen (shot 06) triages.
    await assess(page, { note: NOTES.trapped, area: '27 Hawthorn Drive', photo: 'tree', consent: 'once' });
    await assess(page, { note: NOTES.flood, area: 'Elm Street', photo: 'flood', consent: 'once' });
    await assess(page, { note: NOTES.shingles, area: 'Birch Lane', photo: 'shingles', consent: 'once' });
    await openTab(page, 'Command');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(page.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
    await synced(page);
    const sitrep = page.locator('.sitrep');
    await expect(sitrep.locator('.route-badge.is-cloud').first()).toBeVisible();
    await sitrep.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.evaluate(() => window.scrollBy(0, -12));
    await shot(page, '17-mobile-command-sitrep');
    expect(problems).toEqual([]);
  });

  test('Spanish interface on a phone: note read on-device, English report for the coordinator', async ({ page }) => {
    const { problems, cloudCalls } = await boot(page, { device: 'available', deviceLatency: 300, incidentName: INCIDENT });
    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click(); // also switches the note to Spanish
    await page.getByRole('button', { name: /Casa inundada \(dibujo\)/ }).click();
    await expect(page.getByLabel('Nota de campo')).toHaveValue(/Doña Rosa/);
    await page.getByLabel('Calle o punto de referencia').fill('Calle Olmo 412');
    await page.getByRole('button', { name: /Evaluar daños/ }).click();
    const result = page.getByRole('region', { name: 'Evaluación', exact: true });
    await expect(result.getByText('Daño mayor', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(result).not.toContainText('Rosa');
    await synced(page);
    await page.mouse.wheel(0, 1); // ends the reveal's settle loop, so the shot doesn't depend on timing
    await page.locator('#result').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await shot(page, '10-mobile-spanish-result');
    expect(cloudCalls).toHaveLength(0);
    expect(problems).toEqual([]);
  });

  test('consent and the Hybrid AI tab on a phone', async ({ page }) => {
    const { problems } = await boot(page, { device: 'unsupported', cloudLatency: 400, incidentName: INCIDENT });
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await shot(page, '11-mobile-consent');
    await page.getByRole('alertdialog').getByRole('button', { name: /Send photo/ }).click();
    await expect(page.getByRole('region', { name: 'Assessment', exact: true }).locator('.route-badge.is-cloud').first()).toBeVisible({ timeout: 20_000 });
    await synced(page);
    await openTab(page, 'Hybrid AI');
    await expect(page.getByText('Routing right now')).toBeVisible();
    await shot(page, '12-mobile-hybrid');
    expect(problems).toEqual([]);
  });

  test('a slow first on-device run on a phone-sized window: where it runs, for how long, and a way out', async ({ page }) => {
    test.setTimeout(90_000);
    const { problems, cloudCalls } = await boot(page, { device: 'available', deviceLatency: 25_000, incidentName: INCIDENT });
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    const stop = page.getByRole('button', { name: /Save for later/ });
    await expect(stop).toBeVisible({ timeout: 20_000 });
    await page.locator('.assess__submit').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shot(page, '14-mobile-slow-first-run');
    await stop.click();
    await expect(page.getByRole('region', { name: 'Assessment', exact: true })).toContainText('Stopped by you');
    expect(cloudCalls).toHaveLength(0);
    expect(problems).toEqual([]);
  });

  test('a phone has no on-device model: the photo goes once, after a yes, and the receipt says why', async ({ page }) => {
    const { problems, cloudCalls } = await boot(page, { device: 'unsupported', cloudLatency: 400, incidentName: INCIDENT });
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: /Send photo once/ }).click();
    const result = page.getByRole('region', { name: 'Assessment', exact: true });
    await expect(result.locator('.route-badge.is-cloud').first()).toBeVisible({ timeout: 20_000 });
    await synced(page);
    await result.getByRole('button', { name: /Route receipt/ }).click();
    await expect(result.getByText(/Why:/)).toBeVisible();
    await page.mouse.wheel(0, 1);
    await result.getByText(/Why:/).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shot(page, '20-mobile-cloud-receipt');
    expect(cloudCalls.length).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  test('a busy cloud on a phone: saved, said plainly, retried by itself', async ({ page }) => {
    const { problems } = await boot(page, { device: 'unsupported', cloud: 'busy-once', cloudLatency: 300, incidentName: INCIDENT });
    await page.getByRole('button', { name: /Missing shingles \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    // The automatic retry needs leave to send: a one-time yes covers one send (then the card says to press Try now).
    await page.getByRole('alertdialog').getByRole('button', { name: 'Allow for this session' }).click();
    const result = page.getByRole('region', { name: 'Assessment', exact: true });
    await expect(result).toContainText('The cloud AI is busy (too many requests right now). Saved; Lantern retries by itself.');
    await expect(result).toContainText(/Next automatic try in \d+\ss\./);
    await synced(page);
    await page.locator('#result').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await shot(page, '15-mobile-busy-cloud');
    expect(problems).toEqual([]);
  });
});

// Gemini Nano runs in desktop Chrome (Windows, macOS, Linux, or a Chromebook Plus), so the field device for on-device AI is a
// laptop or a Windows tablet: here a tablet in portrait. The phone shots above show on-device results only
// for the tests; the gallery puts phones only where a phone really is: consent, the cloud, the queue.
test.describe('tablet', () => {
  test.use({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, hasTouch: true });

  test('offline in Spanish on a tablet: the note read on-device, 0 B sent, waiting to sync', async ({ page }) => {
    const { problems, cloudCalls } = await boot(page, { device: 'available', deviceLatency: 300, incidentName: INCIDENT });
    await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click(); // also switches the note to Spanish
    await page.context().setOffline(true);
    await expect(page.getByText('Sin conexión', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: /Casa inundada \(dibujo\)/ }).click();
    await expect(page.getByLabel('Nota de campo')).toHaveValue(/Doña Rosa/);
    await page.getByLabel('Calle o punto de referencia').fill('Calle Olmo 412');
    await page.getByRole('button', { name: /Evaluar daños/ }).click();
    const result = page.getByRole('region', { name: 'Evaluación', exact: true });
    await expect(result.getByText('Daño mayor', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(result).not.toContainText('Rosa');
    await expect(result.getByText(/por sincronizar/).first()).toBeVisible();
    await result.getByRole('button', { name: /Recibo de ruta/ }).click();
    await expect(result.getByText(/Por qué:/)).toBeVisible();
    await page.mouse.wheel(0, 1); // ends the reveal's settle loop, so the shot doesn't depend on timing
    await page.locator('#result').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.evaluate(() => window.scrollBy(0, -12));
    await shot(page, '18-tablet-offline-spanish');
    expect(cloudCalls).toHaveLength(0);
    await page.context().setOffline(false);
    expect(problems).toEqual([]);
  });

  test('a slow first Gemini Nano run on a tablet: where it runs, for how long, and a way out', async ({ page }) => {
    test.setTimeout(90_000);
    const { problems, cloudCalls } = await boot(page, { device: 'available', deviceLatency: 25_000, incidentName: INCIDENT });
    await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
    await page.getByRole('button', { name: /Assess damage/ }).click();
    const stop = page.getByRole('button', { name: /Save for later/ });
    await expect(stop).toBeVisible({ timeout: 20_000 });
    await page.locator('.assess__submit').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shot(page, '19-tablet-slow-first-run');
    await stop.click();
    await expect(page.getByRole('region', { name: 'Assessment', exact: true })).toContainText('Stopped by you');
    expect(cloudCalls).toHaveLength(0);
    expect(problems).toEqual([]);
  });
});

test('first visit: the quick tour, with Gemini Nano built into Chrome but not downloaded yet', async ({ page }) => {
  const { problems } = await boot(page, { device: 'downloadable', incidentName: INCIDENT });
  await expect(page.getByRole('region', { name: 'Quick tour' })).toContainText('Download Gemini Nano');
  await shot(page, '13-first-visit-tour');
  expect(problems).toEqual([]);
});

test.describe('light theme', () => {
  test.use({ colorScheme: 'light' });
  test('command view in light mode', async ({ page }) => {
    const { problems } = await boot(page, { device: 'available', deviceLatency: 300, cloudLatency: 600, incidentName: INCIDENT });
    await assess(page, { note: NOTES.flood, area: 'Elm Street' });
    await assess(page, { note: NOTES.shingles, area: 'Birch Lane' });
    await openTab(page, 'Command');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(page.getByRole('heading', { name: 'Gaps & caveats' })).toBeVisible({ timeout: 20_000 });
    await synced(page);
    await shot(page, '09-command-light');
    expect(problems).toEqual([]);
  });
});
