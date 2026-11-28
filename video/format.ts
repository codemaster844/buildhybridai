import { CHAPTERS, type Line } from './story';

/** A line as it appeared in the video. */
export interface Cue {
  /** Seconds from the first video frame. */
  at: number;
  end: number;
  line: Line;
}

/** SRT timestamp, e.g. 00:01:02,345. */
export function stamp(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3_600_000))}:${p(Math.floor(ms / 60_000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}

/** Subtitles for YouTube: what is said (or captioned) and when. Each cue shows for at least 1.2 s. */
export function srt(cues: Cue[]): string {
  return cues
    .map((c, i) => `${i + 1}\n${stamp(c.at)} --> ${stamp(Math.max(c.end, c.at + 1.2))}\n${c.line.vo ?? [c.line.cap, c.line.sub].filter(Boolean).join('\n')}\n`)
    .join('\n');
}

/** YouTube's minimum chapter length (YouTube Help, *Video chapters*); a list that breaks it may show no chapters. */
export const MIN_CHAPTER_SECONDS = 10;

/**
 * YouTube chapter list for the video description. The first chapter must start at 0:00; a chapter
 * whose line never appeared (e.g. a scene a take skipped) is left out, so times stay ascending.
 * YouTube's minimum chapter length is 10 s, so a chapter that would run shorter (a scene the
 * take hurried through) is left out too, and the one before it runs on. The last chapter runs to
 * the end of the film, which the recorder holds on the closing card.
 */
export function chapters(cues: Cue[], list: { from: string; title: string }[] = CHAPTERS): string {
  const found = list.flatMap(({ from, title }, i) => {
    const c = cues.find((q) => q.line.id === from);
    if (i > 0 && !c) return [];
    return [{ s: i === 0 || !c ? 0 : Math.floor(c.at), title }];
  });
  const kept = found.filter((ch, i) => i === 0 || i === found.length - 1 || found[i + 1].s - ch.s >= MIN_CHAPTER_SECONDS);
  return kept.map(({ s, title }) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} ${title}`).join('\n') + '\n';
}

/** Words spoken in the voice-over (the caption when a line has no separate voice-over). */
export const spokenText = (l: Line) => l.vo ?? [l.cap, l.sub].filter(Boolean).join(' ');

/** A JPEG's size, from its first start-of-frame marker (the screencast sends baseline JPEGs). */
export function jpegSize(b: Uint8Array): { w: number; h: number } | null {
  const u16 = (i: number) => (b[i] << 8) | b[i + 1];
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: u16(i + 5), w: u16(i + 7) };
    i += 2 + u16(i + 2);
  }
  return null;
}

/** A stretch of the film, [from, to] in seconds. */
export type Span = [number, number];

/**
 * Where a take can lose time without anyone seeing or hearing it: the picture is still and nothing is
 * said. For a take whose row came late, these are mostly the waits for Gemini Nano (the spinner and
 * the seconds counter barely move the picture). At this measure a line of typing or the pointer
 * moving barely moves it either, so the end of the note's typing can fall in one, and jump. Read from the finished film's frames, not the recorder's
 * clock, which the picture trails (by 0.4–3 s on the build box).
 *
 * `diffs[i]` is the mean change (0–255, gray) from frame i−1 to frame i, at `fps`. `speech` is when
 * something is said (or, captions only, when a caption is still being read). A span starts before
 * `before` (on the clock: Assess's result came then, and the result's hold after it stays), keeps
 * `margin` from every change and every line, and is `min` long at least. Times are rounded inward
 * to a tenth, for typing into an editor.
 *
 * A change of `bridge` seconds or less between two still stretches is a status line appearing in
 * the wait (Lantern's run panel adds one at 8 s and a Save for later button at 12 s): the two are
 * one wait, cut once, not two cuts that each leave a flash of it. Only between two stretches of
 * `min` or more (a short pause before a click stays, with the click), and only into one that
 * starts before `before`: the picture shows the result no earlier than the clock, so a stretch
 * after it never joins the wait, even where the result lands in one frame.
 */
export function quietSpans(diffs: number[], fps: number, speech: Span[], before: number, { tol = 0.5, margin = 0.25, min = 1, bridge = 0.2 } = {}): Span[] {
  const still: Span[] = [];
  let from = 0;
  for (let i = 1; i <= diffs.length; i++) {
    if (i < diffs.length && diffs[i] < tol) continue;
    if (i - 1 > from) {
      const [a, b] = [from / fps, (i - 1) / fps];
      const last = still[still.length - 1];
      if (last && a - last[1] <= bridge + 1e-6 && a < before && last[1] - last[0] >= min && b - a >= min) last[1] = b;
      else still.push([a, b]);
    }
    from = i;
  }
  const said = [...speech].sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const [a, b] of still) {
    // The still stretch less every line said in it.
    let at = a;
    for (const [s, e] of [...said, [b, b] as Span]) {
      if (e <= at) continue;
      const to = Math.min(s, b);
      const lo = Math.ceil((at + margin) * 10 - 1e-6) / 10;
      const hi = Math.floor((to - margin) * 10 + 1e-6) / 10;
      if (hi - lo >= min - 1e-9 && lo < before) out.push([lo, hi]);
      at = Math.max(at, e);
      if (at >= b) break;
    }
  }
  return out;
}

/** A time in the film after `spans` are cut out of it. */
export const afterCuts = (t: number, spans: Span[]) => t - spans.reduce((n, [a, b]) => n + Math.max(0, Math.min(t, b) - a), 0);

/** The cues of a film with `spans` cut out, for its subtitles and chapters. */
export const cutCues = (cues: Cue[], spans: Span[]): Cue[] => cues.map((c) => ({ ...c, at: afterCuts(c.at, spans), end: afterCuts(c.end, spans) }));

/** m:ss.s, e.g. 0:26.9. */
export const mmssTenths = (x: number) => `${Math.floor(x / 60)}:${(x % 60).toFixed(1).padStart(4, '0')}`;

/** An ffmpeg command that cuts `spans` out of `film` (and its sound, if it has a voice-over). */
export function cutCommand(film: string, cutFilm: string, spans: Span[], voice: boolean): string {
  const keep = `not(${spans.map(([a, b]) => `between(t,${a},${b})`).join('+')})`;
  return `ffmpeg -i "${film}" -vf "select='${keep}',setpts=N/FRAME_RATE/TB"${voice ? ` -af "aselect='${keep}',asetpts=N/SR/TB"` : ''} "${cutFilm}"`;
}
