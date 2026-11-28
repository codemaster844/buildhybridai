import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';
import pkg from './package.json' with { type: 'json' };

// `--mode demo` (npm run build:demo) builds the static, backend-free demo into demo-dist/.
// The demo is also served from an unknown sub-path inside a sandboxed frame (a private preview
// page), so it uses relative URLs (base './'). Opened on its own (a static host, `npm run preview:demo`) it
// registers the same precaching service worker as production, so it reloads with no signal; inside a
// frame it registers none (src/demo/boot.tsx).
export default defineConfig(({ mode }) => {
  const demo = mode === 'demo';
  return {
    base: demo ? './' : '/',
    resolve: {
      alias: [
        // One bootstrap per build (src/main.tsx imports it statically).
        { find: /^@lantern\/boot$/, replacement: fileURLToPath(new URL(demo ? './src/demo/boot.tsx' : './src/boot/firebase.tsx', import.meta.url)) },
        // Firestore bundles re2js only for Pipeline regex functions, which Lantern never runs (45 KB gzip).
        // See src/vendor/re2js-unused.ts and tests/unit/bundle.test.ts.
        { find: /^re2js$/, replacement: fileURLToPath(new URL('./src/vendor/re2js-unused.ts', import.meta.url)) },
      ],
    },
    define: { __APP_VERSION__: JSON.stringify(demo ? `${pkg.version}-demo` : pkg.version) },
    plugins: [
      preact(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false,
        includeAssets: ['icons/lantern.svg', 'icons/apple-touch-icon.png'],
        manifest: {
          name: demo ? 'Lantern (demo) — offline damage assessment' : 'Lantern — offline damage assessment',
          short_name: demo ? 'Lantern demo' : 'Lantern',
          description:
            'Offline-first disaster damage assessment. Photos and notes become structured reports on-device with Gemini Nano; the cloud only sees de-identified data.',
          theme_color: '#0f1012',
          background_color: '#0f1012',
          display: 'standalone',
          start_url: demo ? './' : '/',
          scope: demo ? './' : '/',
          categories: ['utilities', 'productivity'],
          icons: [
            { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          // mjs: MapLibre's worker (src/map/MapView.tsx), so the street map draws with no signal.
          globPatterns: ['**/*.{js,mjs,css,html,svg,png,jpg,woff2,webmanifest,json}'],
          // Relative in the demo, which can be served from any sub-path: Workbox resolves it against sw.js.
          navigateFallback: demo ? 'index.html' : '/index.html',
          // Never let the service worker answer Firebase's reserved URLs with the app shell.
          navigateFallbackDenylist: [/^\/__\//],
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
          // The page the worker installs from is its client as soon as it activates (injectRegister: false
          // leaves both of these off), so on a first visit with no reload the code that loads on first use
          // (src/app/lazyChunk.ts) comes from the precache once the signal goes. No skipWaiting: a new version
          // waits until no Lantern window is open, because autoUpdate's takeover would reload a half-filled report.
          clientsClaim: true,
          // Workbox's two defaults, plus src/app/lazyChunk.ts's retry query: a retry of code that loads on
          // first use is answered from the precache when the service worker holds it, offline included.
          ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^retry$/],
          runtimeCaching: [
            {
              // Hosting's auto-config: cache it so the app can boot with no signal.
              urlPattern: ({ url }) => url.pathname === '/__/firebase/init.json',
              handler: 'NetworkFirst',
              options: { cacheName: 'firebase-init', networkTimeoutSeconds: 3 },
            },
          ],
        },
      }),
    ],
    build: {
      target: 'es2022',
      sourcemap: true,
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          // Firebase changes rarely; a separate chunk stays cached across app updates.
          // ui-sdk is reached only through import('./ui-sdk') after first paint, so it gets its own chunk without
          // a manual one (a manual chunk would also take Vite's preload helper and be preloaded by index.html).
          manualChunks: (id) => (id.includes('node_modules/@firebase') || id.includes('node_modules/firebase') ? 'firebase' : undefined),
        },
      },
    },
  };
});
