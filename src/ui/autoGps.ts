/**
 * Automatic GPS: on once the volunteer has added a fix by hand (or turned it on in Ready for the field). From
 * then on each report takes its own fix as it starts, at the door, and only while location is allowed, so
 * Lantern never asks for it out of the blue. A signal, so Field and Ready for the field agree at once.
 */
import { signal } from '@preact/signals';

const KEY = 'lantern.autoGps.v1';

function load(): boolean {
  try {
    return globalThis.localStorage?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export const autoGps = signal(load());

export function setAutoGps(on: boolean): void {
  autoGps.value = on;
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: this visit only */
  }
}
