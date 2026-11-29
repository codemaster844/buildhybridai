import { readFile, writeFile } from 'node:fs/promises';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { installHarness, NOTES } from './harness';
import { assess, boot, fixture, openTab } from './helpers';

/** Records every value of aria-disabled a button with this text takes inside `scope` from now on. */
async function watchBusy(page: Page, scope: string, text: string): Promise<() => Promise<string[]>> {
  await page.evaluate(
    ([sel, t]) => {
      const seen: string[] = [];
      (window as unknown as { __busy: string[] }).__busy = seen;
      const root = document.querySelector(sel)!;
      const look = () => {
        const b = [...root.querySelectorAll('button')].find((x) => x.textContent?.includes(t));
        const v = b ? (b.getAttribute('aria-disabled') ?? 'none') : 'gone';
        if (seen[seen.length - 1] !== v) seen.push(v);
      };
      look();
      new MutationObserver(look).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-disabled', 'disabled'] });
    },
    [scope, text],
  );
  return () => page.evaluate(() => (window as unknown as { __busy: string[] }).__busy);
}

/** Counts how many times a button with this text is added to the page (call before boot or the change). */
async function watchFor(page: Page, text: string): Promise<() => Promise<number>> {
  await page.addInitScript((t) => {
    const w = window as unknown as { __seen?: number };
    w.__seen = 0;
    let was = false;
    const look = () => {
      const now = [...document.querySelectorAll('button')].some((b) => b.textContent?.includes(t));
      if (now && !was) w.__seen = (w.__seen ?? 0) + 1;
      was = now;
    };
    document.addEventListener('DOMContentLoaded', () => new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true }));
  }, text);
  return () => page.evaluate(() => (window as unknown as { __seen?: number }).__seen ?? -1);
}

/**
 * Behaviour tests on the production build. The browser model and Google endpoints are simulated
 * (see harness.ts); everything else — Firebase SDKs, routing, consent, redaction, offline
 * persistence, the UI — is the real app.
 */

test('on-device: photo + note assessed by Gemini Nano, nothing sent to the cloud', async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'available' });

  // Built-in sample photo (public/samples), re-encoded on-device like a camera photo.
  await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
  await expect(page.getByRole('list', { name: 'Selected photos' }).getByRole('img')).toHaveCount(1);
  await page.getByLabel('Field note').fill(NOTES.flood);
  // Live on-device extraction while typing, including the name it will redact.
  await expect(page.getByText(/redacted before sending/)).toBeVisible();
  await page.getByLabel('Street or landmark').fill('412 Elm Street');
  await expect(page.locator('#new-assessment .plan-hint')).toHaveClass(/is-device/);

  await page.getByRole('button', { name: /Assess damage/ }).click();
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(result.getByText('Major', { exact: true })).toBeVisible();
  await expect(result.locator('.route-badge.is-device').first()).toBeVisible();
  // Assess is disabled once the form clears: focus goes to the result, not to the page.
  await expect(page.locator('#result-title')).toBeFocused();
  await expect(result).toContainText('Power-dependent medical');
  await expect(result).not.toContainText('Maria');
  await expect(result).not.toContainText('412 Elm');

  expect(cloudCalls, 'no request may reach the cloud model').toHaveLength(0);

  await openTab(page, 'Hybrid AI');
  const ledger = page.locator('#ledger');
  await expect(ledger.locator('.ledger__num').nth(0)).toHaveText('1'); // photos analyzed on device
  await expect(ledger.locator('.ledger__num').nth(1)).toHaveText('0'); // photos sent to cloud
  expect(problems).toEqual([]);
});

test('a saved report opens: its photo decoded from this device, the note as typed beside what the team gets; Command opens it too', async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'available' });
  await assess(page, { note: NOTES.flood, area: '412 Elm Street', photo: 'flood' });
  const row = page.locator('#my-reports .report-row').first();
  await row.click();
  const sheet = page.getByRole('dialog', { name: 'Elm Street' });
  const img = sheet.getByRole('img', { name: 'Photo 1 of 1' });
  await expect(img).toBeVisible();
  expect(await img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  await expect(sheet.locator('.detail__note').first()).toHaveText(NOTES.flood);
  await expect(sheet.locator('.detail__note.is-redacted')).toContainText('[person]');
  await expect(sheet.locator('.detail__note.is-redacted')).not.toContainText('Maria');
  if (process.env.DETAIL_SHOT) await page.screenshot({ path: process.env.DETAIL_SHOT });
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(row).toBeFocused();

  // Command: the whole queue row opens the same sheet, by keyboard too.
  await openTab(page, 'Command');
  const open = page.getByRole('button', { name: 'Open report: Elm Street' });
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Elm Street' }).getByRole('img', { name: 'Photo 1 of 1' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Elm Street' }).getByRole('button', { name: 'Done' }).click();
  await expect(open).toBeFocused();
  expect(cloudCalls).toHaveLength(0);
  expect(problems).toEqual([]);
});

test('the try-out prompts step aside once this device has used a photo of its own, and stay gone after a reload', async ({ page }) => {
  const { problems } = await boot(page, { device: 'available' });
  const tryOuts = async (shown: boolean) => {
    await openTab(page, 'Field');
    await expect(page.getByText('No photos handy? Try a sample:')).toHaveCount(shown ? 1 : 0);
    await openTab(page, 'Command');
    await expect(page.getByRole('button', { name: /Add practice reports/ })).toHaveCount(shown ? 1 : 0);
    const handoff = page.getByRole('region', { name: 'Hand off' });
    await expect(handoff.getByRole('button', { name: 'Try a sample request' })).toHaveCount(shown ? 1 : 0);
    await expect(handoff.getByRole('button', { name: 'Try a sample file' })).toHaveCount(shown ? 1 : 0);
    await openTab(page, 'Field');
  };
  await expect(page.getByRole('button', { name: /Flooded home \(drawing\)/ })).toBeVisible();
  await tryOuts(true);
  // A sample photo is still a try-out: the prompts stay.
  await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
  await expect(page.getByRole('list', { name: 'Selected photos' }).getByRole('img')).toHaveCount(1);
  await expect(page.getByText('No photos handy? Try a sample:')).toBeVisible();
  await page.getByRole('button', { name: /Remove photo/ }).first().click();

  await page.locator('input[type=file]').setInputFiles(fixture('flood'));
  await expect(page.getByRole('list', { name: 'Selected photos' }).getByRole('img')).toHaveCount(1);
  await tryOuts(false);
  await page.reload();
  await expect(page.getByLabel('Field note')).toBeVisible();
  await tryOuts(false);
  expect(problems).toEqual([]);
});

test('a cloud second opinion on an on-device result: its send shows on its own badge and receipt, not on the assessment\'s', async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'available' });
  await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
  await page.getByRole('button', { name: /Assess damage/ }).click();
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(result.locator('.result__top .route-badge.is-device')).toContainText(/0\sB\ssent/);
  // Run 55: the route it didn't take, before any second opinion (online, no yes given yet).
  await expect(result.locator('.result__top .route-alt')).toHaveText(/^Cloud\s·\sonly\safter\syour\syes\s·\swould\ssend\s[\d.]+\sKB\swith\sthe\sphoto$/);

  // By keyboard: after the photo question, focus is back on the button while it works (it stays
  // focusable), then on the second opinion when that replaces it.
  const second = result.getByRole('button', { name: /Get a cloud second opinion/ });
  await second.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('alertdialog').getByRole('button', { name: /Send photo once/ }).focus();
  await page.keyboard.press('Enter');
  await expect(second).toHaveAttribute('aria-busy', 'true');
  await expect(second).toBeFocused();
  await expect(result.locator('.second .route-badge.is-cloud')).toContainText(/KB\ssent/, { timeout: 15_000 });
  await expect(result.locator('.second')).toBeFocused();
  expect(cloudCalls).toHaveLength(1);
  // The assessment ran on the device and still says so; the second opinion carries the send.
  await expect(result.locator('.result__top .route-badge.is-device')).toContainText(/0\sB\ssent/);
  await expect(result.locator('.receipt').first()).toContainText(/on-device · .* · 0\sB\ssent/);
  await expect(result.locator('.receipt').nth(1)).toContainText(/Second opinion receipt\s*cloud · .*KB\ssent · 1 photo out/);
  await expect(result.locator('.facts > div').filter({ hasText: 'Photos' })).toContainText('also sent to the cloud AI');
  // The photo did go to the cloud now, so no more *would send*.
  await expect(result.locator('.route-alt')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('no on-device model: asks before a photo leaves; the cloud gets a redacted note', async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'unsupported' });

  await page.locator('input[type=file]').setInputFiles(fixture('tree'));
  await page.getByLabel('Field note').fill(NOTES.trapped);
  await page.getByLabel('Street or landmark').fill('88 Oak Avenue');
  await expect(page.locator('#new-assessment .plan-hint')).toHaveClass(/is-ask/);
  await page.getByRole('button', { name: /Assess damage/ }).click();

  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Send this photo to the cloud?');
  expect(cloudCalls).toHaveLength(0); // nothing sent while the question is open
  await dialog.getByRole('button', { name: /Send photo once/ }).click();

  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(result.getByText('Destroyed', { exact: true })).toBeVisible();
  await expect(result.locator('.route-badge.is-cloud').first()).toBeVisible();

  expect(cloudCalls).toHaveLength(1);
  const body = cloudCalls[0].body;
  expect(body).toContain('inlineData'); // the consented photo
  expect(body).toContain('[person]');
  expect(body).not.toContain('James');
  expect(body).not.toMatch(/\b88 Oak/);
  expect(problems).toEqual([]);
});

test('"Keep on device" saves the report and holds it for later instead of uploading', async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'unsupported' });
  await assess(page, { note: NOTES.shingles, area: 'Birch Lane', photo: 'shingles', consent: 'deny' });
  // No model can get ready in this browser: the card names the way left without the cloud, and nothing
  // promises an assessment by itself (it said "analyzes on-device when the model is ready").
  const card = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(card).toContainText('This browser has no built-in model and you chose to keep photos on this device. Saved — to assess it without the cloud, use a team laptop.');
  await expect(card.getByRole('button', { name: 'Use a team laptop' })).toBeVisible();
  // Run 97: the card says what's next, so no save toast repeats it (nor promises anything).
  await expect(page.locator('.toasts')).not.toContainText(/Saved|automatically/);
  await expect(page.getByLabel('1 awaiting AI')).toBeVisible();
  expect(cloudCalls).toHaveLength(0);
  expect(problems).toEqual([]);
});

test('airplane mode: assessment and the situation report both run on-device', async ({ page, context }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'available' });
  await context.setOffline(true);
  await expect(page.getByText('Offline', { exact: true }).first()).toBeVisible();

  // The live reading of the note first (as when someone pauses typing), then the assessment.
  await page.locator('input[type=file]').setInputFiles(fixture('tree'));
  await page.getByLabel('Field note').fill(NOTES.tree);
  await expect(page.locator('#new-assessment .live .route-badge.is-device')).toBeVisible();
  await assess(page, { note: NOTES.tree, area: 'Maple Court' });
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(result.locator('.route-badge.is-device').first()).toBeVisible();
  await expect(page.getByText(/waiting to sync/).first()).toBeVisible();

  await openTab(page, 'Command');
  await page.getByRole('button', { name: /^Generate/ }).click();
  await expect(page.getByRole('heading', { name: 'Situation', exact: true })).toBeVisible();
  await expect(page.locator('.sitrep .route-badge.is-device').first()).toBeVisible();

  // What Rick would send after this: all three on the device, offline, and nothing from the report.
  await openTab(page, 'Hybrid AI');
  const diag = page.getByRole('region', { name: 'Diagnostics' });
  await diag.getByRole('button', { name: 'Create report' }).click();
  const text = (await diag.getByLabel('Diagnostics report').textContent()) ?? '';
  expect(text).toMatch(/· offline\n/);
  expect(text).toContain('Cloud calls this session: 0 / ');
  expect(text).toMatch(/\n {2}\S.* sitrep\s+run · only_on_device→on_device \d+ ms ok\n/);
  expect(text).toMatch(/\n {2}\S.* triage\s+run · only_on_device→on_device \d+ ms, 1 photo ok\n/);
  expect(text).toMatch(/\n {2}\S.* extract\s+run · only_on_device→on_device \d+ ms ok\n/);
  for (const s of ['oak', 'wheelchair', 'Maple', 'driveway', 'Situation']) expect(text).not.toContain(s);

  expect(cloudCalls).toHaveLength(0);
  await context.setOffline(false);
  expect(problems).toEqual([]);
});

test('on a laptop (1280×800), Generate at the bottom edge of the screen brings the report\'s first lines up, the button still in view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { problems } = await boot(page, { device: 'available' });
  await assess(page, { note: NOTES.flood, area: 'Elm Street', photo: 'flood' });
  await openTab(page, 'Command');
  const generate = page.locator('#sitrep-generate');
  await generate.waitFor();
  // Where a judge who scrolled a little would have it: the button's bottom just above the screen's.
  await page.evaluate(() => window.scrollBy(0, document.getElementById('sitrep-generate')!.getBoundingClientRect().bottom - innerHeight + 8));
  await scrollSettled(page);
  await generate.click();
  await expect(page.locator('#sitrep .sitrep__out .route-badge.is-cloud')).toBeInViewport({ timeout: 10_000 });
  await scrollSettled(page);
  await expect(page.locator('#sitrep .sitrep__out .route-badge.is-cloud')).toBeInViewport();
  await expect(generate).toBeInViewport();
  expect(problems).toEqual([]);
});

test('Add GPS by keyboard: focus stays on the button while it locates and after, and one fix is asked for', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 29.76, longitude: -95.37, accuracy: 12 });
  const { problems } = await boot(page, { device: 'available' });
  // A real fix takes a moment outdoors; slow the stand-in so "locating" can be seen, and count asks.
  await page.evaluate(() => {
    const geo = navigator.geolocation;
    const orig = geo.getCurrentPosition.bind(geo);
    const w = window as unknown as { __fixes: number };
    w.__fixes = 0;
    geo.getCurrentPosition = (ok, err, o) => {
      w.__fixes++;
      setTimeout(() => orig(ok, err, o), 1200);
    };
  });
  const gps = page.getByRole('button', { name: /Add GPS/ });
  await gps.focus();
  await page.keyboard.press('Enter');
  const locating = page.getByRole('button', { name: /Locating/ });
  await expect(locating).toHaveAttribute('aria-disabled', 'true');
  await expect(locating).toHaveAttribute('aria-busy', 'true');
  await page.keyboard.press('Enter');
  await expect(locating).toBeFocused();
  const fixed = page.getByRole('button', { name: /±12 m/ });
  await expect(fixed).toBeVisible({ timeout: 10_000 });
  await expect(fixed).toBeFocused();
  await expect(fixed).not.toHaveAttribute('aria-disabled', 'true');
  expect(await page.evaluate(() => (window as unknown as { __fixes: number }).__fixes)).toBe(1);
  expect(problems).toEqual([]);
});

test('Command: de-identified payload preview and a streamed cloud situation report', async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'available' });
  await assess(page, { note: NOTES.flood, area: '412 Elm Street' });
  await assess(page, { note: NOTES.basement, area: 'Elm Street' });

  await openTab(page, 'Command');
  await expect(page.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('2');
  await page.getByRole('button', { name: /Preview exactly what the model receives/ }).click();
  const payload = page.locator('.payload__text');
  await expect(payload).toContainText('Incident:');
  await expect(payload).not.toContainText('Maria');
  await expect(payload).not.toContainText('412 Elm');
  // On a new incident every detail line is the volunteer's own, so every one is highlighted.
  await expect(payload.locator('mark.payload__mine')).toHaveCount(2);
  await expect(page.locator('.sitrep')).toContainText('Your reports are highlighted.');

  // By keyboard, pressed twice: one report is written, and focus stays on the button while it
  // writes and after (a disabled button is blurred by Chrome, which drops a keyboard user).
  const generate = page.locator('#sitrep-generate');
  await generate.focus();
  await page.keyboard.press('Enter');
  await expect(generate).toHaveAttribute('aria-disabled', 'true');
  await expect(generate).toHaveAttribute('aria-busy', 'true');
  await page.keyboard.press('Enter');
  await expect(generate).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Priority actions (next 12 hours)' })).toBeVisible();
  await expect(page.locator('.sitrep .route-badge.is-cloud').first()).toBeVisible();
  await expect(generate).not.toHaveAttribute('aria-disabled', 'true');
  await expect(generate).toBeFocused();
  const sitrepCalls = cloudCalls.filter((c) => c.url.includes(':streamGenerateContent'));
  expect(sitrepCalls).toHaveLength(1);
  expect(sitrepCalls[0].body).not.toContain('Maria');
  expect(sitrepCalls[0].body).not.toContain('inlineData');

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Export CSV/ }).click()]);
  expect(download.suggestedFilename()).toMatch(/^lantern-.*\.csv$/);
  const csv = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString('utf8'));
  expect(csv).toContain('Power-dependent medical');
  expect(csv).not.toContain('Maria');
  expect(problems).toEqual([]);
});

/**
 * Firestore has no backend here, so every write waits in its IndexedDB mutation queue: the place to
 * check that nothing practice-related would ever be uploaded.
 */
const queuedWrites = (page: Page) =>
  page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name ?? '').find((n) => n.startsWith('firestore/'));
    if (!name) return '';
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const req = indexedDB.open(name);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const all = await new Promise<unknown[]>((res, rej) => {
      const req = db.transaction('mutations').objectStore('mutations').getAll();
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    db.close();
    return JSON.stringify(all);
  });

test('a first visit (a new, empty incident): tour step 1 offers the sample queue; one tap names its top report, Sample, as Command ranks it, and nothing is uploaded (run 47)', async ({ page }) => {
  const { problems } = await boot(page, { device: 'available' });
  const tour = page.getByRole('region', { name: 'Quick tour' });
  await expect(tour).toContainText('Step 1 of 4');
  const lanes = tour.getByRole('list', { name: 'What stays on the device, and what goes to the cloud' });
  await expect(lanes).toBeVisible();
  await tour.getByRole('button', { name: 'See who to reach first, with sample reports' }).click();
  await expect(tour.locator('.tour__first')).toHaveText('First in the queue now: CRITICAL Oak Avenue · someone trapped · Sample', { useInnerText: true });
  await expect(tour.locator('.tour__top')).toBeFocused();
  // Still the first screen: the two lanes and step 1's own button.
  await expect(lanes).toBeVisible();
  await expect(tour.getByRole('button', { name: 'Assess an example' })).toBeInViewport();
  await page.screenshot({ path: 'docs/screenshots/e2e-first-visit-sample-queue.png' });

  // The same report heads Command's queue, marked Sample.
  await openTab(page, 'Command');
  await expect(page.getByRole('note', { name: 'Practice reports' })).toContainText('Practice reports are mixed in.');
  const r01 = page.locator('.prio__item').first();
  await expect(r01).toContainText('Oak Avenue');
  await expect(r01).toContainText('Person trapped');
  await expect(r01.locator('.sample-tag')).toHaveText('Sample');
  await expect(r01).toHaveClass(/prio--critical/);
  const queued = await queuedWrites(page);
  expect(queued).toContain('incidents'); // the new incident is queued (the check sees writes)
  expect(queued).not.toContain('sample-');
  expect(queued).not.toContain('/reports/');
  expect(problems).toEqual([]);
});

test('a new incident with no other team: Command offers practice reports; a situation report written with them is not saved', async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'available' });
  await assess(page, { note: NOTES.flood, area: 'Elm Street' });
  const pendingWrites = () => queuedWrites(page);

  await openTab(page, 'Command');
  const offer = page.getByRole('note', { name: 'Practice reports' });
  await expect(offer).toContainText('No other team has reported yet.');
  await offer.getByRole('button', { name: /Add practice reports/ }).click();
  await expect(offer).toContainText('Practice reports are mixed in.');
  await expect(page.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('10');
  await expect(page.locator('.prio__item').first()).toContainText('Oak Avenue');
  await expect(page.locator('.sample-tag')).toHaveCount(9);

  await page.getByRole('button', { name: /^Generate/ }).click();
  await expect(page.getByRole('heading', { name: 'Priority actions (next 12 hours)' })).toBeVisible();
  await expect(page.locator('.sitrep__practice')).toContainText('it was not saved to the incident');
  const body = cloudCalls.filter((c) => c.url.includes(':streamGenerateContent'))[0]?.body ?? '';
  expect(body).toContain('Garden Court Apartments'); // the sample teams are in the payload
  expect(body).not.toContain('inlineData');
  await page.locator('#sitrep').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'docs/screenshots/e2e-practice-reports.png' });

  // Still there after a reload; one tap removes them.
  await page.reload();
  await openTab(page, 'Command');
  await expect(offer).toContainText('Practice reports are mixed in.');
  await offer.getByRole('button', { name: 'Remove them' }).click();
  await expect(offer).toContainText('No other team has reported yet.');
  await expect(page.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('1');
  const queued = await pendingWrites();
  expect(queued).toContain('/reports/'); // the volunteer's own report is queued (the check sees writes)
  expect(queued).not.toContain('sample-');
  expect(queued).not.toContain('/sitreps/');
  expect(problems).toEqual([]);
});

test('enable on-device AI: a press starts the model download and shows progress; a keyboard user keeps their place', async ({ page }) => {
  const { problems } = await boot(page, { device: 'downloadable' });
  await openTab(page, 'Hybrid AI');
  const enable = page.getByRole('button', { name: /Enable on-device AI/ });
  await enable.focus();
  await page.keyboard.press('Enter');
  // The quick tour shows the same download, so look at the Hybrid AI card's bar.
  await expect(page.getByRole('region', { name: 'On-device model' }).getByRole('progressbar', { name: 'Model download' })).toBeVisible();
  // While it prepares, the button stays focusable (Chrome blurs a disabled one, to the top of the page).
  const preparing = page.getByRole('button', { name: /Preparing/ });
  await expect(preparing).toBeFocused();
  await expect(preparing).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByText('Gemini Nano ready')).toBeVisible({ timeout: 15_000 });
  // The button goes once the model is ready: focus is on the new state, not the page.
  await expect(page.locator('#device-state')).toBeFocused();
  await expect(page.locator('#device-state')).toHaveText('Gemini Nano ready');
  expect(problems).toEqual([]);
});

test('quick tour on a first visit: Chrome has Gemini Nano but not downloaded; one press in the tour downloads it, then the tour runs on-device', async ({ page }) => {
  const shown = await watchFor(page, 'Show progress');
  const { problems, cloudCalls } = await boot(page, { device: 'downloadable' });
  const tour = page.getByRole('region', { name: 'Quick tour' });
  await expect(tour).toContainText('Step 1 of 4');
  await expect(tour).toContainText('Gemini Nano is built into this Chrome but not downloaded yet');
  // By keyboard (a user gesture, as Chrome requires): the button goes once the bar shows, and focus
  // stays on the download's line, then moves to the next step's button once Gemini Nano is ready.
  await tour.getByRole('button', { name: 'Download Gemini Nano' }).focus();
  await page.keyboard.press('Enter');
  await expect(tour.getByRole('progressbar', { name: 'Model download' })).toBeVisible();
  await expect(tour.locator('.tour__device')).toBeFocused();
  await expect(tour).toContainText('Gemini Nano on this device', { timeout: 15_000 });
  await expect(tour.getByRole('button', { name: 'Download Gemini Nano' })).toHaveCount(0);
  await expect(tour.getByRole('button', { name: 'Assess an example' })).toBeFocused();
  // The end of the download never flashes the no-progress line (Keep going, Show progress).
  expect(await shown()).toBe(0);

  // Run 83: one tap fills the example and presses Assess damage.
  await tour.getByRole('button', { name: 'Assess an example' }).click();
  await expect(tour).toContainText(/Assessed as Major · on this device · .* · 0\sB\ssent/);
  expect(cloudCalls).toEqual([]);
  expect(problems).toEqual([]);
});

test('a mouse user who clicks elsewhere during the download is left where they clicked: focus is only handed on when its control is taken away', async ({ page }) => {
  const { problems } = await boot(page, { device: 'downloadable' });
  const tour = page.getByRole('region', { name: 'Quick tour' });
  await tour.getByRole('button', { name: 'Download Gemini Nano' }).click();
  await expect(tour.getByRole('progressbar', { name: 'Model download' })).toBeVisible();
  await expect(tour.locator('.tour__device')).toBeFocused(); // the clicked button went, so focus went to its line
  await page.mouse.click(1430, 600); // a blank margin: focus goes to the page
  const onPage = () => page.evaluate(() => document.activeElement === document.body);
  await page.waitForTimeout(900); // progress ticks re-render the line
  expect(await onPage()).toBe(true);
  await expect(page.getByText('On-device AI is ready. Lantern now works offline.')).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await onPage()).toBe(true);
  expect(problems).toEqual([]);
});

test("a Download press that Chrome refuses at once says so, and the next real click downloads (Firebase AI Logic loses that refusal)", async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'downloadable' });
  const tour = page.getByRole('region', { name: 'Quick tour' });
  const download = tour.getByRole('button', { name: 'Download Gemini Nano' });
  await expect(download).toBeVisible();
  // Chrome refuses create() at once, as Chromium's does when a click didn't count as user activation
  // (the fake's one-shot refusal: Playwright can't click without activation). The SDK's
  // initializeDeviceModel resolves anyway.
  await page.evaluate(() => {
    (window as unknown as { __lanternE2E: { refuseNextCreate?: string } }).__lanternE2E.refuseNextCreate = 'Requires a user gesture when availability is "downloading" or "downloadable".';
  });
  await download.click();
  await expect(tour.getByRole('alert')).toHaveText("Chrome didn't start the Gemini Nano download. Try again. If it still doesn't start, chrome://on-device-internals shows why.");
  await expect(tour.getByRole('progressbar', { name: 'Model download' })).toHaveCount(0);
  await download.click(); // a real click
  await expect(tour.getByRole('progressbar', { name: 'Model download' })).toBeVisible();
  await expect(tour).toContainText('Gemini Nano on this device', { timeout: 15_000 });
  await expect(tour.getByRole('alert')).toHaveCount(0);
  expect(cloudCalls).toEqual([]);
  // The refusal the SDK lost is the page's one uncaught rejection: Chrome's own, nothing else.
  expect(problems).toHaveLength(1);
  expect(problems[0]).toMatch(/user gesture/);
});

test('quick tour without built-in AI: says how to get it, and a consented photo is reported as sent with your OK', async ({ page }) => {
  const { problems } = await boot(page, { device: 'unsupported' });
  const tour = page.getByRole('region', { name: 'Quick tour' });
  await expect(tour).toContainText('No built-in AI in this browser');
  await expect(tour).toContainText('Chrome 148 or later');
  await tour.getByRole('button', { name: 'Assess an example' }).click();
  // Run 55: the question shows what a yes sends, as the receipt will count it, and the no's 0 B.
  const size = page.getByRole('alertdialog').locator('.modal__size');
  await expect(size).toHaveText(/^A yes sends [\d.]+\sKB: the photo and the redacted note\. A no: 0\sB\.$/);
  const asked = (await size.innerText()).match(/sends ([\d.]+\sKB)/)![1];
  await page.getByRole('alertdialog').getByRole('button', { name: /Send photo once/ }).click();
  await expect(tour).toContainText(/Assessed as Major · in the cloud, with your OK · .*\sKB\ssent/, { timeout: 15_000 });
  await expect(page.locator('#result .result__top .route-badge')).toContainText(asked);
  // Under where it ran: the route it couldn't take here, and what that would have sent.
  await expect(page.locator('#result .result__top .route-alt')).toHaveText(/^On-device\s·\sno\sbuilt-in\smodel\sin\sthis\sbrowser\s·\swould\ssend\s0\sB$/);
  await expect(tour).toContainText('Cloud path, photos with your OK.');
  // The Photos tile says where the file is kept and that it also went to the cloud AI.
  const photos = page.locator('#result .facts > div').filter({ hasText: 'Photos' });
  await expect(photos).toContainText('1 · on device');
  await expect(photos).toContainText('also sent to the cloud AI');
  expect(problems).toEqual([]);
});

// The hosted build's result card renders a frame or more after Assess resolves (Firestore's
// listener delivers the report), unlike the demo's. Both reveals must wait for it.
/** Waits until the page stops scrolling (the tour's spotlight scrolls smoothly), as a person would before the next tap. */
async function scrollSettled(page: Page): Promise<void> {
  let last = -1;
  await expect
    .poll(async () => {
      const y = await page.evaluate(() => Math.round(window.scrollY));
      const still = y === last;
      last = y;
      return still;
    }, { intervals: [250] })
    .toBe(true);
}

test("a judge who skips the download and gives a one-time yes: offline, the card says the next photo will need a yes, and once online it waits for one, sending nothing", async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'downloadable' });
  const tour = page.getByRole('region', { name: 'Quick tour' });
  await tour.getByRole('button', { name: 'Assess an example' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: /Send photo once/ }).click();
  await expect(tour).toContainText('Step 2 of 4', { timeout: 20_000 });
  expect(cloudCalls).toHaveLength(1);
  // The tour's own Go offline, as the judge would press it: its toast no longer says the photo is assessed once back.
  await tour.getByRole('button', { name: 'Go offline' }).click();
  await expect(page.locator('.toasts')).toContainText(
    'Offline (simulated). Reports are saved on this device and sync when the signal is back. A photo still needs your yes before it goes to the cloud.',
  );
  await tour.getByRole('button', { name: 'Use another example' }).click();
  await page.locator('#assess-submit').click();
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  // It used to promise "AI runs automatically when you reconnect", and the card took it back once online.
  await expect(result).toContainText(
    'Offline and on-device model not downloaded yet. Saved — once you reconnect, sending the photo to the cloud needs your yes: press Try now. Or Lantern assesses it here once Gemini Nano is ready.',
  );
  await expect(result).not.toContainText('runs automatically');
  await expect(page.locator('.toasts')).not.toContainText(/Saved on this device|automatically/);
  await tour.getByRole('button', { name: 'Back online' }).click();
  await expect(result).toContainText('Saved on this device. Sending the photo to the cloud needs your yes: press Try now. Or Lantern assesses it here once Gemini Nano is ready.', { timeout: 10_000 });
  await page.waitForTimeout(1500);
  expect(cloudCalls).toHaveLength(1);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  // Step 3 with the one assessed report: one report, said in the singular.
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: /Command/ }).click();
  await page.locator('#sitrep-generate').click();
  // The tab bar folded the tour to its row (run 59); opened, it has the recap.
  await tour.locator('.tour__expand').click();
  await expect(tour).toContainText('Situation report written in the cloud from 1 de-identified report. No photos, no names.', { timeout: 20_000 });
  expect(problems).toEqual([]);
});

test('a photo with "Allow for this session", saved offline: the card says it runs by itself on reconnect, and it does, with no press', async ({ page, context }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'unsupported' });
  await page.getByRole('button', { name: 'Flooded home (drawing)' }).click();
  await page.locator('#assess-submit').click();
  await page.getByRole('alertdialog').getByRole('button', { name: /Allow for this session/ }).click();
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(result.locator('.route-badge.is-cloud').first()).toBeVisible({ timeout: 20_000 });
  expect(cloudCalls).toHaveLength(1);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Tree on roof (drawing)' }).click();
  await page.locator('#assess-submit').click();
  // No Gemini Nano can get ready in this browser, so no "or the model is ready".
  await expect(result).toContainText('Offline and this browser has no built-in model. Saved — AI runs automatically when you reconnect.');
  await expect(page.locator('.toasts')).toContainText('Saved. AI assessment will run automatically when possible.');
  await context.setOffline(false);
  await expect(page.locator('#my-reports .report-row .route-badge.is-cloud')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator('#my-reports')).not.toContainText('Awaiting AI');
  expect(cloudCalls).toHaveLength(2);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('quick tour on a laptop (1280×800): the first Assess brings the page back to the top, step 2 beside the result; no sync claimed before it happens', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { problems } = await boot(page, { device: 'available' });
  const tour = page.getByRole('region', { name: 'Quick tour' });
  await tour.getByRole('button', { name: 'Assess an example' }).click();
  await expect(tour).toContainText('Step 2 of 4');
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY)), { timeout: 5000 }).toBe(0);
  await expect(tour.getByRole('button', { name: 'Go offline' })).toBeInViewport();
  const headerBottom = await page.locator('.topbar').evaluate((el) => el.getBoundingClientRect().bottom);
  expect(await page.locator('#result-title').evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(headerBottom);
  await expect(page.locator('#result .route-badge.is-device').first()).toBeInViewport();
  // The tour's example presses Assess from its focus; the result takes focus from there (not the tour's next step).
  await expect(page.locator('#result-title')).toBeFocused();
  const photos = page.locator('#result .facts > div').filter({ hasText: 'Photos' });
  await expect(photos).toContainText('1 · on device');
  await expect(photos).not.toContainText('sent');

  // Step 2 ends when the signal comes back; the tour says "synced" only once the database has the
  // report. This harness has no Firestore backend, so the write never lands: it says so.
  await tour.getByRole('button', { name: 'Go offline' }).click();
  await tour.getByRole('button', { name: 'Use another example' }).click();
  await page.locator('#assess-submit').click();
  await expect(tour).toContainText('No signal, still assessed: Major · on this device');
  await tour.getByRole('button', { name: 'Back online' }).click();
  await expect(tour).toContainText('Step 3 of 4');
  // Back online removed its own button: focus goes on to the next step's.
  await expect(tour.getByRole('button', { name: 'Open Command' })).toBeFocused();
  await expect(tour).toContainText(/Assessed with no signal \(Major · on this device .*\)\. Back online, waiting to sync\./);
  await expect(tour).not.toContainText('synced when it came back');
  expect(problems).toEqual([]);
});

test('on a phone (390×844), the first Assess brings its result up near the top of the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { problems } = await boot(page, { device: 'available' });
  await page.getByRole('region', { name: 'Quick tour' }).getByRole('button', { name: 'Assess an example' }).click();
  const resultTop = () => page.locator('#result').evaluate((el) => Math.round(el.getBoundingClientRect().top));
  await expect.poll(resultTop, { timeout: 5000 }).toBeLessThan(120);
  expect(await resultTop()).toBeGreaterThanOrEqual(0);
  await expect(page.locator('#result .route-badge.is-device').first()).toBeInViewport();
  expect(problems).toEqual([]);
});

test('a busy cloud (429) after a one-time yes: saved with a plain reason and no retry that would need another yes; Hybrid AI names the problem, and Try now asks again and assesses it', async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'unsupported', cloud: 'busy-once' });
  await assess(page, { note: NOTES.shingles, area: 'Birch Lane', photo: 'shingles', consent: 'once' });

  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(result).toContainText(
    'The cloud AI is busy (too many requests right now). Saved on this device. Sending the photo to the cloud needs your yes: press Try now.',
  );
  // The yes was for one send: no countdown to a retry that could not send.
  await expect(result).not.toContainText('Next automatic try');
  await expect(page.locator('body')).not.toContainText('googleapis.com');
  expect(cloudCalls).toHaveLength(1);

  await openTab(page, 'Hybrid AI');
  const status = page.locator('.cloud-status');
  await expect(status).toContainText('Last cloud problem');
  await expect(status).toContainText('[429');
  await expect(status).not.toContainText('googleapis.com');

  await openTab(page, 'Field');
  // By keyboard: after the photo question, focus is back on Try now while it works, then on the
  // assessment's title when the result replaces it.
  const tryNow = result.getByRole('button', { name: /Try now/ });
  await tryNow.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('alertdialog').getByRole('button', { name: /Send photo once/ }).focus();
  await page.keyboard.press('Enter');
  await expect(tryNow).toHaveAttribute('aria-busy', 'true');
  await expect(tryNow).toBeFocused();
  await expect(result.locator('.route-badge.is-cloud').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#result-title')).toBeFocused();
  expect(cloudCalls).toHaveLength(2);
  await openTab(page, 'Hybrid AI');
  await expect(page.locator('.cloud-status')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('reload in the middle of the Gemini Nano download: Lantern follows it with progress, no click needed', async ({ page }) => {
  const shown = await watchFor(page, 'Show progress');
  const { problems, cloudCalls } = await boot(page, { device: 'downloading' });
  const tour = page.getByRole('region', { name: 'Quick tour' });
  await expect(tour.getByRole('progressbar', { name: 'Model download' })).toBeVisible();
  await expect(tour).toContainText(/Downloading Gemini Nano · \d+%/);
  await expect(page.getByText('On-device AI is ready. Lantern now works offline.')).toBeVisible({ timeout: 15_000 });
  await expect(tour).toContainText('Gemini Nano on this device');
  // A healthy follow never shows Show progress, before its first progress or after its last.
  expect(await shown()).toBe(0);
  expect(cloudCalls).toEqual([]);
  expect(problems).toEqual([]);
});

test("reload mid-download where Chrome won't let the page follow without a click: the tour's Show progress follows it to ready", async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'downloading', refuseFirstCreate: 'Requires a user gesture when availability is "downloading" or "downloadable".' });
  const tour = page.getByRole('region', { name: 'Quick tour' });
  await expect(tour).toContainText('Downloading Gemini Nano… Keep going');
  await expect(tour.getByRole('progressbar', { name: 'Model download' })).toHaveCount(0);
  // Pressed twice by keyboard: one follow, and focus stays on the download's line.
  await tour.getByRole('button', { name: 'Show progress' }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(tour.getByRole('progressbar', { name: 'Model download' })).toBeVisible();
  await expect(tour.locator('.tour__device')).toBeFocused();
  await expect(page.getByText('On-device AI is ready. Lantern now works offline.')).toBeVisible({ timeout: 15_000 });
  await expect(tour).toContainText('Gemini Nano on this device');
  await expect(tour.getByRole('button', { name: 'Assess an example' })).toBeFocused();
  // The refused follow, then the press's: the second Enter started nothing.
  expect(await page.evaluate(() => (window as unknown as { __lanternE2E: { creates: number } }).__lanternE2E.creates)).toBe(2);
  expect(cloudCalls).toEqual([]);
  // Firebase AI Logic loses the refused follow's rejection (run 21): it surfaces as unhandled.
  expect(problems).toHaveLength(1);
  expect(problems[0]).toMatch(/user gesture/);
});

/** The same build with no Firebase config built in, served beside Hosting's init.json (playwright.config.ts). */
const HOSTING_URL = 'http://127.0.0.1:4175';

test.describe('installed PWA', () => {
  test.use({ serviceWorkers: 'allow' });

  /**
   * No signal at all. context.setOffline leaves the service worker's own fetches online (its
   * network-first routes would still reach the server), so those are cut too. Returns the way back.
   */
  const goOffline = async (context: BrowserContext): Promise<() => Promise<void>> => {
    const cut = (r: Route) => (r.request().serviceWorker() ? r.abort('internetdisconnected') : r.fallback());
    await context.setOffline(true);
    await context.route('**/*', cut);
    return async () => {
      await context.unroute('**/*', cut);
      await context.setOffline(false);
    };
  };

  test('after one visit, a reload with no network boots from the service worker and still assesses on-device', async ({ page, context }) => {
    const { problems, cloudCalls } = await boot(page, { device: 'available' });
    // Wait until the service worker controls the page (it claims the page it installs from; else one reload).
    const controlled = () => page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 20_000 });
    await controlled().catch(async () => {
      await page.reload();
      await controlled();
    });
    await expect(page.getByRole('button', { name: /Flooded home \(drawing\)/ })).toBeVisible();

    const online = await goOffline(context);
    await page.reload();
    await expect(page.getByRole('button', { name: /Assess damage/ })).toBeVisible();
    await expect(page.getByText('Offline', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click(); // precached sample
    await expect(page.getByRole('list', { name: 'Selected photos' }).getByRole('img')).toHaveCount(1);
    await page.getByRole('button', { name: /Assess damage/ }).click();
    const result = page.getByRole('region', { name: 'Assessment', exact: true });
    await expect(result.locator('.route-badge.is-device').first()).toBeVisible({ timeout: 20_000 });
    await expect(result.getByText(/waiting to sync/)).toBeVisible();

    // Hybrid AI's view is a chunk of its own (src/ui/hybridLoad.ts), precached too, and so is the
    // query its retry adds: offline, the retry is answered by the service worker, not the network.
    await openTab(page, 'Hybrid AI');
    const diag = page.getByRole('region', { name: 'Diagnostics' });
    await diag.getByRole('button', { name: 'Create report' }).click();
    await expect(diag.getByLabel('Diagnostics report')).toContainText('· offline');
    const retry = await page.evaluate(async () => {
      const url = performance
        .getEntriesByType('resource')
        .map((r) => r.name)
        .find((n) => /\/assets\/HybridView-[\w-]+\.js$/.test(n));
      if (!url) return 'no chunk entry';
      try {
        const r = await fetch(`${url}?retry=1`);
        return r.ok && (await r.text()).length > 1000 ? 'served' : `status ${r.status}`;
      } catch (e) {
        return `failed: ${String(e)}`;
      }
    });
    expect(retry).toBe('served');

    expect(cloudCalls).toHaveLength(0);
    await online();
    expect(problems).toEqual([]);
  });

  /** Counts the documents this tab loads from now on (call before boot), so a reload is seen. */
  const countDocuments = (page: Page) =>
    page.addInitScript(() => sessionStorage.setItem('e2e.documents', String(Number(sessionStorage.getItem('e2e.documents') ?? 0) + 1)));
  const documents = (page: Page) => page.evaluate(() => Number(sessionStorage.getItem('e2e.documents')));
  const controlled = (page: Page) => page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 20_000 });

  test('first visit, no reload: once the service worker is ready the signal can go, and Use a team laptop still opens (its code comes from the precache)', async ({ page, context }) => {
    await countDocuments(page);
    const { problems, cloudCalls } = await boot(page, { device: 'unsupported' });
    // The worker takes the page it installed from (clientsClaim), and its first activation doesn't reload it.
    await controlled(page);
    await assess(page, { note: NOTES.flood, area: '412 Elm Street', photo: 'flood', consent: 'deny' });
    const online = await goOffline(context);
    await page.getByRole('region', { name: 'Assessment', exact: true }).getByRole('button', { name: 'Use a team laptop' }).click();
    const sheet = page.getByRole('dialog', { name: 'Assess on a team laptop' });
    await expect(sheet.getByRole('button', { name: 'Make the file' })).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.toasts')).not.toContainText("Couldn't load");
    expect(await documents(page)).toBe(1);
    await online();
    expect(problems).toEqual([]);
    expect(cloudCalls).toEqual([]);
  });

  const SAVED = { en: 'Lantern is saved on this device. It now opens and saves reports with no signal.', es: 'Lantern quedó guardado en este dispositivo. Ya se abre y guarda informes sin conexión.' };
  /** Records every toast this tab shows from now on, reloads included (call before boot), so "not again" is a count, not a look after a wait. */
  const recordToasts = (page: Page) =>
    page.addInitScript(() => {
      const note = (el: Element) => {
        const all = JSON.parse(sessionStorage.getItem('e2e.toasts') ?? '[]') as string[];
        sessionStorage.setItem('e2e.toasts', JSON.stringify([...all, el.textContent ?? '']));
      };
      new MutationObserver((records) => {
        for (const r of records)
          for (const n of r.addedNodes) if (n instanceof Element) (n.matches('.toast') ? [n] : [...n.querySelectorAll('.toast')]).forEach(note);
      }).observe(document, { childList: true, subtree: true });
    });
  const savedToasts = async (page: Page, lang: 'en' | 'es' = 'en') =>
    (await page.evaluate(() => JSON.parse(sessionStorage.getItem('e2e.toasts') ?? '[]') as string[])).filter((t) => t.includes(SAVED[lang])).length;
  for (const lang of ['en', 'es'] as const) {
    test(`first visit (${lang}): once Lantern's files are saved, a toast says it opens and saves reports with no signal, clear of the tour's button at 360×640; a reload doesn't say it again`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 640 });
      if (lang === 'es') await page.addInitScript(() => localStorage.setItem('lantern.uiLang.v1', 'es'));
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      await recordToasts(page);
      await installHarness(page, { device: 'unsupported' });
      await page.goto('/');
      const toast = page.locator('.toasts').getByText(SAVED[lang], { exact: true });
      await expect(toast).toBeVisible({ timeout: 20_000 });
      const tour = page.getByRole('region', { name: lang === 'es' ? 'Recorrido rápido' : 'Quick tour' });
      const example = tour.getByRole('button', { name: lang === 'es' ? 'Evaluar un ejemplo' : 'Assess an example' });
      const [t, b] = [await toast.boundingBox(), await example.boundingBox()];
      expect(t && b).toBeTruthy();
      // Apart on screen, and a tap at the button's centre reaches it.
      expect(b!.y + b!.height <= t!.y || t!.y + t!.height <= b!.y).toBe(true);
      expect(await example.evaluate((el) => { const r = el.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!h && el.contains(h); })).toBe(true);
      await page.reload();
      await expect(tour).toBeVisible();
      await controlled(page);
      await page.waitForTimeout(2000);
      expect(await savedToasts(page, lang)).toBe(1); // the first visit's, none since
      expect(problems).toEqual([]);
    });
  }

  test('first visit, no reload: the on-device check runs with no signal too', async ({ page, context }) => {
    await countDocuments(page);
    const { problems, cloudCalls } = await boot(page, { device: 'available' });
    await controlled(page);
    const online = await goOffline(context);
    await openTab(page, 'Hybrid AI');
    const diag = page.getByRole('region', { name: 'Diagnostics' });
    await diag.getByRole('button', { name: 'Run the on-device check' }).click();
    const check = diag.getByRole('group', { name: 'On-device check' });
    await expect(check.getByRole('status')).toContainText('Done: 4 of 4 answered on this device', { timeout: 60_000 });
    expect(await documents(page)).toBe(1);
    await online();
    expect(problems).toEqual([]);
    expect(cloudCalls).toEqual([]);
  });

  test("Firebase Hosting's config path (none built in; Lantern reads /__/firebase/init.json): after the first visit's toast, a start with no signal at all opens Lantern and assesses on-device, not the setup screen", async ({ page, context }) => {
    // The page asks for init.json before the worker serves it, so the worker never caches that
    // answer; Lantern keeps its own copy (src/firebase/config.ts) before it can say it's saved.
    await recordToasts(page);
    const { problems, cloudCalls } = await boot(page, { device: 'available', url: `${HOSTING_URL}/` });
    await expect(page.locator('.toasts').getByText(SAVED.en, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => !!localStorage.getItem('lantern.hostingConfig.v1'))).toBe(true);
    const online = await goOffline(context);
    await page.reload();
    await expect(page.getByRole('button', { name: /Assess damage/ })).toBeVisible();
    await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click(); // precached sample
    await page.getByRole('button', { name: /Assess damage/ }).click();
    const result = page.getByRole('region', { name: 'Assessment', exact: true });
    await expect(result.locator('.route-badge.is-device').first()).toBeVisible({ timeout: 20_000 });
    await expect(result.getByText(/waiting to sync/)).toBeVisible();
    expect(await savedToasts(page)).toBe(1);
    await online();
    expect(cloudCalls).toHaveLength(0);
    // Chrome's own line for the file it couldn't fetch with no signal (Lantern then uses its copy).
    expect(problems.filter((p) => p !== `Failed to load resource: net::ERR_FAILED @ ${HOSTING_URL}/__/firebase/init.json`)).toEqual([]);
  });

  /** A deploy, made on the preview server's disk (it reads files per request): a new page, and a new worker that precaches it. Returns the undo. */
  const stageDeploy = async (): Promise<() => Promise<void>> => {
    const SW = 'dist-e2e/sw.js';
    const HTML = 'dist-e2e/index.html';
    const sw0 = await readFile(SW, 'utf8');
    const html0 = await readFile(HTML, 'utf8');
    const sw1 = sw0.replace(/(\{url:"index\.html",revision:")[^"]+"/, '$1e2e-deploy-2"');
    expect(sw1).not.toBe(sw0);
    await writeFile(HTML, html0.replace('</head>', '<meta name="lantern-e2e-deploy" content="2"></head>'));
    await writeFile(SW, sw1);
    return async () => {
      await writeFile(SW, sw0);
      await writeFile(HTML, html0);
    };
  };
  const newBuild = (p: Page) => p.evaluate(() => !!document.querySelector('meta[name="lantern-e2e-deploy"]'));
  const workerWaiting = (p: Page) => p.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting);

  test('a deploy while a report is half filled: the new version waits (the note, street and photo stay, a reload keeps the old build), and opening Lantern after every window closed gets the new one', async ({ page, context }) => {
    test.setTimeout(90_000);
    await countDocuments(page);
    await recordToasts(page);
    const { problems } = await boot(page, { device: 'available' });
    await controlled(page);
    await expect.poll(() => savedToasts(page)).toBe(1); // the first install's
    await page.locator('input[type=file]').setInputFiles(fixture('tree'));
    const photos = page.getByRole('list', { name: 'Selected photos' }).getByRole('img');
    await expect(photos).toHaveCount(1);
    await page.getByLabel('Field note').fill(NOTES.tree);
    await page.getByLabel('Street or landmark').fill('Elm Street');
    const restore = await stageDeploy();
    try {
      // The browser's own check for a new version, made here while the report is open.
      await page.evaluate(async () => void (await (await navigator.serviceWorker.getRegistration())?.update()));
      await expect.poll(() => workerWaiting(page), { timeout: 20_000 }).toBe(true);
      await page.waitForTimeout(1500); // a takeover would reload the page about now
      expect(await documents(page)).toBe(1);
      expect(await savedToasts(page)).toBe(1); // an update is not a first install
      await expect(page.getByLabel('Field note')).toHaveValue(NOTES.tree);
      await expect(page.getByLabel('Street or landmark')).toHaveValue('Elm Street');
      await expect(photos).toHaveCount(1);
      // A reload is not enough: this window is still Lantern's, so the old version answers.
      await page.reload();
      await expect(page.getByRole('button', { name: /Assess damage/ })).toBeVisible();
      expect(await newBuild(page)).toBe(false);
      await page.waitForTimeout(1500);
      expect(await savedToasts(page)).toBe(1);
      await page.close();
      const next = await context.newPage();
      await recordToasts(next);
      const again = await boot(next, { device: 'available' });
      expect(await newBuild(next)).toBe(true);
      await next.waitForTimeout(1500);
      expect(await savedToasts(next)).toBe(0);
      expect(again.problems).toEqual([]);
    } finally {
      await restore();
    }
    expect(problems).toEqual([]);
  });

  test('a deploy while Lantern is closed: the next open still shows the old build while the new one installs and waits, and it shows once every Lantern window has closed and Lantern opens again', async ({ page, context }) => {
    test.setTimeout(90_000);
    await boot(page, { device: 'available' });
    await controlled(page);
    await page.close();
    const restore = await stageDeploy();
    try {
      const first = await context.newPage();
      await recordToasts(first);
      const one = await boot(first, { device: 'available' });
      expect(await newBuild(first)).toBe(false);
      // Opening Lantern is the browser's check for a new version: it installs and waits.
      await expect.poll(() => workerWaiting(first), { timeout: 20_000 }).toBe(true);
      await first.waitForTimeout(1500);
      await first.reload();
      await expect(first.getByRole('button', { name: /Assess damage/ })).toBeVisible();
      expect(await newBuild(first)).toBe(false);
      await first.waitForTimeout(1500);
      // An update is not a first install: neither open says Lantern was just saved.
      expect(await savedToasts(first)).toBe(0);
      await first.close();
      const second = await context.newPage();
      await recordToasts(second);
      const two = await boot(second, { device: 'available' });
      expect(await newBuild(second)).toBe(true);
      await second.waitForTimeout(1500);
      expect(await savedToasts(second)).toBe(0);
      expect(one.problems).toEqual([]);
      expect(two.problems).toEqual([]);
    } finally {
      await restore();
    }
  });
});

test('PWA: manifest and service worker are part of the build', async ({ request }) => {
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest.name).toContain('Lantern');
  expect(manifest.display).toBe('standalone');
  expect((await request.get('/sw.js')).ok()).toBe(true);
});

test('camera photos: three 12 MP photos (one portrait by EXIF) are decoded one at a time, stored upright at 1024 px', async ({ page }) => {
  const { problems } = await boot(page, { device: 'available' });
  // A 4032×3024 camera-size JPEG drawn in the browser: red top-left corner, blue elsewhere.
  const photo = await page.evaluate(async () => {
    const c = new OffscreenCanvas(4032, 3024);
    const g = c.getContext('2d')!;
    g.fillStyle = '#0000ff';
    g.fillRect(0, 0, 4032, 3024);
    g.fillStyle = '#ff0000';
    g.fillRect(0, 0, 800, 800);
    const b = await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  });
  const landscape = Buffer.from(photo);
  // The same pixels saved the way phones save portrait shots: stored sideways + EXIF orientation 6.
  const exif = Buffer.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
  const portrait = Buffer.concat([landscape.subarray(0, 2), exif, landscape.subarray(2)]);
  await page.locator('input[type=file]').setInputFiles([
    { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: landscape },
    { name: 'IMG_0002.jpg', mimeType: 'image/jpeg', buffer: portrait },
    { name: 'IMG_0003.jpg', mimeType: 'image/jpeg', buffer: landscape },
  ]);
  await expect(page.getByRole('list', { name: 'Selected photos' }).getByRole('img')).toHaveCount(3);
  await page.getByLabel('Field note').fill(NOTES.flood);
  await page.getByRole('button', { name: /Assess damage/ }).click();
  await expect(page.getByRole('region', { name: 'Assessment', exact: true }).getByText('Major', { exact: true })).toBeVisible();

  // What Lantern kept on this device: three re-encoded JPEGs, the portrait one upright.
  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('lantern-evidence');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const all = await new Promise<{ photos: { blob: Blob; width: number; height: number }[] }[]>((res, rej) => {
      const r = db.transaction('evidence').objectStore('evidence').getAll();
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    db.close();
    const photos = all[0].photos;
    const pixel = async (blob: Blob, x: number, y: number) => {
      const bm = await createImageBitmap(blob);
      const c = new OffscreenCanvas(bm.width, bm.height);
      const g = c.getContext('2d')!;
      g.drawImage(bm, 0, 0);
      const [r, , b] = g.getImageData(x, y, 1, 1).data;
      return r > 200 && b < 60 ? 'red' : b > 200 && r < 60 ? 'blue' : 'other';
    };
    return Promise.all(
      photos.map(async (p) => ({ size: `${p.width}x${p.height}`, kb: Math.round(p.blob.size / 1024), topLeft: await pixel(p.blob, 5, 5), topRight: await pixel(p.blob, p.width - 5, 5) })),
    );
  });
  expect(stored.map((s) => s.size)).toEqual(['1024x768', '768x1024', '1024x768']);
  // Orientation 6 turns the stored top-left corner to the top right.
  expect(stored[0]).toMatchObject({ topLeft: 'red', topRight: 'blue' });
  expect(stored[1]).toMatchObject({ topLeft: 'blue', topRight: 'red' });
  for (const s of stored) expect(s.kb).toBeLessThan(400);
  expect(problems).toEqual([]);
});

test('the tab crashes while Gemini Nano is assessing: the next start recovers the report and assesses it on-device', async ({ page, context }) => {
  // A slow first on-device run (30 s): the renderer crashes long before it ends.
  await boot(page, { device: 'available', deviceLatency: 30_000 });
  await page.locator('input[type=file]').setInputFiles(fixture('flood'));
  await page.getByLabel('Field note').fill(NOTES.flood);
  await page.getByLabel('Street or landmark').fill('412 Elm Street');
  await page.getByRole('button', { name: /Assess damage/ }).click();
  await expect(page.locator('.run-status__line')).toBeVisible();
  const cdp = await context.newCDPSession(page);
  const crashed = page.waitForEvent('crash');
  void cdp.send('Page.crash').catch(() => {});
  await crashed;

  // The volunteer opens Lantern again.
  const again = await context.newPage();
  const { problems, cloudCalls } = await boot(again, { device: 'available' });
  await expect(again.getByText(/1 report recovered: Lantern closed while it was being assessed/)).toBeVisible();
  const mine = again.locator('#my-reports');
  await expect(mine).toContainText('My reports (1)');
  await expect(mine).toContainText('Major', { timeout: 15_000 });
  await expect(mine).toContainText('Elm Street');
  await expect(mine).not.toContainText('412');
  expect(cloudCalls).toEqual([]);
  // Nothing left in the journal.
  const left = await again.evaluate(
    () =>
      new Promise<number>((res, rej) => {
        const r = indexedDB.open('lantern-journal');
        r.onsuccess = () => {
          const q = r.result.transaction('inflight').objectStore('inflight').count();
          q.onsuccess = () => res(q.result);
          q.onerror = () => rej(q.error);
        };
        r.onerror = () => rej(r.error);
      }),
  );
  expect(left).toBe(0);
  expect(problems).toEqual([]);
});

test('two at once (the Nov 20 check): saved offline under a Cloud override, reopened online, then a new Assess while Gemini Nano runs the saved one: both on the device, nothing stopped, nothing to the cloud', async ({ page, context }) => {
  // "Two at once", as it runs on real Gemini Nano.
  const first = await boot(page, { device: 'available' });
  await openTab(page, 'Hybrid AI');
  await page.getByRole('radiogroup', { name: 'Route override' }).getByRole('radio', { name: 'Cloud' }).click();
  await context.setOffline(true);
  await expect(page.getByText('Offline', { exact: true }).first()).toBeVisible();
  await openTab(page, 'Field');
  await page.getByRole('button', { name: /Flooded home \(drawing\)/ }).click();
  await expect(page.getByLabel('Field note')).toHaveValue(/Maria \(78\)/);
  await page.getByRole('button', { name: /Assess damage/ }).click();
  // Saved, waiting, and no photo question (nothing can go anywhere offline).
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(result).toContainText('Forced cloud, but offline.');
  await expect(page.getByLabel('1 awaiting AI')).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await page.close();

  // Wi-Fi back with the tab closed, then Lantern again (the override is back to Auto). Each
  // on-device run takes 4 s, so the new Assess lands while the saved report is still running.
  await context.setOffline(false);
  const again = await context.newPage();
  const { problems, cloudCalls } = await boot(again, { device: 'available', deviceLatency: 4000 });
  await again.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
  await again.getByRole('button', { name: /Assess damage/ }).click();
  const mine = again.locator('#my-reports');
  await expect(mine).toContainText('My reports (2)');
  await expect(mine.locator('.report-row .route-badge.is-device')).toHaveCount(2, { timeout: 20_000 });
  await expect(mine).not.toContainText('Awaiting AI');
  await expect(again.getByRole('region', { name: 'Assessment', exact: true }).locator('.route-badge.is-device').first()).toBeVisible();
  await expect(again.locator('body')).not.toContainText('Stopped');
  // §5 step 6 ends with a copy of the report: only what ran since the reopen, both assessments on the device,
  // the ages in order although the new one finished last while starting before the extract (it waited for Gemini Nano).
  await openTab(again, 'Hybrid AI');
  await expect(again.getByRole('radiogroup', { name: 'Route override' }).getByRole('radio', { name: 'Auto' })).toBeChecked();
  const diag = again.getByRole('region', { name: 'Diagnostics' });
  await diag.getByRole('button', { name: /Create report|Refresh report/ }).click();
  const report = (await diag.getByLabel('Diagnostics report').textContent()) ?? '';
  expect(report).toMatch(/Last \d+ AI requests since this page opened \(newest first, by when each finished\):/);
  expect(report.match(/ triage +run · \w+→on_device \d+ ms, 1 photo ok/g)).toHaveLength(2);
  expect(report).not.toContain('→in_cloud');
  const ages = report.split('\n').filter((l) => /^ {2}\d+ s ago +\w/.test(l)).map((l) => Number(/\d+/.exec(l)![0]));
  expect(ages).toEqual([...ages].sort((a, b) => a - b));
  expect([...first.cloudCalls, ...cloudCalls]).toEqual([]);
  expect([...first.problems, ...problems]).toEqual([]);
});

test("README's judging step 5, word for word: under a Cloud override with Simulate offline an example waits, the volunteer's call is ranked Critical in Command, and back on Auto Gemini Nano assesses it on the device and the card says whose call stands", async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'available' });
  await openTab(page, 'Hybrid AI');
  await page.getByRole('radiogroup', { name: 'Route override' }).getByRole('radio', { name: 'Cloud' }).click();
  await page.getByRole('switch', { name: 'Simulate offline' }).click();
  await openTab(page, 'Field');
  await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
  await page.getByRole('button', { name: /Assess damage/ }).click();
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(result).toContainText('Forced cloud, but offline.');
  await result.getByRole('button', { name: 'Set the level yourself' }).click();
  const box = result.getByRole('group', { name: 'Your call at the door' });
  await box.getByRole('button', { name: 'Major', exact: true }).click();
  await box.getByRole('button', { name: 'Person trapped' }).click();
  await box.getByRole('button', { name: 'Save my call' }).click();
  await expect(result.getByRole('button', { name: 'Change' })).toBeVisible();

  await openTab(page, 'Command');
  const row = page.locator('.prio__item', { hasText: "The volunteer's call at the door · awaiting AI" });
  await expect(row).toHaveCount(1);
  await expect(row).toHaveClass(/prio--critical/);
  await expect(row).toContainText('Person trapped');

  await openTab(page, 'Hybrid AI');
  await page.getByRole('switch', { name: 'Simulate offline' }).click();
  await page.getByRole('radiogroup', { name: 'Route override' }).getByRole('radio', { name: 'Auto' }).click();
  await openTab(page, 'Field');
  // The simulated model also reads the tree photo as Major: the README's first ending.
  await expect(result.locator('.verified')).toHaveText('Your call at the door; the AI agrees', { timeout: 20_000 });
  await expect(result.locator('.route-badge.is-device').first()).toBeVisible();
  await expect(result).toContainText('Major');
  await openTab(page, 'Command');
  await expect(page.locator('.prio__item', { hasText: "The volunteer's call at the door" })).toHaveCount(0);
  expect(cloudCalls).toEqual([]);
  expect(problems).toEqual([]);
});

test("The airplane-mode minute, on a phone with no built-in AI: after a one-time yes and Command, airplane mode, a sample photo, Set the level yourself; Command ranks the call, and back online the card still waits for a yes", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { problems, cloudCalls } = await boot(page, { device: 'unsupported' });
  const tour = page.getByRole('region', { name: 'Quick tour' });
  // The message's first three minutes: Assess an example, Send photo once, then the Command tab.
  await tour.getByRole('button', { name: 'Assess an example' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: /Send photo once/ }).click();
  await expect(tour).toContainText('Step 2 of 4', { timeout: 20_000 });
  await openTab(page, 'Command');
  expect(cloudCalls).toHaveLength(1);

  // The one more minute: airplane mode, back on Field, another sample photo, Assess damage.
  await context.setOffline(true);
  await openTab(page, 'Field');
  await page.getByRole('button', { name: /Tree on roof \(drawing\)/ }).click();
  await page.locator('#assess-submit').click();
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await expect(result).toContainText('Offline and this browser has no built-in model.');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  // The Command tab folded the tour to its row (run 59: it shows once, where the visitor lands); opened,
  // step 2 points at the card's button.
  await tour.locator('.tour__expand').click();
  await expect(tour).toContainText('Meanwhile, press Set the level yourself on the card');
  await result.getByRole('button', { name: 'Set the level yourself' }).click();
  const box = result.getByRole('group', { name: 'Your call at the door' });
  await box.getByRole('button', { name: 'Major', exact: true }).click();
  await box.getByRole('button', { name: 'Person trapped' }).click();
  await box.getByRole('button', { name: 'Save my call' }).click();
  await expect(result).toContainText('the team sees the place, its status and your call');

  // On the same phone, Command already ranks it.
  await openTab(page, 'Command');
  const row = page.locator('.prio__item', { hasText: "The volunteer's call at the door · awaiting AI" });
  await expect(row).toHaveClass(/prio--critical/);
  await expect(row).toContainText('Person trapped');

  // Signal back: no photo went anywhere, and the card says what is next.
  await context.setOffline(false);
  await openTab(page, 'Field');
  await expect(result).toContainText('Sending the photo to the cloud needs your yes: press Try now.', { timeout: 10_000 });
  await expect(result).toContainText('Until this is assessed, the team sees the place, its status and your call');
  await page.waitForTimeout(1500);
  expect(cloudCalls).toHaveLength(1);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('offline, a report waiting to sync survives a renderer crash: still listed and still in Firestore’s write queue', async ({ page, context }) => {
  await boot(page, { device: 'available' });
  await context.setOffline(true);
  await assess(page, { note: NOTES.tree, area: 'Maple Court', photo: 'tree' });
  await expect(page.getByText(/waiting to sync/).first()).toBeVisible();
  const cdp = await context.newCDPSession(page);
  const crashed = page.waitForEvent('crash');
  void cdp.send('Page.crash').catch(() => {});
  await crashed;
  await page.close();

  // Reopened: the page loads from the test server, then the signal goes again; the data comes from the device.
  await context.setOffline(false);
  const again = await context.newPage();
  const { problems } = await boot(again, { device: 'available' });
  await context.setOffline(true);
  const mine = again.locator('#my-reports');
  await expect(mine).toContainText('My reports (1)');
  await expect(mine).toContainText('Maple Court');
  await expect(mine).toContainText(/waiting to sync/i);
  const queued = await again.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name ?? '').find((n) => n.startsWith('firestore/'));
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open(name!);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const all = await new Promise<unknown[]>((res, rej) => {
      const r = db.transaction('mutations').objectStore('mutations').getAll();
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    db.close();
    return JSON.stringify(all);
  });
  expect(queued).toContain('Maple Court');
  await context.setOffline(false);
  expect(problems).toEqual([]);
});

test('hand-off file from another incident: the team leader opens that incident and sees the reports, never uploaded from here', async ({ page }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'available', incidentName: 'Riverside flood' });
  const t = Date.now() - 3600_000;
  const report = (id: string, area: string, level: string, lat: number) => ({
    id, incidentId: 'northside01', authorUid: 'volunteer-7', createdAt: t, updatedAt: t, area, location: { lat, lng: -74.12 },
    noteRedacted: 'Roof gone, [person] staying with neighbors', photoCount: 1,
    triage: { damageLevel: level, structureType: 'single_family', hazards: ['debris'], needs: ['shelter'], waterLineInches: 0, occupants: 2, summary: `${area}: roof damage.`, confidence: 'high' },
    ai: { status: 'done', source: 'on_device', ms: 1200, reason: 'On-device' },
  });
  const file = JSON.stringify({ format: 'lantern-handoff', version: 1, exportedAt: new Date().toISOString(), incident: { id: 'northside01', name: 'North side' }, reports: [report('ns1', 'Ridge Road', 'destroyed', 40.86), report('ns2', 'Summit Avenue', 'minor', 40.861)] });

  await openTab(page, 'Command');
  const card = page.getByRole('region', { name: 'Hand off' });
  await card.getByLabel('Hand-off or team-laptop file to import').setInputFiles({ name: 'lantern-handoff-north-side.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  const sheet = page.getByRole('dialog', { name: 'A file from another incident' });
  await expect(sheet).toContainText('This file is from “North side”, not “Riverside flood”. Its 2 reports were kept on this device for that incident.');
  await sheet.getByRole('button', { name: 'Open “North side”' }).click();
  await expect(page.locator('.brand__incident')).toContainText('North side');
  await expect(page.getByRole('listitem').filter({ hasText: 'Structures assessed' })).toContainText('2');
  await expect(page.locator('.prio__item').first()).toContainText('Ridge Road');
  await expect(page.locator('.prio__item').filter({ hasText: 'Handed off' })).toHaveCount(2);
  await expect(card.getByLabel('ICS 213 message')).toHaveValue(/1\. Incident Name: North side\n[\s\S]*Destroyed 1, Major 0, Minor 1/);

  // Kept across a reload; nothing from the file is in Firestore's write queue.
  await page.reload();
  await openTab(page, 'Command');
  await expect(page.locator('.prio__item').filter({ hasText: 'Handed off' })).toHaveCount(2);
  const queued = await page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name ?? '').find((n) => n.startsWith('firestore/'));
    if (!name) return '';
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const all = await new Promise<unknown[]>((res, rej) => {
      const r = db.transaction('mutations').objectStore('mutations').getAll();
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    db.close();
    return JSON.stringify(all);
  });
  expect(queued).not.toContain('ns1');
  expect(queued).not.toContain('Ridge Road');
  expect(cloudCalls).toEqual([]);
  expect(problems).toEqual([]);
});

/** What this page has queued for Firestore (the e2e harness has no backend, so every write waits here). */
const firestoreQueue = (page: Page) =>
  page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name ?? '').find((n) => n.startsWith('firestore/'));
    if (!name) return '';
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const all = await new Promise<unknown[]>((res, rej) => {
      const r = db.transaction('mutations').objectStore('mutations').getAll();
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    db.close();
    return JSON.stringify(all);
  });

test('a phone with no built-in AI hands a kept report to a team laptop by file: its Gemini Nano assesses it, never the cloud', async ({ page, browser }) => {
  const phone = await boot(page, { device: 'unsupported' });
  await assess(page, { note: NOTES.flood, area: '412 Elm Street', photo: 'flood', consent: 'deny' });
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  await result.getByRole('button', { name: 'Use a team laptop' }).click();
  const sheet = page.getByRole('dialog', { name: 'Assess on a team laptop' });
  // Pressed twice by keyboard: one file, and focus stays on the button, in the sheet (busy is
  // aria-disabled, not disabled, which Chrome blurs).
  let downloads = 0;
  page.on('download', () => downloads++);
  const make = sheet.getByRole('button', { name: 'Make the file' });
  await expect(make).toBeVisible(); // the sheet's code loads on first use
  const busy = await watchBusy(page, '#team-sheet', 'Make the file');
  await make.focus();
  const [req] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter').then(() => page.keyboard.press('Enter'))]);
  await expect(sheet.locator('.team-status')).toContainText('Saved as');
  await expect(make).toBeFocused();
  expect(await busy()).toEqual(['none', 'true', 'none']);
  expect(downloads).toBe(1);
  const reqText = await readFile((await req.path())!, 'utf8');
  expect(JSON.parse(reqText)).toMatchObject({ format: 'lantern-assess-request', area: 'Elm Street', note: NOTES.flood });

  // The laptop: Gemini Nano ready, the real Firebase AI Logic SDK, and a session that would allow the cloud.
  const lapCtx = await browser.newContext();
  const lapPage = await lapCtx.newPage();
  const lap = await boot(lapPage, { device: 'available' });
  await openTab(lapPage, 'Command');
  await lapPage.getByRole('region', { name: 'Hand off' }).getByLabel('Hand-off or team-laptop file to import').setInputFiles({ name: req.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(reqText) });
  const asked = lapPage.getByRole('dialog', { name: "A teammate's report to assess" });
  await asked.getByRole('button', { name: 'Assess on this device' }).click();
  await expect(asked.locator('.team-result .route-badge.is-device')).toContainText('0 B to the cloud', { timeout: 20_000 });
  const [res] = await Promise.all([lapPage.waitForEvent('download'), asked.getByRole('button', { name: 'Send the result back' }).click()]);
  const resText = await readFile((await res.path())!, 'utf8');
  expect(resText).not.toMatch(/\/9j\/|Maria \(78\)|412/);
  const level = JSON.parse(resText).triage.damageLevel as string;
  expect(lap.cloudCalls).toEqual([]);
  expect(await firestoreQueue(lapPage)).not.toContain('Elm Street'); // nothing of the teammate's report is kept or synced here
  expect(lap.problems).toEqual([]);
  await lapCtx.close();

  // The phone opens the result: the report gets its assessment, hides the name in its own note, and queues for sync.
  // By keyboard: the sheet closes, and Use a team laptop (which opened it) has gone with the waiting
  // card, so focus lands on the assessment rather than the page.
  const openRes = sheet.getByRole('button', { name: 'Open the result' });
  await openRes.focus();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')]);
  await expect(openRes).toBeFocused();
  await chooser.setFiles({ name: res.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(resText) });
  await expect(sheet).toBeHidden();
  await expect(page.locator('#result-title')).toBeFocused();
  await expect(result.locator('.route-badge').first()).toContainText('Team laptop');
  await expect(result).not.toContainText('Maria');
  await expect(page.getByLabel('1 awaiting AI')).toBeHidden();
  await expect.poll(() => firestoreQueue(page)).toContain(`"${level}"`);
  const queued = await firestoreQueue(page);
  expect(queued).not.toContain('Maria');
  expect(queued).toContain('team_laptop');
  expect(phone.cloudCalls).toEqual([]);
  expect(phone.problems).toEqual([]);
  // A phone that can never run Gemini Nano gets no sample request to try: it could only refuse.
  await openTab(page, 'Command');
  await expect(page.getByRole('region', { name: 'Hand off' }).getByRole('button', { name: 'Import a file' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try a sample request' })).toHaveCount(0);
});

test("Try a sample request: with Gemini Nano, the laptop's side in one click, on this device only; nothing kept, nothing to send back", async ({ page }) => {
  const lap = await boot(page, { device: 'available' });
  await openTab(page, 'Command');
  await page.getByRole('region', { name: 'Hand off' }).getByRole('button', { name: 'Try a sample request' }).click();
  const asked = page.getByRole('dialog', { name: "A teammate's report to assess" });
  await expect(asked).toContainText('Sample request: Juniper Lane, 1 photo and the note.');
  await expect(asked.locator('.team-demo')).toContainText("Practice: a fictional teammate's report");
  await expect(asked.locator('.team-demo')).not.toContainText('simulated');
  await expect(asked.getByRole('img', { name: "Teammate's photo 1" })).toBeVisible();
  // Pressed twice by keyboard: one on-device call; focus stays on the button while it runs, then
  // lands on the result, in the sheet.
  const creates = () => page.evaluate(() => (window as unknown as { __lanternE2E: { creates: number } }).__lanternE2E.creates);
  const before = await creates();
  const go = asked.getByRole('button', { name: 'Assess on this device' });
  await go.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(go).toHaveAttribute('aria-disabled', 'true');
  await expect(go).toBeFocused();
  await expect(asked.locator('.team-result .route-badge.is-device')).toContainText('0 B to the cloud', { timeout: 20_000 });
  await expect(asked.locator('.team-result')).toBeFocused();
  expect((await creates()) - before).toBe(1);
  await expect(asked.locator('.team-result')).toContainText('nothing to send back');
  await expect(asked.getByRole('button', { name: 'Send the result back' })).toHaveCount(0);
  await asked.getByRole('button', { name: 'Done' }).click();
  await expect(asked).toBeHidden();
  expect(lap.cloudCalls).toEqual([]);
  expect(await firestoreQueue(page)).not.toContain('Juniper Lane');
  await expect(page.locator('#priority')).not.toContainText('Juniper Lane');
  // In Spanish the sample carries the Spanish note and asks the on-device model in Spanish: still on this device only.
  await page.getByRole('button', { name: 'Cambiar la interfaz a español' }).click();
  await page.getByRole('region', { name: 'Entregar' }).getByRole('button', { name: 'Probar una solicitud de ejemplo' }).click();
  const es = page.getByRole('dialog', { name: 'Un informe del equipo para evaluar' });
  await expect(es).toContainText('Solicitud de ejemplo: Juniper Lane, 1 foto y la nota.');
  await es.getByRole('button', { name: 'Evaluar en este dispositivo' }).click();
  await expect(es.locator('.team-result .route-badge.is-device')).toContainText('0 B a la nube', { timeout: 20_000 });
  await expect(es.getByRole('button', { name: 'Devolver el resultado' })).toHaveCount(0);
  expect(lap.cloudCalls).toEqual([]);
  expect(lap.problems).toEqual([]);
});

test('Try a sample request while Gemini Nano is still downloading: the laptop says it is not ready yet, and never asks the cloud', async ({ page }) => {
  const lap = await boot(page, { device: 'downloadable' });
  await openTab(page, 'Command');
  await page.getByRole('region', { name: 'Hand off' }).getByRole('button', { name: 'Try a sample request' }).click();
  const asked = page.getByRole('dialog', { name: "A teammate's report to assess" });
  await asked.getByRole('button', { name: 'Assess on this device' }).click();
  await expect(asked.locator('.error')).toContainText("Gemini Nano isn't ready on this device yet: finish its download in Hybrid AI.");
  await asked.getByRole('button', { name: 'Close' }).first().click();
  // Diagnostics' on-device check waits for Gemini Nano too.
  await openTab(page, 'Hybrid AI');
  const diag = page.getByRole('region', { name: 'Diagnostics' });
  await expect(diag).toContainText('It runs once Gemini Nano is ready on this device.');
  await expect(diag.getByRole('button', { name: 'Run the on-device check' })).toHaveCount(0);
  expect(lap.cloudCalls).toEqual([]);
  expect(lap.problems).toEqual([]);
});

test("Diagnostics' on-device check: the bundled samples through the real triage prompt on this device only; 0 cloud calls, nothing kept, no names in the report", async ({ page }) => {
  const lap = await boot(page, { device: 'available' });
  await openTab(page, 'Hybrid AI');
  const diag = page.getByRole('region', { name: 'Diagnostics' });
  // By keyboard: the button goes when the check opens, and focus goes to the check (not the page).
  await diag.getByRole('button', { name: 'Run the on-device check' }).focus();
  await page.keyboard.press('Enter');
  const check = diag.getByRole('group', { name: 'On-device check' });
  await expect(check).toBeFocused();
  await expect(check.getByRole('list', { name: 'On-device check, sample by sample' }).getByRole('listitem')).toHaveCount(4);
  await expect(check.getByRole('status')).toContainText('Done: 4 of 4 answered on this device, 4 of 4 at the reference level.', { timeout: 60_000 });
  await expect(check).not.toContainText('simulated');
  const report = diag.getByLabel('Diagnostics report');
  await expect(report).toContainText('On-device check (just now): 4 bundled fictional samples, on this device only, nothing kept');
  await expect(report).toContainText('Summary: 4/4 answered · 4 clean JSON · 4/4 as the reference');
  await expect(report).toContainText('es 1 photo');
  const text = (await report.textContent()) ?? '';
  expect(text).not.toContain('SIMULATED');
  expect(text).not.toContain('Text only');
  expect(text.match(/names 1\/1/g)).toHaveLength(2); // the flood note's name, in English and in Spanish
  expect(text.match(/name left in the summary: no/g)).toHaveLength(4);
  expect(text).toContain('hazards gas_leak,standing_water · needs power_dependent_medical · water 24 in · occupants 1');
  for (const s of ['Maria', 'Doña Rosa', 'oxygen', 'oxígeno', 'concentrator']) expect(text).not.toContain(s);
  // Nothing kept: no request in the log or the ledger, nothing new queued for sync, no cloud call.
  expect(text).toContain('AI requests since this page opened: none');
  await expect(page.getByRole('region', { name: 'Request log' })).not.toContainText('Triage');
  const queue = await firestoreQueue(page);
  for (const s of ['/reports/', 'Maria', 'major']) expect(queue).not.toContain(s); // only the incident itself waits to sync
  // Run it again, then Stop, by keyboard: each button goes when pressed, and focus stays on the check.
  await expect(check).toBeFocused();
  await check.getByRole('button', { name: 'Run the check again' }).focus();
  await page.keyboard.press('Enter');
  await expect(check).toBeFocused();
  await check.getByRole('button', { name: 'Stop' }).focus();
  await page.keyboard.press('Enter');
  await expect(check.getByRole('button', { name: 'Run the check again' })).toBeVisible();
  await expect(check).toBeFocused();
  expect(lap.cloudCalls).toEqual([]);
  expect(lap.problems).toEqual([]);
});

test("Remote Config's cloud_photo_policy = never, activated through the real SDK on a phone with no built-in AI: no photo question, nothing sent, and each screen says the team's policy keeps photos here", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { problems, cloudCalls } = await boot(page, { device: 'unsupported', remoteConfig: { cloud_photo_policy: 'never' } });
  const rule = "your team's policy keeps photos on this device";
  const tour = page.getByRole('region', { name: 'Quick tour' });
  await expect(tour).toContainText(`Cloud path; ${rule}.`);
  await expect(page.locator('.hero__device')).toContainText(`On a phone, Lantern uses the cloud, and ${rule}.`);
  await expect(page.locator('body')).not.toContainText(/asks before|photos with your OK/);
  // The example's photo is kept on the device: no question to answer, and the report is saved.
  await assess(page, { note: NOTES.flood, area: 'Oak Ave', photo: 'flood' });
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(tour).toContainText('Saved on this device, not assessed yet.');
  // Hybrid AI: the value is Remote Config's, and the session's own photo choice says it doesn't apply.
  await openTab(page, 'Hybrid AI');
  const row = page.locator('#policy tr', { hasText: 'cloud_photo_policy' });
  await expect(row).toContainText('never');
  await expect(row).toContainText('remote');
  // The words VIDEO_SCRIPT's shot 9 quotes for the Second opinion row.
  const second = page.locator('#matrix li', { hasText: 'Second opinion' });
  await expect(second).toContainText('Unavailable');
  await expect(second).toContainText('Needs the cloud, but policy keeps photos on device.');
  await expect(page.locator('#consent-rule')).toHaveText(`For now ${rule}, so this choice doesn't apply.`);
  await expect(page.getByRole('radiogroup', { name: 'Photo consent' })).toHaveAttribute('aria-describedby', 'consent-rule');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  expect(cloudCalls).toEqual([]);
  expect(problems).toEqual([]);
});

test("VIDEO_SCRIPT shot 9 through Remote Config's real-time channel: the team publishes never while Hybrid AI is open, and the policy row and the Second opinion row change with no reload", async ({ page }) => {
  let publish!: (entries: Record<string, string>) => void;
  const remoteConfigUpdate = new Promise<Record<string, string>>((r) => (publish = r));
  const { problems, cloudCalls } = await boot(page, { device: 'available', remoteConfig: {}, remoteConfigUpdate });
  let loads = 0;
  page.on('load', () => loads++);
  await openTab(page, 'Hybrid AI');
  const row = page.locator('#policy tr', { hasText: 'cloud_photo_policy' });
  await expect(row).toContainText('ask');
  // The template is deployed (npm run deploy), so the tag says remote before the change too.
  await expect(row).toContainText('remote');
  const second = page.locator('#matrix li', { hasText: 'Second opinion' });
  await expect(second).toContainText('Ask first');
  await expect(page.locator('#consent-rule')).toHaveCount(0);
  publish({ cloud_photo_policy: 'never' });
  // The SDK waits up to 3 s before it fetches the new template; the script allows about 15.
  await expect(row).toContainText('never', { timeout: 15_000 });
  await expect(row).toContainText('remote');
  await expect(second).toContainText('Unavailable');
  await expect(second).toContainText('Needs the cloud, but policy keeps photos on device.');
  await expect(page.locator('#consent-rule')).toHaveText("For now your team's policy keeps photos on this device, so this choice doesn't apply.");
  expect(loads).toBe(0);
  expect(cloudCalls).toEqual([]);
  expect(problems).toEqual([]);
});

test("the team's never arrives through the real-time channel while the photo question is open on a phone: the question closes, nothing is sent, a toast and the card say why, and the page still works", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let publish!: (entries: Record<string, string>) => void;
  const remoteConfigUpdate = new Promise<Record<string, string>>((r) => (publish = r));
  const { problems, cloudCalls } = await boot(page, { device: 'unsupported', remoteConfig: {}, remoteConfigUpdate });
  await page.locator('input[type=file]').setInputFiles(fixture('flood'));
  await page.getByLabel('Field note').fill(NOTES.flood);
  await page.getByRole('button', { name: /Assess damage/ }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  publish({ cloud_photo_policy: 'never' });
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.toasts')).toContainText("Your team's policy changed while Lantern was asking: photos now stay on this device, so nothing was sent.");
  await expect(page.locator('#result')).toContainText('policy keeps photos on device');
  await expect(page.getByLabel('Field note')).toHaveValue('');
  // Nothing left of the dialog: no inert page, no scroll lock, focus on the result, not lost to the page.
  expect(await page.evaluate(() => document.querySelectorAll('[inert]').length)).toBe(0);
  expect(await page.evaluate(() => [getComputedStyle(document.documentElement).overflow, getComputedStyle(document.body).overflow])).not.toContain('hidden');
  await expect(page.locator('#result-title')).toBeFocused();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await openTab(page, 'Hybrid AI');
  await expect(page.locator('#policy tr', { hasText: 'cloud_photo_policy' })).toContainText('never');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  expect(cloudCalls).toEqual([]);
  expect(problems).toEqual([]);
});

test("the team's never closes the photo question opened by Try now or by a cloud second opinion: focus goes back to that button, not to the page", async ({ page, browser }) => {
  let publish!: (entries: Record<string, string>) => void;
  const remoteConfigUpdate = new Promise<Record<string, string>>((r) => (publish = r));
  const { problems, cloudCalls } = await boot(page, { device: 'unsupported', remoteConfig: {}, remoteConfigUpdate });
  await assess(page, { note: NOTES.shingles, area: 'Birch Lane', photo: 'shingles', consent: 'deny' });
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  const tryNow = result.getByRole('button', { name: /Try now/ });
  await tryNow.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  publish({ cloud_photo_policy: 'never' });
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
  await expect(tryNow).toBeFocused();
  await expect(result).toContainText('This browser has no built-in model and policy keeps photos on device.');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.classList.contains('skip'))).toBe(false);
  expect(cloudCalls).toEqual([]);
  expect(problems).toEqual([]);

  // The same from Get a cloud second opinion, with Gemini Nano ready (the report is assessed on the device first).
  const ctx = await browser.newContext();
  const nano = await ctx.newPage();
  let publish2!: (entries: Record<string, string>) => void;
  const update2 = new Promise<Record<string, string>>((r) => (publish2 = r));
  const second = await boot(nano, { device: 'available', remoteConfig: {}, remoteConfigUpdate: update2 });
  await assess(nano, { note: NOTES.shingles, area: 'Birch Lane', photo: 'shingles' });
  const ask = nano.getByRole('region', { name: 'Assessment', exact: true }).getByRole('button', { name: 'Get a cloud second opinion' });
  await ask.focus();
  await nano.keyboard.press('Enter');
  await expect(nano.getByRole('alertdialog')).toBeVisible();
  publish2({ cloud_photo_policy: 'never' });
  await expect(nano.getByRole('alertdialog')).toHaveCount(0, { timeout: 15_000 });
  await expect(ask).toBeFocused();
  await expect(nano.locator('.toasts')).toContainText("Your team's policy changed while Lantern was asking: photos now stay on this device, so nothing was sent.");
  expect(second.cloudCalls).toEqual([]);
  expect(second.problems).toEqual([]);
  await ctx.close();
});

test("Use a team laptop, if its code never arrived before the signal went: says so, and the next press fetches it again and opens the sheet", async ({ page, context }) => {
  const { problems, cloudCalls } = await boot(page, { device: 'unsupported' });
  await assess(page, { note: NOTES.flood, area: '412 Elm Street', photo: 'flood', consent: 'deny' });
  let block = true;
  const asked: string[] = [];
  // The sheets and the files' format: each a chunk of its own, retries (a new query) included.
  await page.route(/\/assets\/(TeamLaptop|teamAssess)-[^/?]*\.js(\?.*)?$/, (r) => {
    const u = new URL(r.request().url());
    asked.push(`${block ? 'refused' : 'served'} ${u.pathname.split('/').pop()!.split('-')[0]}${u.search}`);
    return block ? r.abort('internetdisconnected') : r.continue();
  });
  await context.setOffline(true);
  const result = page.getByRole('region', { name: 'Assessment', exact: true });
  const use = result.getByRole('button', { name: 'Use a team laptop' });
  await use.click();
  await expect(page.locator('.toasts')).toContainText("Couldn't load the team-laptop steps. Try again once online.");
  const sheet = page.getByRole('dialog', { name: 'Assess on a team laptop' });
  await expect(sheet).toHaveCount(0);
  expect(asked).toContain('refused TeamLaptop');
  block = false;
  await context.setOffline(false);
  await use.click();
  await expect(sheet.getByRole('button', { name: 'Make the file' })).toBeVisible({ timeout: 10_000 });
  // Asked again under a new query: a module whose fetch failed is never fetched twice under one URL.
  expect(asked.filter((a) => a.startsWith('served'))).toEqual(expect.arrayContaining([expect.stringMatching(/^served TeamLaptop\?retry=1$/)]));
  const [file] = await Promise.all([page.waitForEvent('download'), sheet.getByRole('button', { name: 'Make the file' }).click()]);
  expect(JSON.parse(await readFile((await file.path())!, 'utf8'))).toMatchObject({ format: 'lantern-assess-request', area: 'Elm Street' });
  expect(problems.filter((p) => !/(TeamLaptop|teamAssess)-[\w-]+\.js/.test(p))).toEqual([]);
  expect(cloudCalls).toEqual([]);
});

test('code that is gone (Lantern was published again since this page opened): Use a team laptop and Hybrid AI say to reload, not to wait for a signal, and the saved report is there after the reload', async ({ page }) => {
  const asked: string[] = [];
  // Hybrid AI's view answered 404; the team-laptop files as Firebase Hosting answers a file it no longer has
  // (its rewrite: the app's page, 200, HTML).
  await page.route(/\/assets\/(HybridView|TeamLaptop|teamAssess)-[^/?]*\.js(\?.*)?$/, (r) => {
    const name = new URL(r.request().url()).pathname.split('/').pop()!.split('-')[0];
    asked.push(name);
    return name === 'HybridView' ? r.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' }) : r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Lantern</title><div id="app"></div>' });
  });
  const { problems, cloudCalls } = await boot(page, { device: 'unsupported', noViewWait: true });
  await assess(page, { note: NOTES.flood, area: '412 Elm Street', photo: 'flood', consent: 'deny' });
  await expect(page.getByLabel('1 awaiting AI')).toBeVisible();
  const updated = 'Lantern was updated since this page opened. Reload the page to use this; saved reports stay on this device.';
  await page.getByRole('region', { name: 'Assessment', exact: true }).getByRole('button', { name: 'Use a team laptop' }).click();
  await expect(page.locator('.toasts')).toContainText(updated);
  await expect(page.locator('.toasts')).not.toContainText('Try again once online');
  await expect(page.getByRole('dialog', { name: 'Assess on a team laptop' })).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: /Hybrid AI/ }).click();
  const line = page.getByRole('alert').filter({ hasText: updated });
  await expect(line).toBeVisible();
  await expect(page.getByText("Hybrid AI couldn't load (no connection?).")).toHaveCount(0);
  // Lantern is the page itself here, so the line has its own Reload.
  await Promise.all([page.waitForEvent('load'), line.getByRole('button', { name: 'Reload' }).click()]);
  await openTab(page, 'Field').catch(() => {});
  await expect(page.getByLabel('1 awaiting AI')).toBeVisible();
  expect(asked).toEqual(expect.arrayContaining(['HybridView', 'TeamLaptop', 'teamAssess']));
  expect(problems.filter((p) => !/(HybridView|TeamLaptop|teamAssess)-[\w-]+\.js|status of 404|MIME type/.test(p))).toEqual([]);
  expect(cloudCalls).toEqual([]);
});

test("Hybrid AI's view, if its code never arrived before the signal went: says so, Try again tries, and it opens once the signal is back", async ({ page, context }) => {
  let block = true;
  const asked: string[] = [];
  // Any request for the view's file, retries (a new query) included.
  await page.route(/\/assets\/HybridView-[^/?]*\.js(\?.*)?$/, (r) => (asked.push(block ? 'refused' : 'served'), block ? r.abort('internetdisconnected') : r.continue()));
  const { problems, cloudCalls } = await boot(page, { device: 'available', noViewWait: true });
  await context.setOffline(true);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: /Hybrid AI/ }).click();
  const line = page.getByRole('alert').filter({ hasText: "Hybrid AI couldn't load (no connection?)." });
  await expect(line).toBeVisible();
  // Try again asks again (a failed module is never fetched twice under one URL, so it asks under a new one).
  const before = asked.length;
  await line.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => asked.length).toBeGreaterThan(before);
  await expect(line).toBeVisible();
  await expect(page.locator('#device')).toHaveCount(0);
  block = false;
  await context.setOffline(false);
  await expect(page.locator('#device')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('#policy')).toContainText('cloud_photo_policy');
  // Once the signal is back it asks by itself, and that one is served.
  expect(asked.at(-1)).toBe('served');
  // The failed fetches are the only console errors (the browser logs a refused chunk itself).
  expect(problems.filter((p) => !/HybridView-[\w-]+\.js/.test(p))).toEqual([]);
  expect(cloudCalls).toEqual([]);
});
