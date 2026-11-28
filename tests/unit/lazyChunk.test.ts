// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChunkGone, lazyChunk, serverHasNoFile } from '../../src/app/lazyChunk';

const ORIGIN = 'https://lantern.test';
const ROOT = process.cwd();
const fail = (message: string) => Promise.reject(new TypeError(message));

describe('lazyChunk: code that loads after the first screen, and can be fetched again', () => {
  // A failed load asks the server once by fetch (is the file gone?): here, as offline, it gets no answer.
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')))));
  afterEach(() => {
    document.head.replaceChildren();
    vi.unstubAllGlobals();
  });

  it('joins the load in flight, and keeps the module once it is here', async () => {
    const mod = { Sheet: 'sheet' };
    const importer = vi.fn(() => Promise.resolve(mod));
    const c = lazyChunk('TeamLaptop', importer);
    expect(c.loaded()).toBeUndefined();
    const [a, b] = await Promise.all([c.load(), c.load()]);
    expect(a).toBe(mod);
    expect(b).toBe(mod);
    expect(c.loaded()).toBe(mod);
    await c.load();
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it("after a failed fetch, asks for the file again under a new query: the URL of Vite's preload link (any browser)", async () => {
    // Vite's loader adds a link for each file the chunk needs; Safari's error names no URL.
    for (const href of [`${ORIGIN}/assets/HybridView-x1Y2.js`, `${ORIGIN}/assets/TeamLaptop-Cau7l3qF.js`]) {
      const l = document.createElement('link');
      l.rel = 'modulepreload';
      l.href = href;
      document.head.append(l);
    }
    const importer = vi.fn(() => fail('Importing a module script failed.'));
    const importUrl = vi.fn((url: string) => (importUrl.mock.calls.length < 2 ? fail('Importing a module script failed.') : Promise.resolve({ url })));
    const c = lazyChunk('TeamLaptop', importer, importUrl);
    await expect(c.load()).rejects.toThrow(/module script/);
    await expect(c.load()).rejects.toThrow(/module script/);
    expect(await c.load()).toEqual({ url: `${ORIGIN}/assets/TeamLaptop-Cau7l3qF.js?retry=2` });
    expect(importer).toHaveBeenCalledTimes(1);
    expect(importUrl.mock.calls.map(([u]) => u)).toEqual([`${ORIGIN}/assets/TeamLaptop-Cau7l3qF.js?retry=1`, `${ORIGIN}/assets/TeamLaptop-Cau7l3qF.js?retry=2`]);
    expect(c.loaded()).toEqual({ url: `${ORIGIN}/assets/TeamLaptop-Cau7l3qF.js?retry=2` });
  });

  it("else the URL in Chrome's error (not another chunk's)", async () => {
    const importUrl = vi.fn((url: string) => Promise.resolve({ url }));
    const c = lazyChunk('SelfCheck', () => fail(`Failed to fetch dynamically imported module: ${ORIGIN}/assets/SelfCheck-B3LoBrh8.js`), importUrl);
    await expect(c.load()).rejects.toThrow(/Failed to fetch/);
    expect(await c.load()).toEqual({ url: `${ORIGIN}/assets/SelfCheck-B3LoBrh8.js?retry=1` });

    const other = lazyChunk('HybridView', () => fail(`Failed to fetch dynamically imported module: ${ORIGIN}/assets/SelfCheck-B3LoBrh8.js`), importUrl);
    await expect(other.load()).rejects.toThrow();
    expect(importUrl).toHaveBeenCalledTimes(1);
  });

  it('with no URL anywhere, the next press runs the import again (all it can do) and still says it failed', async () => {
    const importer = vi.fn(() => fail('Importing a module script failed.'));
    const importUrl = vi.fn();
    const c = lazyChunk('teamAssess', importer, importUrl);
    await expect(c.load()).rejects.toThrow();
    await expect(c.load()).rejects.toThrow();
    expect(importer).toHaveBeenCalledTimes(2);
    expect(importUrl).not.toHaveBeenCalled();
    expect(c.loaded()).toBeUndefined();
  });
});

describe('a file that is gone (Lantern published again since the page opened), not out of reach', () => {
  const URL_ = `${ORIGIN}/assets/TeamLaptop-Cau7l3qF.js`;
  const answer = (status: number, type: string, extra: { redirected?: boolean; url?: string } = {}) =>
    vi.fn(async () => ({ status, ok: status >= 200 && status < 300, redirected: !!extra.redirected, url: extra.url ?? URL_, headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? type : null) } }));
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['a 404', answer(404, 'text/plain'), true],
    ['a 410', answer(410, 'text/html'), true],
    ["Firebase Hosting's rewrite: the app's page, 200, HTML", answer(200, 'text/html; charset=utf-8'), true],
    ['the file itself (the signal is back)', answer(200, 'text/javascript'), false],
    ["a captive portal's page, after a redirect", answer(200, 'text/html', { redirected: true, url: 'http://portal.example/login' }), false],
    ['a passing server error', answer(503, 'text/html'), false],
    ['no answer at all', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))), false],
  ])('%s: gone is %s', async (_, fetchFake, gone) => {
    vi.stubGlobal('fetch', fetchFake);
    expect(await serverHasNoFile(URL_)).toBe(gone);
    expect(fetchFake).toHaveBeenCalledWith(URL_, expect.objectContaining({ cache: 'no-store' }));
  });

  it('in a sandboxed frame with an opaque origin: an answer it may not read means the file is gone; no answer at all, not', async () => {
    vi.stubGlobal('origin', 'null');
    const cors = new TypeError('Failed to fetch');
    const unreadable = vi.fn(async (_u: string, o: RequestInit) => (o.mode === 'no-cors' ? { status: 0, ok: false, type: 'opaque' } : Promise.reject(cors)));
    vi.stubGlobal('fetch', unreadable);
    expect(await serverHasNoFile(URL_)).toBe(true);
    expect(unreadable.mock.calls.map(([, o]) => o.mode ?? 'cors')).toEqual(['cors', 'no-cors']);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(cors)));
    expect(await serverHasNoFile(URL_)).toBe(false);
    // With an origin of its own, a fetch that fails is the connection: no second try.
    vi.stubGlobal('origin', ORIGIN);
    const once = vi.fn(async () => Promise.reject(cors));
    vi.stubGlobal('fetch', once);
    expect(await serverHasNoFile(URL_)).toBe(false);
    expect(once).toHaveBeenCalledTimes(1);
  });

  it('a failed load rejects with ChunkGone when the server has no such file, and a second press joins the check in flight', async () => {
    let answerNow: (v: unknown) => void = () => {};
    const fetchFake = vi.fn(() => new Promise((r) => (answerNow = r)));
    vi.stubGlobal('fetch', fetchFake);
    const importer = vi.fn(() => fail(`Failed to fetch dynamically imported module: ${URL_}`));
    const c = lazyChunk('TeamLaptop', importer, vi.fn());
    const first = c.load();
    const second = c.load();
    await vi.waitFor(() => expect(fetchFake).toHaveBeenCalledTimes(1));
    answerNow({ status: 404, ok: false, redirected: false, url: URL_, headers: { get: () => 'text/plain' } });
    await expect(first).rejects.toBeInstanceOf(ChunkGone);
    await expect(second).rejects.toBeInstanceOf(ChunkGone);
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it('out of reach (the fetch fails too): the import\'s own error, as before', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    const c = lazyChunk('TeamLaptop', () => fail(`Failed to fetch dynamically imported module: ${URL_}`), vi.fn());
    const e = await c.load().catch((x: unknown) => x);
    expect(e).not.toBeInstanceOf(ChunkGone);
    expect(String(e)).toMatch(/Failed to fetch dynamically imported module/);
  });
});

describe('no lazy chunk imports another one statically (its retry could never fetch that one again)', () => {
  const LAZY = ['src/ui/HybridView.tsx', 'src/ui/Handoff.tsx', 'src/ui/TeamLaptop.tsx', 'src/ui/SelfCheck.tsx', 'src/data/teamAssess.ts'];
  // Paths from the repository root (Vitest runs there); jsdom's URL won't resolve file: paths.
  const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
  const resolve = (from: string, spec: string): string | undefined => {
    if (!spec.startsWith('.')) return undefined;
    const base = path.join(path.dirname(from), spec);
    return ['.ts', '.tsx', '/index.ts'].map((ext) => base + ext).find((f) => existsSync(path.join(ROOT, f)));
  };
  /** Every module a file reaches by value imports (not `import type`, not `import()`). */
  const reach = (start: string) => {
    const seen = new Set<string>();
    const walk = (f: string) => {
      for (const m of read(f).matchAll(/^import\s+(?!type\b)[^;]*?from\s+'([^']+)'/gms)) {
        const r = resolve(f, m[1]);
        if (r && !seen.has(r)) {
          seen.add(r);
          walk(r);
        }
      }
    };
    walk(start);
    return seen;
  };

  it.each(LAZY)('%s', (f) => {
    const reached = reach(f);
    expect(reached.size).toBeGreaterThan(2);
    expect(LAZY.filter((x) => x !== f && reached.has(x))).toEqual([]);
  });
});
