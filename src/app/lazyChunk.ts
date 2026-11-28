/**
 * Code that loads after the first screen (the JS budget is tight), and can be fetched again when its first
 * fetch fails: the signal goes, the volunteer presses again once it is back.
 *
 * A module whose fetch failed stays failed for the rest of the page's life (the HTML spec's module map), so
 * importing it again sends nothing. A retry asks for the same file under a new query instead. Its URL comes
 * from the preload link Vite's loader adds for every lazy chunk (in every browser), else from Chrome's and
 * Firefox's error, else from the failed fetch's resource entry. The service worker answers that query from
 * its precache (vite.config.ts). A chunk must not import another lazy chunk statically: that one's URL can't
 * take a new query, so a retry would fail on it again.
 *
 * A file can also be gone rather than out of reach: Lantern was published again since this page opened, and
 * the old build's hashed names went with it. Then no retry helps and "no connection?" would be false, so a
 * failed load asks for the file once more by fetch and rejects with ChunkGone when the server says it has none.
 */
export interface LazyChunk<T> {
  /** The module, once it has loaded; undefined before. */
  loaded(): T | undefined;
  /**
   * Loads it, or joins the load in flight; after a failure, the next call fetches the file again. Rejects with
   * ChunkGone when the server no longer has the file, else with the import's own error.
   */
  load(): Promise<T>;
}

/** The file is gone: Lantern was published again since this page opened. Reloading the page fixes it. */
export class ChunkGone extends Error {
  override name = 'ChunkGone';
}

/**
 * Whether the server says it has no such file: a 404 or 410, or Firebase Hosting's rewrite answering with the
 * app's page (200, HTML). Only this origin's own answer counts (over HTTPS nothing else can answer for it, and a
 * redirect elsewhere, such as a captive portal's, is not this server). No answer, a timeout or any other status:
 * not gone (the connection, or a passing server error).
 *
 * In a sandboxed frame with an opaque origin (a preview page) every fetch is cross-origin, and an answer without
 * CORS headers can't be read: its host serves the files it has with them (or no module would have loaded), so a
 * server that answers, but not readably, has no such file.
 */
export async function serverHasNoFile(url: string): Promise<boolean> {
  if (typeof fetch === 'undefined') return false;
  const ctl = typeof AbortController === 'undefined' ? undefined : new AbortController();
  const timer = ctl && setTimeout(() => ctl.abort(), 4000);
  try {
    let r: Response;
    try {
      r = await fetch(url, { cache: 'no-store', signal: ctl?.signal });
    } catch (e) {
      if (globalThis.origin !== 'null' || ctl?.signal.aborted) throw e;
      await fetch(url, { cache: 'no-store', mode: 'no-cors', signal: ctl?.signal });
      return true;
    }
    if (r.status === 404 || r.status === 410) return true;
    const here = new URL(url).origin;
    return r.ok && !r.redirected && new URL(r.url || url).origin === here && /text\/html/i.test(r.headers.get('content-type') ?? '');
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function lazyChunk<T>(
  name: string,
  importer: () => Promise<T>,
  // Tests hand in a stand-in: a test runner can't import a built chunk by URL.
  importUrl: (url: string) => Promise<T> = (url) => import(/* @vite-ignore */ url) as Promise<T>,
): LazyChunk<T> {
  const file = new RegExp(`/${name}-[\\w-]+\\.js$`);
  let mod: T | undefined;
  let loading: Promise<T> | null = null;
  let failedUrl: string | undefined;
  let retries = 0;

  const urlOf = (e: unknown): string | undefined => {
    if (typeof document !== 'undefined') {
      for (const l of document.querySelectorAll<HTMLLinkElement>('link[rel=modulepreload], link[rel=preload]')) if (file.test(l.href)) return l.href;
    }
    const m = new RegExp(`(https?://\\S+?/${name}-[\\w-]+\\.js)`).exec(String(e instanceof Error ? e.message : e));
    if (m) return m[1];
    if (typeof performance === 'undefined' || !performance.getEntriesByType) return undefined;
    return performance
      .getEntriesByType('resource')
      .map((r) => r.name)
      .find((n) => file.test(n));
  };

  return {
    loaded: () => mod,
    load: () =>
      // Only when nothing is in flight: the right-hand side of ??= runs only then.
      (loading ??= (failedUrl ? importUrl(`${failedUrl}?retry=${++retries}`) : importer()).then(
        (m) => (mod = m),
        async (e: unknown) => {
          failedUrl ??= urlOf(e);
          const gone = !!failedUrl && (await serverHasNoFile(failedUrl));
          loading = null;
          throw gone ? new ChunkGone(`${name} is no longer on the server`, { cause: e }) : e;
        },
      )),
  };
}

/** The team-laptop files' format: the controller and the team-laptop sheets both use it. */
export const teamAssessChunk = lazyChunk('teamAssess', () => import('../data/teamAssess'));
