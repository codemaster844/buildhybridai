import { describe, expect, it } from 'vitest';
import { HOSTING_CONFIG_KEY, loadFirebaseConfig } from '../../src/firebase/config';

const HOSTED = { apiKey: 'k', authDomain: 'p.firebaseapp.com', projectId: 'p', appId: '1:2:web:3' };
const memory = (seed: Record<string, string> = {}) => {
  const m = new Map(Object.entries(seed));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};
const answer = (body: unknown, type = 'application/json', status = 200) =>
  (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } })) as unknown as typeof fetch;
const noSignal = (async () => {
  throw new TypeError('Failed to fetch');
}) as unknown as typeof fetch;

describe("loadFirebaseConfig: Hosting's init.json, and a boot with no signal", () => {
  it('build-time env wins and touches neither the network nor storage', async () => {
    const s = memory();
    const env = { VITE_FIREBASE_API_KEY: 'a', VITE_FIREBASE_PROJECT_ID: 'b', VITE_FIREBASE_APP_ID: 'c' };
    expect(await loadFirebaseConfig(env, noSignal, s)).toMatchObject({ source: 'env', config: { apiKey: 'a' } });
    expect(s.m.size).toBe(0);
  });

  it("keeps Hosting's config, and boots from that copy when the file can't be fetched (a first visit, then no signal)", async () => {
    const s = memory();
    expect(await loadFirebaseConfig({}, answer(HOSTED), s)).toEqual({ config: HOSTED, source: 'hosting' });
    expect(JSON.parse(s.m.get(HOSTING_CONFIG_KEY)!)).toEqual(HOSTED);
    expect(await loadFirebaseConfig({}, noSignal, s)).toEqual({ config: HOSTED, source: 'hosting' });
  });

  it("uses the copy for an answer that isn't the file (a captive portal's page, an error), and never stores one", async () => {
    const s = memory({ [HOSTING_CONFIG_KEY]: JSON.stringify(HOSTED) });
    expect(await loadFirebaseConfig({}, answer('<!doctype html><title>Sign in to Wi-Fi</title>', 'text/html'), s)).toEqual({ config: HOSTED, source: 'hosting' });
    expect(await loadFirebaseConfig({}, answer({ error: 'x' }, 'application/json', 503), s)).toEqual({ config: HOSTED, source: 'hosting' });
    expect(await loadFirebaseConfig({}, answer({ apiKey: '' }), s)).toEqual({ config: HOSTED, source: 'hosting' });
    expect(JSON.parse(s.m.get(HOSTING_CONFIG_KEY)!)).toEqual(HOSTED);
  });

  it('a newer config from Hosting replaces the copy', async () => {
    const s = memory({ [HOSTING_CONFIG_KEY]: JSON.stringify(HOSTED) });
    const next = { ...HOSTED, appId: '1:2:web:4' };
    expect(await loadFirebaseConfig({}, answer(next), s)).toEqual({ config: next, source: 'hosting' });
    expect(JSON.parse(s.m.get(HOSTING_CONFIG_KEY)!)).toEqual(next);
  });

  it('no file and no copy (or an unreadable one): the setup screen, as before', async () => {
    expect(await loadFirebaseConfig({}, noSignal, memory())).toBeNull();
    expect(await loadFirebaseConfig({}, noSignal, memory({ [HOSTING_CONFIG_KEY]: '{not json' }))).toBeNull();
    // Storage that can't be read at all (a sandboxed frame, blocked site data).
    const blocked = { getItem: () => { throw new DOMException('denied', 'SecurityError'); }, setItem: () => { throw new DOMException('denied', 'SecurityError'); } };
    expect(await loadFirebaseConfig({}, answer('<html>', 'text/html'), blocked)).toBeNull();
  });

  it('storage that refuses to save still boots this time', async () => {
    const s = { getItem: () => null, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } };
    expect(await loadFirebaseConfig({}, answer(HOSTED), s)).toEqual({ config: HOSTED, source: 'hosting' });
  });
});
