import { useEffect } from 'preact/hooks';

/** The element that last took focus. A removed element fires no focus event, so this keeps it. */
let lastFocused: Element | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    lastFocused = e.target as Element;
  });
  // A press somewhere else (a blank part of the page, which takes no focus) is the visitor moving on.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (lastFocused && !(e.target instanceof Node && lastFocused.contains(e.target))) lastFocused = null;
    },
    true,
  );
}

export const lastFocusedElement = (): Element | null => lastFocused;

/** Removed from the page, or disabled (which Chrome blurs): focus didn't leave it by choice. */
const takenAway = (el: Element) => !el.isConnected || (el as HTMLButtonElement).disabled === true;

/**
 * A control that a state change takes away (removed, or disabled): when focus falls from it to the
 * page, hand it to the first of `to` still on the page, so keyboard and screen-reader users keep
 * their place. Only when the element that had focus is in `group` (`data-focus-group`) and was taken
 * away; if the visitor moved on (focus elsewhere, or a press on another part of the page), nothing
 * happens. preventScroll: the page stays where it is.
 */
export function useKeepFocus(group: string, to: () => (HTMLElement | null | undefined)[]): void {
  useEffect(() => {
    if (typeof requestAnimationFrame === 'undefined') return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const last = lastFocused;
      if (!last || last.getAttribute('data-focus-group') !== group || !takenAway(last)) return;
      to()
        .find((el) => el?.isConnected)
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  });
}
