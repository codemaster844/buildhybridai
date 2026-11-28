import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { L } from '../i18n';
import { Icon } from './icons';
import { isDefined } from './sdk/load';

/**
 * A modal sheet (bottom sheet on phones) on ui-sdk's Dialog: focus moves in and stays in, the page
 * behind goes inert, and Escape, the close button or a press beside the panel closes it. It is open
 * while it is mounted, so every close ends in `onClose` and the owner unmounts it.
 * The content is the full-screen overlay (in the top layer once ui-sdk has loaded); the panel sits inside.
 */
export function Sheet({
  id,
  title,
  onClose,
  children,
  actions,
  tag,
  fallbackFocus,
}: {
  id: string;
  title: string;
  onClose: () => void;
  children: ComponentChildren;
  actions?: ComponentChildren;
  /** Shown before the title, like the demo's tag. */
  tag?: ComponentChildren;
  /** Where focus goes on close when the control that opened the sheet has gone (what replaced it). */
  fallbackFocus?: () => HTMLElement | null | undefined;
}) {
  const upgraded = () => isDefined('ui-dialog');
  // ui-sdk returns focus when it closes the dialog itself (Escape, the close button). When the owner
  // unmounts it instead (Done, a press beside the panel), focus would be left on the page.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const fallback = useRef(fallbackFocus);
  fallback.current = fallbackFocus;
  useEffect(
    () => () =>
      void setTimeout(() => {
        const a = document.activeElement;
        if (a && a !== document.body) return;
        if (opener?.isConnected) opener.focus();
        else fallback.current?.()?.focus({ preventScroll: true });
      }),
    [],
  );
  // A body that scrolls (a short phone screen, a long result) takes keyboard focus, so it can be
  // scrolled without a pointer (axe: scrollable-region-focusable). One that fits adds no tab stop.
  const body = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const check = () => setScrolls(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(check) : null;
    ro?.observe(el);
    const mo = new MutationObserver(check);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    el.addEventListener('load', check, true); // an image that arrives later
    return () => {
      ro?.disconnect();
      mo.disconnect();
      el.removeEventListener('load', check, true);
    };
  }, []);
  return (
    <ui-dialog open onopenchange={(e) => !e.detail.value && onClose()}>
      <ui-dialog-content
        id={id}
        class="modal modal--sheet"
        initial-focus=".sheet__close"
        onClick={(e) => e.target === e.currentTarget && onClose()}
        onKeyDown={(e) => !upgraded() && e.key === 'Escape' && onClose()}
      >
        <div class="sheet">
          <header class="sheet__head">
            {tag}
            {/* A heading of level 2 of its own (ui-sdk gives it the role). */}
            <ui-dialog-title class="sheet__title">{title}</ui-dialog-title>
            <ui-dialog-close>
              <button type="button" class="sheet__close" aria-label={L('Close', 'Cerrar')} onClick={() => !upgraded() && onClose()}>
                <Icon name="x" size={18} />
              </button>
            </ui-dialog-close>
          </header>
          <div class="sheet__body" ref={body} tabIndex={scrolls ? 0 : undefined}>
            {children}
          </div>
          {actions && <footer class="sheet__actions">{actions}</footer>}
        </div>
      </ui-dialog-content>
    </ui-dialog>
  );
}
