import type { JSX } from 'preact';
import { quoteSpans } from '../data/evidence';
import type { ReportView } from '../data/repoCore';
import { L, label } from '../i18n';

/** Who read the note: Gemini, on the device or in the cloud. The demo hands in its own (src/ui/Demo.tsx). */
export interface NoteReader {
  lead: () => string;
  title: (words: string, chip: string) => string;
}
export const GEMINI_READ: NoteReader = {
  lead: () => L('Gemini read', 'Gemini leyó'),
  title: (w, chip) => L(`Gemini read “${w}” as ${chip}`, `Gemini leyó «${w}» como ${chip}`),
};

/**
 * Run 87: the result card's note with each chip's words marked, where the model's quote for that chip is in
 * the note word for word (src/data/evidence.ts); anything else, and a call at the door, shows the note plain.
 * `list` is the same links in words, for the open card (a phone has no hover).
 */
export function NoteMarks({ report: r, reader, list }: { report: ReportView; reader: NoteReader; list?: boolean }) {
  const note = r.noteRedacted;
  const t = r.triage;
  const marks = !r.call && r.ai.status === 'done' ? quoteSpans(note, t) : [];
  const kind = (tag: string) => ((t?.needs as string[] | undefined)?.includes(tag) ? 'need' : 'hazard');
  const chip = (tag: string) => label(tag as Parameters<typeof label>[0]);
  if (list)
    return marks.length ? (
      <p class="result__evidence">
        <span class="result__label">{reader.lead()}</span>{' '}
        {marks.map((m, i) => (
          <span key={m.tag}>
            {i > 0 && ' · '}
            <mark class={`ev ev--${kind(m.tag)}`}>{note.slice(m.start, m.end)}</mark> {L('as', 'como')} {chip(m.tag)}
          </span>
        ))}
      </p>
    ) : null;
  const out: (string | JSX.Element)[] = [];
  let at = 0;
  for (const m of marks) {
    const words = note.slice(m.start, m.end);
    out.push(
      note.slice(at, m.start),
      <mark key={m.tag} class={`ev ev--${kind(m.tag)}`} title={reader.title(words, chip(m.tag))}>
        {words}
      </mark>,
    );
    at = m.end;
  }
  out.push(note.slice(at));
  return <>{out}</>;
}
