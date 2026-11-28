import { createStore, del, entries, set, type UseStore } from 'idb-keyval';
import type { GeoPoint } from './model';

/**
 * Write-ahead journal for assessments in progress.
 *
 * Between Assess and the saved report there can be a long wait: a first Gemini Nano run, a slow
 * cloud on a weak signal, or the consent question left open while the volunteer switches to the
 * camera. Android closes background tabs to free memory, and a low-end phone can lose the tab
 * outright. The photos and the raw note are already saved on the device by then, but the report is
 * not, so without this journal the house would silently disappear from the incident.
 *
 * An entry is written before the AI runs and removed once the report is saved. An entry found later,
 * not owned by a tab that is still open, becomes a saved report that waits for its assessment.
 */
export interface InflightEntry {
  id: string;
  incidentId: string;
  createdAt: number;
  /** Already redacted (no house numbers), like the report's own `area`. */
  area: string;
  location?: GeoPoint;
  photoCount: number;
  /** The tab running it (a tab that is still open keeps its own entries). */
  tab: string;
}

export interface Journal {
  put(e: InflightEntry): Promise<void>;
  all(): Promise<InflightEntry[]>;
  remove(id: string): Promise<void>;
  /** This tab's id, stored in its entries. */
  readonly tab: string;
  /** Whether another tab that is still open owns `tab` (false when the browser can't tell). */
  isLive(tab: string): Promise<boolean>;
}

const LOCK_PREFIX = 'lantern-tab-';

function randomTab(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

type LockManagerLike = {
  request(name: string, cb: () => Promise<unknown>): Promise<unknown>;
  query(): Promise<{ held?: { name?: string }[] }>;
};

function lockManager(): LockManagerLike | undefined {
  try {
    return (globalThis.navigator as unknown as { locks?: LockManagerLike } | undefined)?.locks;
  } catch {
    return undefined;
  }
}

/**
 * Tab liveness through the Web Locks API: each tab holds a lock named after it for as long as it
 * is open; the browser releases it when the tab closes or crashes. Without Web Locks (old
 * browsers, opaque-origin frames) every other tab counts as gone, which at worst assesses a report
 * twice; it never loses one.
 */
export function tabLiveness(tab = randomTab()): Pick<Journal, 'tab' | 'isLive'> {
  const locks = lockManager();
  try {
    void locks?.request(LOCK_PREFIX + tab, () => new Promise(() => {})).catch(() => {});
  } catch {
    /* no locks in this context */
  }
  return {
    tab,
    async isLive(other: string) {
      if (other === tab) return true;
      if (!locks) return false;
      try {
        const q = await locks.query();
        return (q.held ?? []).some((l) => l.name === LOCK_PREFIX + other);
      } catch {
        return false;
      }
    },
  };
}

/** IndexedDB journal (survives a crash: an entry is on disk before the AI starts). */
export function idbJournal(): Journal {
  let store: UseStore | undefined;
  const db = () => (store ??= createStore('lantern-journal', 'inflight'));
  return {
    ...tabLiveness(),
    put: (e) => set(e.id, e, db()),
    all: async () => (await entries<string, InflightEntry>(db())).map(([, e]) => e).sort((a, b) => a.createdAt - b.createdAt),
    remove: (id) => del(id, db()),
  };
}

/** In-memory journal (tests; storage-blocked frames, where nothing survives a reload anyway). */
export function memoryJournal(tab = 'tab-memory', live: (t: string) => boolean = () => false): Journal & { data: Map<string, InflightEntry> } {
  const data = new Map<string, InflightEntry>();
  return {
    data,
    tab,
    isLive: async (t) => t === tab || live(t),
    put: async (e) => void data.set(e.id, e),
    all: async () => [...data.values()].sort((a, b) => a.createdAt - b.createdAt),
    remove: async (id) => void data.delete(id),
  };
}

/** IndexedDB when it works, else memory (the demo inside a sandboxed frame). */
export function safeJournal(): Journal {
  const idb = idbJournal();
  const mem = memoryJournal(idb.tab);
  let useMem = typeof indexedDB === 'undefined';
  const run = async <T>(f: (j: Journal) => Promise<T>): Promise<T> => {
    if (!useMem) {
      try {
        return await f(idb);
      } catch {
        useMem = true;
      }
    }
    return f(mem);
  };
  return {
    tab: idb.tab,
    isLive: idb.isLive,
    put: (e) => run((j) => j.put(e)),
    all: () => run((j) => j.all()),
    remove: (id) => run((j) => j.remove(id)),
  };
}
