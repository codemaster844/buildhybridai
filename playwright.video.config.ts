import { defineConfig } from '@playwright/test';

/**
 * Records the captioned walkthrough video (video/walkthrough.spec.ts). LANTERN_TARGET picks what it films:
 *
 *   demo     (default) the static demo build: scripted AI, simulated sync. Builds demo-dist first.
 *            npm run video                      -> docs/video/lantern-walkthrough.mp4
 *   harness  the production build with the e2e fakes (simulated Gemini Nano + Gemini endpoint).
 *            Only for testing the live path on a machine without Gemini Nano.
 *            npm run video:harness              -> test-results/video/lantern-harness.mp4
 *   live     YOUR Chrome with real Gemini Nano and real Firebase, attached over CDP.
 *            npm run video:live                 -> docs/video/lantern-live.mp4
 *            (see VIDEO_SCRIPT.md -> "Record it automatically")
 *
 * LANTERN_VOICE adds a voice-over: `say` or `say:Ava` (macOS), `espeak` (Linux), `tone` (test beeps).
 * CHROMIUM_PATH works as in playwright.config.ts (demo and harness only).
 */
const target = process.env.LANTERN_TARGET ?? 'demo';

const servers = {
  demo: {
    command: process.env.DEMO_SKIP_BUILD
      ? 'npx vite preview --outDir demo-dist --port 4174 --strictPort --host 127.0.0.1'
      : 'npm run build:demo && npx vite preview --outDir demo-dist --port 4174 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:4174',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
  harness: {
    command: 'npx vite build --mode e2e --outDir dist-e2e && npx vite preview --outDir dist-e2e --port 4173 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
} as const;

export default defineConfig({
  testDir: 'video',
  timeout: 20 * 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  webServer: target === 'demo' || target === 'harness' ? servers[target] : undefined,
});
