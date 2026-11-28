import path from 'node:path';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { installHarness, isHarnessNoise, type HarnessOptions } from './harness';

/**
 * Screenshots and the walkthrough film tell their own story, so they start with the quick tour
 * closed (as after a visitor's first "Close"). Tests of the tour itself don't call this.
 */
export async function hideTour(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      if (!localStorage.getItem('lantern.tour.v1')) localStorage.setItem('lantern.tour.v1', JSON.stringify({ v: 1, view: 'hidden', facts: {} }));
    } catch {
      /* storage blocked: the tour shows, nothing breaks */
    }
  });
}

export const fixture = (name: 'flood' | 'tree' | 'shingles') => path.resolve(process.cwd(), 'e2e', 'fixtures', `${name}.jpg`);

export interface Booted {
  /** Console errors / page errors not explained by the harness. Must stay empty. */
  problems: string[];
  /** Request bodies sent to Gemini through Firebase AI Logic. */
  cloudCalls: { url: string; body: string }[];
}

export async function boot(page: Page, opts: HarnessOptions & { incidentName?: string; noViewWait?: boolean; url?: string }): Promise<Booted> {
  const problems: string[] = [];
  const cloudCalls: Booted['cloudCalls'] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isHarnessNoise(m.text(), m.location().url)) problems.push(`${m.text()} @ ${m.location().url}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('request', (r) => {
    if (r.url().includes('firebasevertexai.googleapis.com')) cloudCalls.push({ url: r.url(), body: r.postData() ?? '' });
  });
  if (opts.incidentName) {
    await page.addInitScript((name) => {
      if (!localStorage.getItem('lantern.incident.v1'))
        localStorage.setItem('lantern.incident.v1', JSON.stringify({ id: 'riverside2026', name, createdAt: Date.now(), createdBy: 'pending', needsCreate: true }));
    }, opts.incidentName);
  }
  await installHarness(page, opts);
  await page.goto(opts.url ?? '/');
  await expect(page.getByRole('button', { name: /Assess damage/ })).toBeVisible();
  await page.locator('html[data-fonts]').waitFor({ state: 'attached' });
  // The Field view fetches the three sample drawings up front (so they work offline later). Let
  // that finish, so a test that cuts the network right away doesn't abort them mid-flight.
  await page.waitForFunction(() => performance.getEntriesByType('resource').filter((e) => /\/samples\/.+\.jpg$/.test(e.name)).length >= 3);
  // App fetches Hybrid AI's view the same way, after the first screen (src/ui/hybridLoad.ts).
  if (!opts.noViewWait) await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/assets\/HybridView-[\w-]+\.js$/.test(e.name)));
  return { problems, cloudCalls };
}

export interface AssessInput {
  note: string;
  area?: string;
  photo?: 'flood' | 'tree' | 'shingles';
  gps?: { latitude: number; longitude: number };
  context?: BrowserContext;
  /** What to click if the consent dialog appears. */
  consent?: 'once' | 'deny';
}

/** Fill the New assessment form and submit; resolves when the form has reset. */
export async function assess(page: Page, input: AssessInput): Promise<void> {
  if (input.photo) {
    await page.locator('input[type=file]').setInputFiles(fixture(input.photo));
    await expect(page.getByRole('list', { name: 'Selected photos' }).getByRole('img')).toHaveCount(1);
  }
  await page.getByLabel('Field note').fill(input.note);
  if (input.area) await page.getByLabel('Street or landmark').fill(input.area);
  if (input.gps && input.context) {
    await input.context.setGeolocation({ ...input.gps, accuracy: 8 });
    await page.getByRole('button', { name: /Add GPS/ }).click();
    await expect(page.getByRole('button', { name: /±8 m/ })).toBeVisible();
  }
  await page.getByRole('button', { name: /Assess damage/ }).click();
  if (input.consent) {
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: input.consent === 'once' ? /Send photo/ : /Keep on device/ }).click();
  }
  await expect(page.getByLabel('Field note')).toHaveValue('', { timeout: 20_000 });
}

export async function openTab(page: Page, name: 'Field' | 'Command' | 'Hybrid AI'): Promise<void> {
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: new RegExp(name) }).click();
  // Hybrid AI's view loads after the first screen: checks of what is absent need the view itself.
  if (name === 'Hybrid AI') await expect(page.locator('#device')).toBeVisible();
}
