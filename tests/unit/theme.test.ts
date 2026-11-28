import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Dark is the default. Light comes from the OS setting, unless the page's host says otherwise with
 * `data-theme` on the root (a host's preview page can force either theme). So the light tokens
 * appear twice: under the media query, guarded against `data-theme="dark"`, and under
 * `data-theme="light"`. The two copies must stay the same.
 */
const css = readFileSync(path.resolve(__dirname, '../../src/styles/app.css'), 'utf8');

/** The declarations of the first block opened by `opener` (no nested braces inside a token block). */
function block(opener: string): string[] {
  const at = css.indexOf(opener);
  expect(at, opener).toBeGreaterThanOrEqual(0);
  const start = css.indexOf('{', at + opener.length - 1) + 1;
  const end = css.indexOf('}', start);
  return css
    .slice(start, end)
    .split(';')
    .map((d) => d.replace(/\/\*[\s\S]*?\*\//g, '').trim())
    .filter(Boolean);
}

describe('theme tokens (src/styles/app.css)', () => {
  it('the OS light theme stands back when the host sets data-theme="dark"', () => {
    expect(css).toMatch(/@media \(prefers-color-scheme: light\) \{\s*:root:not\(\[data-theme='dark'\]\) \{/);
    expect(css.match(/prefers-color-scheme/g)).toHaveLength(1);
  });

  it('data-theme="light" gets exactly the same light tokens as the OS light theme', () => {
    const media = block(":root:not([data-theme='dark']) {");
    const forced = block(":root[data-theme='light'] {");
    expect(media.length).toBeGreaterThan(20);
    expect(forced).toEqual(media);
    expect(media).toContain('color-scheme: light');
  });

  it('the dark default sets every token the light theme changes', () => {
    const dark = new Set(block(':root {').map((d) => d.split(':')[0].trim()));
    for (const d of block(":root[data-theme='light'] {")) expect(dark.has(d.split(':')[0].trim()), d).toBe(true);
  });
});
