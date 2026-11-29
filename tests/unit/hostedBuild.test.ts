import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * The hosted build never carries an App Check debug token: `npm run deploy` builds without it, and
 * Hosting's predeploy check (firebase.json) stops a `firebase deploy` whose build still holds one.
 */

const SCRIPT = path.resolve('scripts/check-hosted-build.mjs');
const TOKEN = 'DEADBEEF-1111-4222-8333-0123456789AB';
let dirs: string[] = [];

/** A project folder with these env files and a dist/assets/index.js holding `bundle`. */
function project(env: Record<string, string>, bundle: string | null): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'lantern-hosted-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(env)) writeFileSync(path.join(dir, name), text);
  if (bundle !== null) {
    mkdirSync(path.join(dir, 'dist/assets'), { recursive: true });
    writeFileSync(path.join(dir, 'dist/index.html'), '<!doctype html><script type="module" src="/assets/index.js"></script>');
    writeFileSync(path.join(dir, 'dist/assets/index.js'), bundle);
  }
  return dir;
}

const check = (cwd: string) => spawnSync(process.execPath, [SCRIPT], { cwd, encoding: 'utf8' });
/** What Vite emits for import.meta.env in a production build. */
const viteEnv = (debug: string) => `const e={BASE_URL:"/",MODE:"production",PROD:!0,VITE_APPCHECK_DEBUG:"${debug}",VITE_RECAPTCHA_SITE_KEY:"6Lsite"};`;

afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe('the hosted build check', () => {
  it('passes a build made with VITE_APPCHECK_DEBUG=false, whatever .env.local holds', () => {
    const r = check(project({ '.env.local': `VITE_APPCHECK_DEBUG=${TOKEN}\n` }, viteEnv('false')));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('no App Check debug token');
  });

  it('stops a build holding the token from .env.local, and says how to deploy', () => {
    const r = check(project({ '.env.local': `VITE_FIREBASE_PROJECT_ID=x\nVITE_APPCHECK_DEBUG=${TOKEN}\n` }, viteEnv(TOKEN)));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('dist/assets/index.js holds an App Check debug token');
    expect(r.stderr).toContain('npm run deploy');
    expect(r.stderr).not.toContain(TOKEN); // the message never prints the token itself
  });

  it('stops a token inlined without the env object, found by its value in the env files', () => {
    const r = check(project({ '.env.production.local': `VITE_APPCHECK_DEBUG="${TOKEN}"\n` }, `fetch("x",{h:"${TOKEN}"});`));
    expect(r.status).toBe(1);
  });

  it('stops any token in the env object even with no env file to compare', () => {
    expect(check(project({}, viteEnv(TOKEN))).status).toBe(1);
  });

  it('lets "true" through (the SDK makes its own token, and only on localhost)', () => {
    expect(check(project({ '.env.local': 'VITE_APPCHECK_DEBUG=true\n' }, viteEnv('true'))).status).toBe(0);
  });

  it('stops when there is no build to check', () => {
    const r = check(project({}, null));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Run npm run deploy');
  });
});

describe('deploy wiring', () => {
  it('npm run deploy builds without the token, and Hosting runs the check before every deploy', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['build:hosting']).toContain('VITE_APPCHECK_DEBUG=false vite build');
    expect(pkg.scripts.deploy).toMatch(/^npm run build:hosting && firebase deploy/);
    const fb = JSON.parse(readFileSync('firebase.json', 'utf8')) as { hosting: { public: string; predeploy: string[] } };
    expect(fb.hosting.public).toBe('dist');
    expect(fb.hosting.predeploy).toEqual(['node scripts/check-hosted-build.mjs']);
  });

  it('Hosting and Firestore go out before the Remote Config template, which can fail alone', () => {
    // firebase-tools prepares every target before it releases any, so one `firebase deploy` whose
    // Remote Config step fails (its API off in a new project, say) would hold back Hosting too.
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts.deploy).toMatch(/^npm run build:hosting && firebase deploy --only hosting,firestore && \{ npm run -s deploy:config \|\| \{ echo; echo 'Lantern is deployed: /);
    expect(pkg.scripts['deploy:config']).toBe('firebase deploy --only remoteconfig');
    // The two --only lists between them cover every target firebase.json has.
    const fb = JSON.parse(readFileSync('firebase.json', 'utf8')) as Record<string, unknown>;
    expect(Object.keys(fb).filter((k) => k !== 'emulators').sort()).toEqual(['firestore', 'hosting', 'remoteconfig']);
  });

  it('Hosting lets the site itself use the microphone, for voice notes, and nothing it embeds', () => {
    const fb = JSON.parse(readFileSync('firebase.json', 'utf8')) as { hosting: { headers: { headers: { key: string; value: string }[] }[] } };
    const policy = fb.hosting.headers.flatMap((h) => h.headers).find((h) => h.key === 'Permissions-Policy')?.value;
    expect(policy).toMatch(/(^|, )microphone=\(self\)(,|$)/);
  });
});
