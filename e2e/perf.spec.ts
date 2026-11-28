import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { installHarness } from './harness';

/**
 * Budgets for a low-end Android phone on a poor network (npm run test:perf), on the production
 * build. Volunteers often open Lantern for the first time at the incident, on a congested network.
 *
 * Network profiles are Chrome DevTools' presets; CPU throttling of 6x approximates a low-end phone
 * against a desktop. Google endpoints are answered by the harness (no network time), so the numbers
 * are the app's own: HTML, CSS, JavaScript, start-up.
 *
 * Measured Nov 14 2026 in headless Chromium 141 (390 x 844, touch):
 *   Slow 4G + 4x CPU: usable in 2.3 s  ·  3G + 6x: 3.1 s  ·  Slow 3G + 6x: 10.1 s  ·  249 KB transferred
 * The budgets below leave room for a slower test machine.
 */

const PROFILES = {
  // DevTools "3G" (formerly "Fast 3G"): 1.44 Mbps down, 675 kbps up, 562.5 ms RTT.
  '3g': { latency: 562.5, downloadThroughput: (1.6 * 1024 * 1024 * 0.9) / 8, uploadThroughput: (750 * 1024 * 0.9) / 8 },
  // DevTools "Slow 3G": 400 kbps, 2 s RTT.
  'slow-3g': { latency: 2000, downloadThroughput: (500 * 1024 * 0.8) / 8, uploadThroughput: (500 * 1024 * 0.8) / 8 },
} as const;

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

interface Load {
  usableMs: number;
  fcpMs: number;
  /** The critical path: everything the page had fetched when Assess first showed (page clock), except ui-sdk. */
  transferredKb: number;
  jsKb: number;
  longestTaskMs: number;
  /** ui-sdk's chunk, requested after first paint (src/ui/sdk/load.ts), measured once it has upgraded the page. */
  uiSdkKb: number;
  /** From navigation until ui-sdk's elements were defined. */
  upgradedMs: number;
}

async function coldLoad(page: Page, profile: keyof typeof PROFILES, cpu: number): Promise<Load> {
  await installHarness(page, { device: 'unsupported' });
  await page.addInitScript(() => {
    const w = window as unknown as { __longest: number };
    w.__longest = 0;
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__longest = Math.max(w.__longest, e.duration)))).observe({ type: 'longtask', buffered: true });
  });
  // The page's own clock when Assess first showed. Counting what had arrived by the time the test
  // runner noticed let lazy chunks (the service worker's helper, the form chunk) slip in on a slow box.
  await page.addInitScript(() => {
    const w = window as unknown as { __usableAt: number };
    w.__usableAt = 0;
    const check = () => {
      const b = Array.from(document.querySelectorAll('button')).find((el) => /Assess damage/.test(el.textContent ?? '') && el.getClientRects().length > 0);
      if (b) w.__usableAt = performance.now();
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...PROFILES[profile] });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  const t0 = Date.now();
  await page.goto('/', { waitUntil: 'commit' });
  await expect(page.getByRole('button', { name: /Assess damage/ })).toBeVisible({ timeout: 60_000 });
  const usableMs = Date.now() - t0;
  const m = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
    const res = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const usableAt = (window as unknown as { __usableAt: number }).__usableAt || performance.now();
    const own = res.filter((e) => e.name.startsWith(location.origin) && !/\/ui-sdk-[\w-]+\.js$/.test(e.name) && e.responseEnd <= usableAt);
    return {
      fcpMs: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? -1),
      transferredKb: Math.round((own.reduce((s, e) => s + e.transferSize, 0) + nav.transferSize) / 1024),
      jsKb: Math.round(own.filter((e) => e.name.endsWith('.js')).reduce((s, e) => s + e.transferSize, 0) / 1024),
      longestTaskMs: Math.round((window as unknown as { __longest: number }).__longest),
    };
  });
  await page.waitForFunction(() => customElements.get('ui-segmented-control') !== undefined, null, { timeout: 60_000 });
  const upgradedMs = Date.now() - t0;
  const uiSdkKb = await page.evaluate(() =>
    Math.round(
      (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((e) => /\/ui-sdk-[\w-]+\.js$/.test(e.name)).reduce((s, e) => s + e.transferSize, 0) / 1024,
    ),
  );
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  return { usableMs, ...m, uiSdkKb, upgradedMs };
}

test('first visit on 3G with a low-end CPU (6x): usable in under 5 s, under 300 KB', async ({ page }, info) => {
  test.setTimeout(120_000);
  const r = await coldLoad(page, '3g', 6);
  await info.attach('load', { body: JSON.stringify(r, null, 2), contentType: 'application/json' });
  console.log('3G + 6x CPU', r);
  expect(r.usableMs).toBeLessThan(5_000);
  expect(r.transferredKb).toBeLessThan(300);
  expect(r.jsKb).toBeLessThan(260);
  // No single start-up task long enough to make the first tap feel frozen.
  expect(r.longestTaskMs).toBeLessThan(1_500);
  // ui-sdk arrives after first paint, in its own chunk, and isn't preloaded by the page.
  expect(r.uiSdkKb).toBeGreaterThan(0);
  expect(r.upgradedMs).toBeLessThan(8_000);
  expect(await (await page.request.get('/')).text()).not.toContain('ui-sdk');
});

test('first visit on Slow 3G (400 kbps, 2 s round trips) with a low-end CPU: usable in under 16 s', async ({ page }) => {
  test.setTimeout(120_000);
  const r = await coldLoad(page, 'slow-3g', 6);
  console.log('Slow 3G + 6x CPU', r);
  expect(r.usableMs).toBeLessThan(16_000);
});

/** A process's parent, from /proc/<pid>/stat (the field after the command name, which may hold spaces). */
function parentOf(pid: number): number {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  return +stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1];
}

/**
 * Renderer memory on Linux (/proc); null elsewhere (the check is skipped). `mine` counts only the
 * renderers of the browser this test worker launched (the box may run other projects' browsers);
 * `all` is every renderer on the box, for the log.
 */
function rendererRssMb(): { mine: number; renderers: number; all: number } | null {
  if (!fs.existsSync('/proc/self/status')) return null;
  let mine = 0;
  let all = 0;
  let renderers = 0;
  for (const pid of fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
    try {
      if (!fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('--type=renderer')) continue;
      const m = /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'));
      if (!m) continue;
      all += +m[1];
      // renderer → zygote → browser → this worker: a few steps up, never more than 10.
      let p = +pid;
      for (let i = 0; i < 10 && p > 1; i++) {
        p = parentOf(p);
        if (p === process.pid) {
          mine += +m[1];
          renderers++;
          break;
        }
      }
    } catch {
      /* the process ended */
    }
  }
  return { mine: mine / 1024, renderers, all: all / 1024 };
}

test('three 12 MP camera photos: the tab grows by under 200 MB at the peak (was about 300 MB)', async ({ page }) => {
  test.skip(rendererRssMb() === null, 'needs /proc (Linux) to read renderer memory');
  test.setTimeout(120_000);
  await installHarness(page, { device: 'available' });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Assess damage/ })).toBeVisible();
  // A camera-size JPEG made in the browser (decoded size depends on pixels, not on file size).
  const photo = Buffer.from(
    await page.evaluate(async () => {
      const c = new OffscreenCanvas(4032, 3024);
      const g = c.getContext('2d')!;
      for (let i = 0; i < 400; i++) {
        g.fillStyle = `hsl(${(i * 37) % 360} 60% 50%)`;
        g.fillRect((i * 97) % 4032, (i * 61) % 3024, 300, 200);
      }
      return Array.from(new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer()));
    }),
  );
  await page.waitForTimeout(1000); // let the canvas above be released
  const start = rendererRssMb()!;
  // This test's own page is a renderer of this worker's browser, and holds tens of MB at least.
  expect(start.renderers).toBeGreaterThan(0);
  expect(start.mine).toBeGreaterThan(20);
  let peak = start.mine;
  let peakAll = start.all;
  const poll = setInterval(() => {
    const now = rendererRssMb();
    if (now) (peak = Math.max(peak, now.mine)), (peakAll = Math.max(peakAll, now.all));
  }, 15);
  try {
    await page.locator('input[type=file]').setInputFiles([0, 1, 2].map((i) => ({ name: `IMG_000${i}.jpg`, mimeType: 'image/jpeg', buffer: photo })));
    await expect(page.getByRole('list', { name: 'Selected photos' }).getByRole('img')).toHaveCount(3);
    await page.waitForTimeout(300);
  } finally {
    clearInterval(poll);
  }
  console.log(`photos: renderer +${Math.round(peak - start.mine)} MB at the peak (${start.renderers} renderers of this browser; every renderer on the box: +${Math.round(peakAll - start.all)} MB)`);
  expect(peak - start.mine).toBeLessThan(200);
});
