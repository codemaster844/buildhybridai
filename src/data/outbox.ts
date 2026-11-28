import { createStore, del, entries, set, type UseStore } from 'idb-keyval';
import type { Report } from './model';

/**
 * Reports created before anonymous sign-in has completed (e.g. first launch with no signal)
 * wait here, durably, and are flushed to Firestore once a user exists. Firestore's own offline
 * queue is per-user, so writing before sign-in would strand them.
 */
let store: UseStore | undefined;
const db = () => (store ??= createStore('lantern-outbox', 'reports'));

export async function outboxPut(report: Report): Promise<void> {
  await set(report.id, report, db());
}

export async function outboxAll(): Promise<Report[]> {
  return (await entries<string, Report>(db())).map(([, r]) => r).sort((a, b) => a.createdAt - b.createdAt);
}

export async function outboxDelete(id: string): Promise<void> {
  await del(id, db());
}
