import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/preact';

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}
globalThis.__UI_SDK_STRICT__ = true;

// jsdom gaps
if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:test';
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};
// jsdom has no layout, so scrolling is a no-op (it would print "Not implemented").
window.scrollTo = (() => {}) as typeof window.scrollTo;

// ui-sdk's parts need these (its testing guide): assigned, since jsdom has some without the parts that matter.
HTMLElement.prototype.showPopover = function () {};
HTMLElement.prototype.hidePopover = function () {};
Element.prototype.getAnimations = () => [];
Element.prototype.scrollIntoView = function () {};
Element.prototype.checkVisibility = () => true;
Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
document.elementFromPoint = () => null;
document.elementsFromPoint = () => [];
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
document.head.append(Object.assign(document.createElement('style'), { textContent: '[popover] { display: block !important }' }));
const attachInternals = HTMLElement.prototype.attachInternals;
HTMLElement.prototype.attachInternals = function (this: HTMLElement) {
  const internals = attachInternals.call(this) as ElementInternals & Record<string, unknown>;
  const fill: Record<string, unknown> = {
    setFormValue: () => {},
    setValidity: () => {},
    checkValidity: () => true,
    reportValidity: () => true,
    states: new Set<string>(),
  };
  for (const [k, v] of Object.entries(fill)) if (typeof internals[k] === 'undefined' || k === 'states') Object.defineProperty(internals, k, { value: v, configurable: true });
  return internals;
};

let errors: unknown[][] = [];
const realError = console.error;

beforeEach(() => {
  errors = [];
  console.error = (...args: unknown[]) => {
    errors.push(args);
    realError(...args);
  };
  // The Field view looks for optional sample photos.
  globalThis.fetch = vi.fn(async () => new Response('{"samples":[]}', { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
});

afterEach(() => {
  cleanup();
  console.error = realError;
  if (errors.length) throw new Error(`console.error was called during the test: ${JSON.stringify(errors[0]).slice(0, 300)}`);
});
