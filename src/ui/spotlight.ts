/**
 * Bring a control into view and pulse a ring around it, so the quick tour can point at the real
 * button instead of pressing it for the visitor. Honors reduced motion. No-op if it isn't there.
 */
/** Bumped by every spotlight and settling scroll: the newest one wins, older settle loops stop. */
let scrollGeneration = 0;

/** The visitor taking over: any of these ends a settle loop or a pending reveal. */
const INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

export function spotlight(target: string | Element | null | undefined, opts: { focus?: boolean; scroll?: boolean } = {}): boolean {
  const el = (typeof target === 'string' ? document.querySelector(target) : target) as HTMLElement | null | undefined;
  if (!el) return false;
  scrollGeneration++;
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // scroll: false when the caller places the page itself (the tour's step 3 shows what is under the button too).
  if (opts.scroll !== false)
    try {
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    } catch {
      /* old engines: no options */
    }
  el.classList.remove('is-spotlit');
  void el.offsetWidth; // restart the animation
  el.classList.add('is-spotlit');
  setTimeout(() => el.classList.remove('is-spotlit'), 2600);
  if (opts.focus) el.focus({ preventScroll: true });
  return true;
}

/**
 * Scroll so `el` sits `offset` px below the top of the window, and keep it there while the layout
 * above it settles (cards above can shrink right after an action, e.g. the tour moving on a step).
 * Gives up as soon as the visitor scrolls, touches, clicks or types, switches view, or something else is
 * spotlit, so it never fights them.
 */
export function scrollToSettled(el: HTMLElement, offset: number): void {
  const smooth = !(typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const behavior: ScrollBehavior = smooth ? 'smooth' : 'auto';
  const aim = () => window.scrollTo({ top: Math.max(0, window.scrollY + el.getBoundingClientRect().top - offset), behavior });
  const generation = ++scrollGeneration;
  let stopped = false;
  const stop = () => {
    stopped = true;
    for (const ev of INPUT_EVENTS) window.removeEventListener(ev, stop);
  };
  for (const ev of INPUT_EVENTS) window.addEventListener(ev, stop, { passive: true });
  aim();
  // A smooth scroll keeps the target it started with, but the layout above can still move in the next frames
  // (a phone's tour drops to its next step, 121 px shorter, as the card lands): aim again as soon as it does
  // (run 115: a 4 px shift too, at 360 x 640).
  let from = window.scrollY + el.getBoundingClientRect().top;
  const start = Date.now();
  const follow = () => {
    if (stopped || generation !== scrollGeneration || !el.isConnected || Date.now() - start > 350) return;
    const at = window.scrollY + el.getBoundingClientRect().top;
    if (Math.abs(at - from) > 2) {
      from = at;
      aim();
    }
    requestAnimationFrame(follow);
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(follow);
  [350, 700, 1100, 1600, 2200].forEach((ms, i, all) =>
    setTimeout(() => {
      if (stopped) return;
      // The visitor moved on (another view, another spotlight): stop, don't scroll their new page.
      if (generation !== scrollGeneration || !el.isConnected) return stop();
      if (Math.abs(el.getBoundingClientRect().top - offset) > 6) aim();
      if (i === all.length - 1) stop();
    }, ms),
  );
}

/** Bottom edge of the sticky desktop header (0 on phones, where the header scrolls away). */
export function stickyHeaderBottom(): number {
  const bar = document.querySelector('.topbar');
  return bar && getComputedStyle(bar).position === 'sticky' ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
}

/**
 * Run 96: a band that just landed in a card (the cloud's second read): when it, or the band above it (`from`), is
 * under the sticky header or a phone's tab bar, bring both up as a result lands. No-op when both show.
 */
export function revealBand(el: HTMLElement, from: HTMLElement = el): void {
  const top = stickyHeaderBottom();
  const nav = document.querySelector('nav.tabs');
  const bottom = nav && getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect().top : window.innerHeight;
  if (from.getBoundingClientRect().top < top || el.getBoundingClientRect().bottom > bottom) scrollToSettled(from, top + LANDING_GAP_PX);
}

/** Ends any settle loop and scrolls to the top of the page. */
function scrollToTop(): void {
  scrollGeneration++;
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
}

/** Where a revealed result's top lands below the sticky header: room for the tour's "next step" pill above it. */
const LANDING_GAP_PX = 60;
/** Two columns: how much of a result must show from the top of the page (its title, badges, first lines). */
const FROM_TOP_ROOM_PX = 200;
/** `belowFold`: a result starting less than this far above the bottom of the screen is out of sight. */
const BELOW_FOLD_ROOM_PX = 160;
/** `belowFold`: how much of it to bring on screen (the button that started it stays in view above it). */
const BELOW_FOLD_SHOW_PX = 360;

/**
 * After an action whose result appears below it (Assess, Generate), bring the result up.
 * Single-column layouts (phones) render it below the form or the payload preview, under the fold:
 * bring its top near the top of the screen. Two columns: when the result's first lines fit on screen
 * from the very top of the page, go there whenever the page sits scrolled down: the tab strip and the
 * tour stay whole (not cut by the sticky header) and the tour's next step shows beside the result.
 * Where the page sits when the result appears depends on timing (Chrome's scroll anchoring moves it
 * while the form clears and the tour changes step), so no band of positions is safe to leave alone.
 * When the result doesn't fit from the top, only a title under the sticky header needs moving: it
 * lands 60 px below the header, room for the tour's "next step" pill above it.
 * `belowFold` (Generate): also bring the result up when it starts below the bottom of the screen.
 */
export function revealResult(el: HTMLElement, opts: { belowFold?: boolean } = {}): void {
  const oneColumn = typeof matchMedia === 'function' && matchMedia('(max-width: 920px)').matches;
  if (oneColumn) {
    const barBottom = stickyHeaderBottom();
    if (el.getBoundingClientRect().top > barBottom + 100) scrollToSettled(el, barBottom + LANDING_GAP_PX);
    return;
  }
  // Two columns: look now, and again while the layout above settles. The tour moving on a step
  // re-renders on its own and can push the result under the sticky header after the first look.
  const generation = scrollGeneration;
  let stopped = false;
  const stop = () => {
    stopped = true;
    for (const ev of INPUT_EVENTS) window.removeEventListener(ev, stop);
  };
  for (const ev of INPUT_EVENTS) window.addEventListener(ev, stop, { passive: true });
  const look = (): boolean => {
    const barBottom = stickyHeaderBottom();
    const top = el.getBoundingClientRect().top;
    // Generate on a laptop: its report starts under the button, which can sit at the bottom edge
    // of the screen. Bring its first lines up, keeping the button in view above them.
    if (opts.belowFold && top > window.innerHeight - BELOW_FOLD_ROOM_PX) {
      stop();
      scrollToSettled(el, Math.max(barBottom + LANDING_GAP_PX, window.innerHeight - BELOW_FOLD_SHOW_PX));
      return true;
    }
    // Fits from the top: go there unless already there. Run 12 measured a result left 63 px under the
    // header (the tabs and the tour cut off) because anchoring had stopped the page 3 px past a band.
    if (window.scrollY + top + FROM_TOP_ROOM_PX <= window.innerHeight) {
      if (window.scrollY < 1) return false;
      stop();
      scrollToTop();
      return true;
    }
    if (top >= barBottom + 8) return false;
    stop();
    scrollToSettled(el, barBottom + LANDING_GAP_PX);
    return true;
  };
  if (look()) return;
  [150, 400, 800, 1200].forEach((ms, i, all) =>
    setTimeout(() => {
      // `window` is gone when a test's page is torn down before the last look (run 16, jsdom).
      if (stopped || typeof window === 'undefined') return;
      if (generation !== scrollGeneration || !el.isConnected) return stop();
      if (!look() && i === all.length - 1) stop();
    }, ms),
  );
}
