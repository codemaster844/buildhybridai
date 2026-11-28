/**
 * Lantern also runs embedded in other pages (the demo is published as a private preview page,
 * inside a sandboxed frame at an unknown sub-path). Sandboxed frames usually block printing and
 * downloads, and may give the page an opaque origin, so these helpers never assume either.
 */

/** True when Lantern runs inside another page's frame. */
export function isEmbedded(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true; // a cross-origin parent can make the check itself throw
  }
}

export const TABS = ['field', 'command', 'hybrid'] as const;
export type Tab = (typeof TABS)[number];

/** The view named by the URL hash (`#field`, `#command`, `#hybrid`), if any. */
export function tabFromHash(hash = location.hash): Tab | null {
  const name = hash.replace(/^#/, '');
  return (TABS as readonly string[]).includes(name) ? (name as Tab) : null;
}

/** Hash routing in the plain `#name` form only: relative, so it works at any path and in frames. */
export function setHash(name: string) {
  try {
    history.replaceState(history.state, '', `#${name}`);
  } catch {
    try {
      location.hash = name;
    } catch {
      /* the view still changes; only the URL doesn't */
    }
  }
}

/**
 * Whether writing to the clipboard is allowed here. Inside a frame without the clipboard-write
 * permission, calling the API logs a permissions-policy violation, so check first.
 */
export function clipboardWritable(): boolean {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
  const policy = (document as Document & { permissionsPolicy?: { allowsFeature(f: string): boolean }; featurePolicy?: { allowsFeature(f: string): boolean } })
    .permissionsPolicy ?? (document as Document & { featurePolicy?: { allowsFeature(f: string): boolean } }).featurePolicy;
  try {
    if (policy && !policy.allowsFeature('clipboard-write')) return false;
  } catch {
    /* unknown feature name: try the API */
  }
  return true;
}

/** Files the team sends on (Hand off, the team laptop): here, not in either lazy chunk, so neither imports the other. */
export function download(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** The phone's share sheet for a file (Quick Share, Bluetooth, mail, chat), when there is one. */
export function canShareFile(name: string, type: string): boolean {
  try {
    if (isEmbedded() || typeof navigator.canShare !== 'function') return false;
    return navigator.canShare({ files: [new File(['x'], name, { type })] });
  } catch {
    return false;
  }
}
export async function shareFile(text: string, name: string, type: string): Promise<'shared' | 'cancelled' | 'failed'> {
  try {
    await navigator.share({ files: [new File([text], name, { type })], title: name });
    return 'shared';
  } catch (e) {
    return (e as Error)?.name === 'AbortError' ? 'cancelled' : 'failed';
  }
}
