import './styles/app.css';

/**
 * Two builds share every screen and all of the hybrid logic:
 *  - production (`npm run build`): Firebase AI Logic hybrid inference, App Check, Auth, Firestore, Remote Config;
 *  - demo (`npm run build:demo`, VITE_DEMO=true): a static site with scripted AI and simulated sync,
 *    for viewing on any phone with no keys or backend.
 * vite.config.ts points `@lantern/boot` at one bootstrap per build, so each build contains only its
 * own (the demo bundle ships no Firebase code at all). A static import (rather than a dynamic one)
 * lets the HTML preload every chunk at once: one round trip fewer on a slow first load.
 */
import '@lantern/boot';
