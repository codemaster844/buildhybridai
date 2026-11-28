import { defineConfig } from 'vitest/config';
import preact from '@preact/preset-vite';
import { fileURLToPath } from 'node:url';

// The Firebase AI SDK ships a node build WITHOUT the Chrome on-device adapter. For jsdom tests we
// pin the browser ESM builds so the real hybrid (on-device + cloud) code path is exercised.
const nm = (p: string) => fileURLToPath(new URL(`./node_modules/${p}`, import.meta.url));
const browserFirebaseAi = {
  alias: [
    { find: /^firebase\/ai$/, replacement: nm('firebase/ai/dist/esm/index.esm.js') },
    { find: /^@firebase\/ai$/, replacement: nm('@firebase/ai/dist/esm/index.esm.js') },
  ],
  conditions: ['browser', 'module', 'import', 'default'],
};

export default defineConfig({
  plugins: [preact()],
  define: { __APP_VERSION__: JSON.stringify('test') },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['tests/unit/**/*.test.ts'],
        },
      },
      {
        // Needs the Firestore emulator: `npm run test:rules`.
        extends: true,
        test: {
          name: 'rules',
          environment: 'node',
          include: ['tests/rules/**/*.test.ts'],
          testTimeout: 20000,
          // One emulator, one project: each file clears it, so the files take turns.
          fileParallelism: false,
        },
      },
      {
        // Runs the REAL Firebase AI Logic browser SDK in jsdom against a simulated
        // Chrome Prompt API (window.LanguageModel) and an intercepted cloud endpoint.
        extends: true,
        resolve: browserFirebaseAi,
        test: {
          name: 'integration',
          environment: 'jsdom',
          include: ['tests/integration/**/*.test.ts'],
          server: { deps: { inline: [/firebase/, /@firebase/] } },
        },
      },
      {
        extends: true,
        resolve: browserFirebaseAi,
        test: {
          name: 'ui',
          environment: 'jsdom',
          include: ['tests/ui/**/*.test.tsx'],
          setupFiles: ['tests/ui/setup.ts'],
          // One Preact instance for the app, @preact/signals and Testing Library (avoid ESM/CJS duplicates).
          server: { deps: { inline: [/preact/, /@preact\/signals/, /@testing-library\/preact/] } },
        },
      },
    ],
  },
});
