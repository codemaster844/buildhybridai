import type { Triage } from './model';

/** A chip's words, as the model quoted them from the field note (run 87). */
export interface Quote {
  tag: string;
  quote: string;
}

export interface Span {
  tag: string;
  start: number;
  end: number;
}

const WORD = /[\p{L}\p{N}]/u;

/**
 * Where each chip's quote is in the note the team gets: word for word (letter case aside), on whole words,
 * one span per chip on the card, never overlapping another and never touching a redacted [person] or
 * [phone]. A quote that isn't there (the model read the note before redaction, or paraphrased) gives nothing.
 */
export function quoteSpans(note: string, t: Pick<Triage, 'needs' | 'hazards' | 'evidence'> | undefined): Span[] {
  const lower = note.toLowerCase();
  if (!t?.evidence || lower.length !== note.length) return [];
  const shown = [...t.needs, ...t.hazards] as string[];
  const held = [...note.matchAll(/\[[^\]]*\]/g)].map((m) => [m.index, m.index + m[0].length]);
  const out: Span[] = [];
  for (const { tag, quote } of t.evidence) {
    const q = quote.trim().toLowerCase();
    if (!q || !shown.includes(tag) || out.some((s) => s.tag === tag)) continue;
    for (let at = lower.indexOf(q); at >= 0; at = lower.indexOf(q, at + 1)) {
      const end = at + q.length;
      const clash = [...held, ...out.map((s) => [s.start, s.end])].some(([a, b]) => at < b && end > a);
      if (!clash && !WORD.test(note[at - 1] ?? '') && !WORD.test(note[end] ?? '')) {
        out.push({ tag, start: at, end });
        break;
      }
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The triage without its quotes (a team-laptop file, a second opinion: neither is shown with marks). */
export function withoutQuotes<T extends { evidence?: unknown }>(t: T): T {
  const { evidence: _drop, ...rest } = t;
  void _drop;
  return rest as T;
}

/** The quotes found in the note, as the note writes them; the rest dropped, so a name never syncs in one. */
export function keepQuotes<T extends Pick<Triage, 'needs' | 'hazards' | 'evidence'>>(t: T, note: string): T {
  if (!t.evidence) return t;
  const evidence = quoteSpans(note, t).map((s) => ({ tag: s.tag, quote: note.slice(s.start, s.end) }));
  return evidence.length ? { ...withoutQuotes(t), evidence } : withoutQuotes(t);
}
