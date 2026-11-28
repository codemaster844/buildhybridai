import { defineConfig, devices } from '@playwright/test';

/**
 * CHROMIUM_PATH (optional): use a specific Chromium binary instead of Playwright's own download,
 * e.g. a headless build on a CI box. Unset on a normal machine, so `npx playwright install chromium` applies.
 */
const executablePath = process.env.CHROMIUM_PATH || undefined;
const launchOptions = executablePath
  ? {
      executablePath,
      args: ['--no-sandbox', '--no-zygote', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--font-render-hinting=none'],
    }
  : {};

/**
 * E2E runs the production build (vite build --mode e2e, which reads .env.e2e) in Chromium.
 * Chrome's built-in model and all Google endpoints are simulated in e2e/harness.ts.
 *   npx playwright install chromium
 *   npm run test:e2e        # behaviour
 *   npm run screenshots     # regenerates docs/screenshots/*.png (starts the Firestore emulator)
 */
export default defineConfig({
  testDir: 'e2e',
  testIgnore: ['demo/**'], // the static demo build has its own config (playwright.demo.config.ts)
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    // Blocked by default; the 'installed PWA' test allows it (workbox only answers app files, so
    // page.route() still intercepts every Google endpoint).
    serviceWorkers: 'block',
    colorScheme: 'dark',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    trace: 'retain-on-failure',
    launchOptions,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, launchOptions } }],
  webServer: [
    {
      command: 'npx vite build --mode e2e --outDir dist-e2e && npx vite preview --outDir dist-e2e --port 4173 --strictPort --host 127.0.0.1',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
    {
      // Firebase Hosting's path: the same build with no Firebase config built in, so it reads
      // /__/firebase/init.json, served beside it (the 'installed PWA' tests use it on HOSTING_URL).
      command:
        'npx vite build --mode e2e --outDir dist-e2e-hosting && node scripts/e2e-hosting-init.mjs dist-e2e-hosting && npx vite preview --outDir dist-e2e-hosting --port 4175 --strictPort --host 127.0.0.1',
      url: 'http://127.0.0.1:4175',
      // Blank wins over .env.e2e (vite keeps variables already set).
      env: Object.fromEntries(['API_KEY', 'AUTH_DOMAIN', 'PROJECT_ID', 'STORAGE_BUCKET', 'MESSAGING_SENDER_ID', 'APP_ID'].map((k) => [`VITE_FIREBASE_${k}`, ''])),
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
  ],
});
