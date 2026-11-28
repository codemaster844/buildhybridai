import { describe, expect, it } from 'vitest';
import { afterCuts, chapters, cutCommand, cutCues, jpegSize, MIN_CHAPTER_SECONDS, mmssTenths, quietSpans, spokenText, srt, stamp, type Cue, type Span } from '../../video/format';
import { CHAPTERS, CUTS, LINES, RESCUE, RESCUE_CHAPTERS } from '../../video/story';

const lines = Object.values(LINES);
const words = (s: string) => s.trim().split(/\s+/).length;

describe('walkthrough story (video/story.ts)', () => {
  it('every line has a caption and an id matching its key', () => {
    for (const [key, l] of Object.entries(LINES)) {
      expect(l.id).toBe(key);
      expect(l.cap.trim().length).toBeGreaterThan(0);
    }
  });

  it('the voice-over leaves time for the app inside the 3:00 limit', () => {
    // ~175 wpm for a synthetic or calm voice; the rest of the 3:00 is model runs, typing and transitions.
    const spoken = lines.reduce((n, l) => n + words(spokenText(l)), 0);
    const seconds = (spoken / 175) * 60;
    expect(seconds).toBeLessThan(115);
    // Burned-in captions stay short enough to read at a glance.
    for (const l of lines) expect(words(l.cap), l.id).toBeLessThanOrEqual(20);
  });

  it('chapters start with the title, follow the story order, and meet YouTube’s minimum of 3', () => {
    const order = Object.keys(LINES);
    expect(CHAPTERS[0].from).toBe('title');
    expect(CHAPTERS.length).toBeGreaterThanOrEqual(3);
    const idx = CHAPTERS.map((c) => order.indexOf(c.from));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });
});

describe('the rescue cut (video/story.ts, RESCUE; the default since Nov 19)', () => {
  const rescue = Object.values(RESCUE);

  it('every line has a caption and an id matching its key, unique beside the long cut’s', () => {
    for (const [key, l] of Object.entries(RESCUE)) {
      expect(l.id).toBe(key);
      expect(l.cap.trim().length).toBeGreaterThan(0);
      // A line both cuts share is the same line; any other id is new, so its voice clip is its own.
      if (key in LINES) expect(l).toBe(LINES[key as keyof typeof LINES]);
    }
    expect(CUTS.rescue.lines).toEqual(rescue);
  });

  it('the voice-over leaves time for the app inside 1:30', () => {
    // As above (~175 wpm). A harness take (run 40, after the trim) filmed this voice-over in 1:13.
    const spoken = rescue.reduce((n, l) => n + words(spokenText(l)), 0);
    expect((spoken / 175) * 60).toBeLessThan(62);
    // The opening's hook comes a line a beat (run 82), so each of its lines is what a beat adds; every other caption is read whole.
    for (const l of rescue) {
      const parts = l.id === 'rescueOpen' ? l.cap.split('\n') : [l.cap];
      for (const part of parts) expect(words(part), l.id).toBeLessThanOrEqual(20);
    }
    expect(RESCUE.rescueOpen.cap.split('\n')).toHaveLength(3);
    expect(CUTS.rescue.limitSeconds).toBe(90);
  });

  it('never says a trapped person is always critical: that rule is Rick’s to keep', () => {
    for (const l of rescue) expect([l.cap, l.sub, l.vo].join(' '), l.id).not.toMatch(/\balways\b/i);
  });

  it('chapters start with its opening, follow the story order, and meet YouTube’s minimum of 3', () => {
    const order = Object.keys(RESCUE);
    expect(RESCUE_CHAPTERS[0].from).toBe('rescueOpen');
    expect(RESCUE_CHAPTERS.length).toBeGreaterThanOrEqual(3);
    const idx = RESCUE_CHAPTERS.map((c) => order.indexOf(c.from));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });
});

describe('subtitles and chapters (video/format.ts)', () => {
  const cue = (id: keyof typeof LINES, at: number, end: number): Cue => ({ at, end, line: LINES[id] });

  it('formats SRT timestamps', () => {
    expect(stamp(0)).toBe('00:00:00,000');
    expect(stamp(62.3456)).toBe('00:01:02,346');
    expect(stamp(3725.5)).toBe('01:02:05,500');
    expect(stamp(-1)).toBe('00:00:00,000');
  });

  it('writes numbered SRT cues with the spoken text and a minimum display time', () => {
    const out = srt([cue('title', 0, 5), cue('receipt', 10, 10.2)]);
    expect(out).toBe(
      `1\n00:00:00,000 --> 00:00:05,000\n${LINES.title.vo}\n\n2\n00:00:10,000 --> 00:00:11,200\n${LINES.receipt.cap}\n`,
    );
  });

  it('lists chapters from 0:00 at the second their first line appears', () => {
    const cues = [cue('title', 0.4, 6), cue('typing', 17.2, 21), cue('spanish', 49.9, 56), cue('routes', 59, 68), cue('online', 69, 75), cue('payload', 80, 88), cue('team', 92, 104), cue('policy', 104.7, 114), cue('glance', 116.2, 127)];
    const out = chapters(cues).trim().split('\n');
    expect(out[0]).toBe('0:00 Lantern');
    expect(out[1]).toBe('0:17 No signal: on-device assessment');
    expect(out.at(-3)).toBe('1:32 No built-in AI? A team laptop');
    expect(out.at(-2)).toBe('1:44 Remote Config policy and App Check');
    expect(out.at(-1)).toBe('1:56 Hybrid at a glance');
    expect(out).toHaveLength(CHAPTERS.length);
  });

  it('leaves out a chapter under 10 s (YouTube’s minimum), and the one before it runs on', () => {
    const cues = [cue('title', 0.4, 6), cue('typing', 17.2, 21), cue('payload', 78, 88), cue('team', 92, 104), cue('policy', 104.7, 112), cue('glance', 111.9, 125)];
    const out = chapters(cues).trim().split('\n');
    expect(out).toEqual(['0:00 Lantern', '0:17 No signal: on-device assessment', '1:18 Cloud situation report from de-identified lines', '1:32 No built-in AI? A team laptop', '1:51 Hybrid at a glance']);
    // Every chapter but the last (which runs to the closing card) lasts at least 10 s.
    const secs = out.map((l) => l.split(' ')[0].split(':').map(Number)).map(([m, s]) => m * 60 + s);
    for (let i = 1; i < secs.length; i++) expect(secs[i] - secs[i - 1]).toBeGreaterThanOrEqual(MIN_CHAPTER_SECONDS);
  });

  it('lists the rescue cut’s chapters from its own list', () => {
    const r = (id: keyof typeof RESCUE, at: number, end: number): Cue => ({ at, end, line: RESCUE[id] });
    const cues = [r('rescueOpen', 0, 6.6), r('rescueTyping', 7.2, 15), r('rescueQueue', 22.4, 28), r('rescuePayload', 29.3, 36), r('rescueSitrep', 37, 43), r('rescueLog', 44.6, 52), r('glance', 53, 63)];
    expect(chapters(cues, RESCUE_CHAPTERS).trim().split('\n')).toEqual([
      '0:00 Who to reach first: a rescue with no signal',
      '0:29 To the cloud, de-identified: the situation report',
      '0:44 The hybrid split, and why',
    ]);
  });

  it('leaves out a chapter whose scene was not filmed, so the times stay ascending', () => {
    const out = chapters([cue('title', 0, 5), cue('typing', 12, 20), cue('policy', 98, 108)]).trim().split('\n');
    expect(out).toEqual(['0:00 Lantern', '0:12 No signal: on-device assessment', '1:38 Remote Config policy and App Check']);
  });
});

describe('the cut for 0:30 (video/format.ts: quietSpans, cutCues)', () => {
  /** 10 s at 10 frames a second: the picture moves at 1.8–2.0 s and 8.0–8.2 s (the pointer, the result landing), and a spinner barely moves it between. */
  const film = () => Array.from({ length: 100 }, (_, i) => ((i >= 18 && i <= 20) || (i >= 80 && i <= 82) ? 7 : i === 50 ? 0.36 : 0.01));
  const lines: Span[] = [
    [0, 1.5],
    [9, 10],
  ];

  it('finds a still, silent wait, a quarter second inside its edges, to a tenth', () => {
    expect(quietSpans(film(), 10, lines, 9)).toEqual([[2.3, 7.6]]);
  });

  it('never cuts into a line, or after the result came (its hold on screen stays)', () => {
    const said: Span[] = [...lines, [4, 5]];
    expect(quietSpans(film(), 10, said, 9)).toEqual([
      [2.3, 3.7],
      [5.3, 7.6],
    ]);
    expect(quietSpans(film(), 10, said, 5)).toEqual([[2.3, 3.7]]);
  });

  it('takes a wait out once though a status line appears in it, but never joins it to what follows the result', () => {
    // Still from 2 s to 8 s but for a status line at 4.0 s (one frame) and a button at 6.0–6.1 s (two).
    const wait = film().map((d, i) => (i === 40 ? 7 : i === 60 || i === 61 ? 4.5 : d));
    expect(quietSpans(wait, 10, lines, 9)).toEqual([[2.3, 7.6]]);
    // The result came at 6 s on the clock: what is still after the button is its hold, and stays.
    expect(quietSpans(wait, 10, lines, 6)).toEqual([[2.3, 5.6]]);
    // Three frames of change is more than a status line: not bridged.
    const moved = wait.map((d, i) => (i === 62 ? 4.5 : d));
    expect(quietSpans(moved, 10, lines, 9)).toEqual([
      [2.3, 5.6],
      [6.5, 7.6],
    ]);
    // A still stretch under a second on either side (a pause before a click) is not joined.
    const click = wait.map((d, i) => (i === 25 ? 7 : d));
    expect(quietSpans(click, 10, lines, 9)).toEqual([[2.8, 7.6]]);
  });

  it('finds nothing in a moving picture, or in a still one shorter than a second', () => {
    expect(quietSpans(film().map(() => 3), 10, [], 99)).toEqual([]);
    expect(quietSpans(film().slice(0, 13), 10, [], 99)).toEqual([]);
  });

  it('moves the subtitles and chapters to the cut film', () => {
    const spans: Span[] = [
      [2, 4],
      [6, 7],
    ];
    expect([1, 3, 5, 8].map((t) => afterCuts(t, spans))).toEqual([1, 2, 3, 5]);
    const r = (id: keyof typeof RESCUE, at: number, end: number): Cue => ({ at, end, line: RESCUE[id] });
    // The slowed take's chapters (0:00, 0:43, 1:00) less 13.2 s cut before the row.
    const cues = [r('rescueOpen', 0, 6.1), r('rescueTyping', 7.1, 21.5), r('rescueQueue', 37.8, 43.5), r('rescuePayload', 43.8, 50.6), r('rescueSitrep', 50.9, 60.5), r('rescueLog', 60.8, 68.9), r('glance', 69.3, 79.9)];
    const cut = cutCues(cues, [
      [5.8, 6.8],
      [15.1, 16.5],
      [17.2, 21.5],
      [26.9, 33.4],
    ]);
    expect(cut[1].end).toBeCloseTo(21.5 - 1 - 1.4 - 4.3, 6);
    expect(srt(cut).split('\n')[5]).toBe('00:00:06,100 --> 00:00:14,800');
    expect(chapters(cut, RESCUE_CHAPTERS).trim().split('\n').map((l) => l.split(' ')[0])).toEqual(['0:00', '0:30', '0:47']);
  });

  it('prints the cut as an ffmpeg command, the later stretch first, with the sound only when there is a voice-over', () => {
    const later: Span[] = [
      [26.9, 33.4],
      [17.2, 21.5],
    ];
    const keep = `not(between(t,26.9,33.4)+between(t,17.2,21.5))`;
    expect(cutCommand('a.mp4', 'a.cut.mp4', later, true)).toBe(`ffmpeg -i "a.mp4" -vf "select='${keep}',setpts=N/FRAME_RATE/TB" -af "aselect='${keep}',asetpts=N/SR/TB" "a.cut.mp4"`);
    expect(cutCommand('a.mp4', 'a.cut.mp4', later, false)).not.toContain('-af');
    expect([mmssTenths(26.86), mmssTenths(65.04), mmssTenths(5.8)]).toEqual(['0:26.9', '1:05.0', '0:05.8']);
  });
});

describe('jpegSize (the size of the frames Chrome really sent)', () => {
  // SOI, a JFIF segment, a Huffman table (C4, not a frame), then the baseline frame header (C0).
  const jpeg = (w: number, h: number, sof = 0xc0) =>
    Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...Array(14).fill(0), 0xff, 0xc4, 0x00, 0x04, 0, 0, 0xff, sof, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, ...Array(9).fill(0)]);

  it('reads a full-size and a stretched frame, past the segments before the frame header', () => {
    expect(jpegSize(jpeg(1920, 1080))).toEqual({ w: 1920, h: 1080 });
    expect(jpegSize(jpeg(1024, 576))).toEqual({ w: 1024, h: 576 });
    expect(jpegSize(jpeg(1280, 720, 0xc2))).toEqual({ w: 1280, h: 720 });
  });

  it('says it does not know rather than guess, for a file that is not a JPEG or is cut short', () => {
    expect(jpegSize(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
    expect(jpegSize(jpeg(1920, 1080).slice(0, 30))).toBeNull();
  });
});
