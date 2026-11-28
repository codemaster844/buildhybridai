/**
 * Command's Hand off card loads after the first screen (run 108: its bytes made room for the queue's
 * first-come line under the JS budget). App starts the load as soon as it has rendered, like Hybrid AI's
 * view, so the card is here before anyone opens Command, offline included (the service worker precaches
 * it). A failed load can be tried again (src/app/lazyChunk.ts).
 */
import { lazyChunk } from '../app/lazyChunk';

const handoff = lazyChunk('Handoff', () => import('./Handoff'));
export const handoffLoaded = handoff.loaded;
export const loadHandoff = handoff.load;
