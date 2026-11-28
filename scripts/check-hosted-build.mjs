#!/usr/bin/env node
/**
 * Firebase Hosting's predeploy check (firebase.json): the hosted build must not carry an App Check
 * debug token. A debug token lets anything that holds it pass App Check without attestation, and a
 * production build inlines every VITE_ variable, so a token left in .env.local would ship to every
 * visitor. `npm run deploy` builds without it (build:hosting); this stops a plain `npm run build`
 * followed by `firebase deploy`.
 *
 *   node scripts/check-hosted-build.mjs [dir]   (default dist; run from the project root)
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const dist = path.resolve(root, process.argv[2] ?? 'dist');

/** Debug-token values in the env files Vite reads for a production build ("true" and "false" are not tokens). */
function tokensFromEnvFiles() {
  const out = new Set();
  for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
    const file = path.join(root, name);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?VITE_APPCHECK_DEBUG\s*=\s*(.*)$/.exec(line);
      if (!m) continue;
      const value = m[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim();
      if (value && value !== 'true' && value !== 'false') out.add(value);
    }
  }
  return out;
}

function* textFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* textFiles(p);
    else if (/\.(m?js|html|json|webmanifest|map)$/.test(e.name)) yield p;
  }
}

if (!existsSync(dist)) {
  console.error(`Hosted build check: there is no ${path.relative(root, dist) || dist} to check. Run npm run deploy, which builds it.`);
  process.exit(1);
}

const tokens = [...tokensFromEnvFiles()];
const found = [];
for (const file of textFiles(dist)) {
  const text = readFileSync(file, 'utf8');
  // Vite inlines import.meta.env as an object literal: any value but empty, "true" or "false" is a token.
  const literal = /VITE_APPCHECK_DEBUG:\s*"([^"]*)"/.exec(text);
  if ((literal && !['', 'true', 'false'].includes(literal[1])) || tokens.some((t) => text.includes(t))) found.push(path.relative(root, file));
}

if (found.length) {
  console.error(
    `Hosted build check: stopped. ${found.join(', ')} holds an App Check debug token (VITE_APPCHECK_DEBUG). ` +
      'Anyone could copy it from the hosted site and pass App Check. Deploy with npm run deploy, which builds without it.',
  );
  process.exit(1);
}
console.log('Hosted build check: no App Check debug token in the build.');
