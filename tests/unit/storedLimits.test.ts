import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cutForRedaction, redact } from '../../src/data/redact';
import { fitText, MemoryRepo, sanitizeForStorage, sitrepForStorage, STORED_MAX } from '../../src/data/repoCore';

/**
 * Text the app stores fits firestore.rules' limits: the rules refuse a longer area, note or
 * situation report, and the app would show *sync error* for a report its volunteer can't fix.
 * The documents themselves go through the emulator in tests/rules/appWrites.rules.test.ts.
 */

describe('stored text limits', () => {
  it('are the numbers firestore.rules checks', () => {
    const rules = readFileSync('firestore.rules', 'utf8');
    const limit = (re: RegExp) => Number(re.exec(rules)?.[1]);
    expect(limit(/isStr\(d\.area, (\d+)\)/)).toBe(STORED_MAX.area);
    expect(limit(/isStr\(d\.noteRedacted, (\d+)\)/)).toBe(STORED_MAX.noteRedacted);
    expect(limit(/isStr\(d\.noteEnglish, (\d+)\)/)).toBe(STORED_MAX.noteEnglish); // run 112
    expect(limit(/isStr\(request\.resource\.data\.markdown, (\d+)\)/)).toBe(STORED_MAX.sitrepMarkdown);
  });

  it('fitText keeps short text as it is, and cuts long text to the limit with a mark', () => {
    expect(fitText('Elm Street', 200)).toBe('Elm Street');
    expect(fitText('x'.repeat(200), 200)).toBe('x'.repeat(200));
    const cut = fitText('word '.repeat(100), 200);
    expect(cut.length).toBeLessThanOrEqual(200);
    expect(cut).toMatch(/^word word .*word…$/);
  });

  it('never splits an emoji', () => {
    const text = `${'a'.repeat(198)}🌊🌊`; // the cut would fall between the first emoji's two halves
    const cut = fitText(text, 200);
    expect(cut).toBe(`${'a'.repeat(198)}…`);
    expect(cut.length).toBeLessThanOrEqual(200);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(cut)).toBe(false);
  });

  it('applies to every report write and patch, and to situation reports, on every backend', async () => {
    const long = `[person] (78) uses oxygen. ${'Siding torn off. '.repeat(400)}`;
    const patch = sanitizeForStorage({ noteRedacted: long, area: 'Elm '.repeat(80), noteEnglish: long });
    expect(patch.noteRedacted!.length).toBeLessThanOrEqual(STORED_MAX.noteRedacted);
    expect(patch.noteEnglish!.length).toBeLessThanOrEqual(STORED_MAX.noteEnglish);
    expect(patch.noteRedacted).toMatch(/^\[person\] \(78\) uses oxygen\. .*…$/);
    expect(patch.area!.length).toBeLessThanOrEqual(STORED_MAX.area);
    expect(sanitizeForStorage({ updatedAt: 2 })).toEqual({ updatedAt: 2 }); // a patch without text gains none

    const repo = new MemoryRepo();
    await repo.saveSitrep({ id: 's1', incidentId: 'i', createdAt: 1, markdown: '## S\n'.repeat(5000), source: 'in_cloud', reportCount: 1, includedCount: 1, ms: 1 });
    expect(repo.sitreps[0].markdown.length).toBeLessThanOrEqual(STORED_MAX.sitrepMarkdown);
    expect(sitrepForStorage(repo.sitreps[0]).markdown).toBe(repo.sitreps[0].markdown);
  });

  it('cutForRedaction (text redacted after the cut) cuts at a space, outside every match, within the limit', () => {
    const tokens = ['732-555-0142', '(732) 555-0142', 'ana@example.org', '123-45-6789', '1200 W. Oak Rd', 'Calle Olmo 412', 'Doña Rosa', 'María López (78)'];
    for (const token of tokens) {
      for (let start = 80; start < 100; start++) {
        const text = `${'a '.repeat(start / 2)}${start % 2 ? 'b' : ''}${token} after`;
        const cut = cutForRedaction(text, 90);
        expect(cut.length, token).toBeLessThanOrEqual(90);
        expect(cut.endsWith('…'), token).toBe(true);
        const kept = cut.slice(0, -1);
        // Whatever the cut kept redacts exactly as the same words do in the whole text.
        expect(redact(text).text.startsWith(redact(kept).text), `${token} at ${start}`).toBe(true);
      }
    }
    expect(cutForRedaction('short', 90)).toBe('short');
    expect(cutForRedaction('x'.repeat(100), 90)).toBe(`${'x'.repeat(89)}…`); // no space at all: a hard cut
  });
});
