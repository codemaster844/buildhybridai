/**
 * Is the demo open on a phone or a tablet? Chrome there has no built-in model (Gemini Nano runs in
 * desktop Chrome only: laptops and Windows tablets), so on those the demo starts as the device in
 * the visitor's hand, with no built-in AI, and offers one switch to a laptop with Gemini Nano (run 59).
 *
 * Pure: it reads only what it is given, so a unit test can try every case.
 */
export type Handheld = 'phone' | 'tablet';

export interface NavLike {
  userAgent: string;
  maxTouchPoints?: number;
  /** User-Agent Client Hints (Chromium): `mobile` is true on a phone. */
  userAgentData?: { mobile?: boolean } | null;
}

export function handheld(nav: NavLike): Handheld | null {
  const ua = nav.userAgent || '';
  // iPadOS Safari asks for the desktop site, a Mac's user agent: only the touch screen gives it away.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1)) return 'tablet';
  if (nav.userAgentData?.mobile === true || /iPhone|iPod|Mobi/.test(ua)) return 'phone';
  // Android without "Mobile" in its user agent is a tablet.
  if (/Android/.test(ua)) return 'tablet';
  return null;
}
