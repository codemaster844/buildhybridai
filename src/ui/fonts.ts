import nextUrl from '../styles/fonts/AtkinsonHyperlegibleNext-latin.woff2?url';
import monoUrl from '../styles/fonts/AtkinsonHyperlegibleMono-latin.woff2?url';

const LATIN = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';

// Atkinson Hyperlegible (OFL 1.1, files beside the CSS) loads after first paint, like ui-sdk, so the
// first screen stays inside the 3G budget (npm run test:perf). Until it is in, the system stack shows.
// <html data-fonts> is set either way; tests and the recorder wait for it before measuring text.
export function loadFonts(): void {
  const root = document.documentElement;
  if (root.dataset.fonts) return;
  if (typeof FontFace === 'undefined' || !document.fonts) {
    root.dataset.fonts = 'system';
    return;
  }
  const faces = [
    new FontFace('Atkinson Hyperlegible Next', `url(${nextUrl}) format('woff2')`, { weight: '200 800', unicodeRange: LATIN }),
    new FontFace('Atkinson Hyperlegible Mono', `url(${monoUrl}) format('woff2')`, { weight: '200 800', unicodeRange: LATIN }),
  ];
  Promise.all(faces.map((f) => f.load())).then(
    (loaded) => {
      loaded.forEach((f) => document.fonts.add(f));
      root.dataset.fonts = 'ready';
    },
    () => {
      root.dataset.fonts = 'system';
    },
  );
}
