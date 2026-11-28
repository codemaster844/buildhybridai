import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The production build swaps re2js for a stub (src/vendor/re2js-unused.ts, 45 KB gzip saved on a
 * slow first load). That is only safe while Firestore uses re2js for nothing but the regex
 * functions of Pipeline queries, which Lantern never runs. This pins the assumption to the
 * installed SDK: an upgrade that uses re2js anywhere else fails here, not on a volunteer's phone.
 */
describe('re2js stub', () => {
  const dir = new URL('../../node_modules/@firebase/firestore/dist/', import.meta.url);
  const file = readdirSync(dir).find((f) => /^common-.*\.esm\.js$/.test(f));

  it('Firestore uses RE2JS only in the LIKE, regex_contains and regex_match pipeline functions', () => {
    expect(file).toBeTruthy();
    const src = readFileSync(new URL(file!, dir), 'utf8');
    const uses = [...src.matchAll(/RE2JS\.compile/g)].map((m) => {
      // The class that contains this use: the nearest "class X" before it.
      const before = src.slice(0, m.index);
      return /class (\w+)[^{]*\{(?![\s\S]*\nclass )[\s\S]*$/.exec(before)?.[1];
    });
    expect(uses).toEqual(['__PRIVATE_CoreLike', '__PRIVATE_CoreRegexContains', '__PRIVATE_CoreRegexMatch']);
    // Imported for nothing else.
    expect([...src.matchAll(/\bRE2JS\b/g)].length).toBe(uses.length + 1);
  });

  it('the app itself never builds a Pipeline query', () => {
    const files = readdirSync(new URL('../../src/', import.meta.url), { recursive: true }) as string[];
    for (const f of files.filter((f) => /\.(ts|tsx)$/.test(f) && !f.includes('vendor'))) {
      const src = readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/firebase\/firestore\/pipelines|\bpipeline\(\)|regexMatch|regexContains/);
    }
  });

  it('the stub fails the way Firestore expects (an error it catches and logs)', async () => {
    const { RE2JS } = await import('../../src/vendor/re2js-unused');
    expect(() => RE2JS.compile()).toThrow(/not bundled/);
  });
});

/**
 * ui-sdk (about 20 KB gzip and growing with each component) upgrades markup after first paint, so it
 * must stay off the slow-network critical path: one module imports its elements, and only
 * src/ui/sdk/load.ts reaches that module, through a dynamic import. A static import anywhere else
 * would put it in the entry chunk (or make index.html preload it). `npm run test:perf` checks the build.
 */
describe('ui-sdk stays off the critical path', () => {
  const files = (readdirSync(new URL('../../src/', import.meta.url), { recursive: true }) as string[]).filter((f) => /\.(ts|tsx)$/.test(f));
  const read = (f: string) => readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf8');

  it('only src/ui/sdk/ui-sdk.ts (the elements) and ui-sdk-agent.ts (the agent bridge) load @ui-sdk code', () => {
    const importers = files.filter((f) => /from ['"]@ui-sdk\/|import ['"]@ui-sdk\//.test(read(f).replace(/import type[^;]+;/g, '')));
    expect(importers.map((f) => f.replaceAll('\\', '/')).sort()).toEqual(['ui/sdk/ui-sdk-agent.ts', 'ui/sdk/ui-sdk.ts']);
  });

  it('both modules are reached only through import()', () => {
    for (const f of files) {
      const src = read(f);
      expect(src, f).not.toMatch(/(from|import) ['"](\.\/|\.\.\/)*(ui\/)?(sdk\/)?ui-sdk(-agent)?['"]/);
    }
    expect(read('ui/sdk/load.ts')).toMatch(/import\('\.\/ui-sdk'\)/);
    expect(read('ui/sdk/load.ts')).toMatch(/import\('\.\/ui-sdk-agent'\)/);
  });
});
