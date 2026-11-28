// E2E only: writes <outDir>/__/firebase/init.json from .env.e2e's fake values, the file Firebase
// Hosting serves for a build with no config inlined (src/firebase/config.ts reads it).
// Usage: node scripts/e2e-hosting-init.mjs dist-e2e-hosting
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outDir = process.argv[2];
if (!outDir) throw new Error('usage: node scripts/e2e-hosting-init.mjs <outDir>');
const camel = (s) => s.toLowerCase().replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const config = Object.fromEntries(
  readFileSync('.env.e2e', 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('VITE_FIREBASE_'))
    .map((l) => [camel(l.slice('VITE_FIREBASE_'.length, l.indexOf('='))), l.slice(l.indexOf('=') + 1).trim()]),
);
mkdirSync(join(outDir, '__/firebase'), { recursive: true });
writeFileSync(join(outDir, '__/firebase/init.json'), JSON.stringify(config));
