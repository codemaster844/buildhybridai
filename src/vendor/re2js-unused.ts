/**
 * Stand-in for `re2js` in the production build (vite.config.ts aliases it here).
 *
 * Firestore 4.x imports re2js (about 45 KB gzip, a fifth of the Firebase chunk) only for the regex
 * functions of Pipeline queries: LIKE, regex_contains and regex_match. Lantern runs no pipelines,
 * only plain collection queries, so the library is dead weight on a slow first load.
 * `tests/unit/bundle.test.ts` checks that the installed Firestore still uses re2js only there. If a
 * pipeline regex ever ran, Firestore catches this error and logs a warning (it never crashes).
 */
export const RE2JS = {
  compile(): never {
    throw new Error('re2js is not bundled: Lantern uses no Firestore pipeline regex functions');
  },
};
