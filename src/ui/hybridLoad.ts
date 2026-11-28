/**
 * Hybrid AI's view loads after the first screen: a first visit needs only Field to start (the JS
 * budget is tight). App starts the load as soon as it has rendered, so the view is usually here
 * before anyone opens it, offline included. A failed load can be tried again (src/app/lazyChunk.ts).
 */
import { lazyChunk } from '../app/lazyChunk';

const hybrid = lazyChunk('HybridView', () => import('./HybridView'));
export const hybridViewLoaded = hybrid.loaded;
export const loadHybridView = hybrid.load;
