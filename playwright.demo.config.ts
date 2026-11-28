import { defineConfig } from '@playwright/test';

/**
 * Tests the static demo build (npm run build:demo -> demo-dist/), the version Rick and judges can
 * open on a phone: no keys, no backend, scripted AI, simulated sync.
 *   npm run test:demo
 * CHROMIUM_PATH works as in playwright.config.ts.
 */
const executablePath = process.env.CHROMIUM_PATH || undefined;
const launchOptions = executablePath
  ? {
      executablePath,
      args: ['--no-sandbox', '--no-zygote', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--font-render-hinting=none'],
    }
  : {};

export default defineConfig({
  testDir: 'e2e/demo',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4174',
    serviceWorkers: 'block',
    colorScheme: 'dark',
    trace: 'retain-on-failure',
    launchOptions,
  },
  webServer: {
    command: process.env.DEMO_SKIP_BUILD ? 'npx vite preview --outDir demo-dist --port 4174 --strictPort --host 127.0.0.1' : 'npm run build:demo && npx vite preview --outDir demo-dist --port 4174 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:4174',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
