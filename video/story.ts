/**
 * The walkthrough's words: on-screen captions (`cap`, `sub`) and the voice-over (`vo`, spoken when
 * LANTERN_VOICE is set; defaults to the caption). Edit here to retime the video: every caption is
 * held at least as long as its voice-over. Two cuts (LANTERN_CUT): `rescue` (the default, RESCUE
 * below) follows one trapped-person report end to end in 1:30 or less; `long` (LINES) is the full
 * tour, under 3:00 (judges stop there). The voice-over follows VIDEO_SCRIPT.md, shortened where the
 * screen already says it.
 */
export interface Line {
  id: string;
  cap: string;
  sub?: string;
  vo?: string;
  /** The hybrid switch, called out under the caption in the sub-line's place (run 65). */
  route?: Route;
}

/**
 * Run 65: which way the AI runs, and why, on screen in the first 30 s. Two halves in the app's route
 * colours and icons, the device's (green, the chip) and the cloud's (blue, the cloud), one lit: each half
 * is [why, what], the why bold (empty: none; both empty: the icon alone). `from` shows that half lit
 * first, and the switch moves to `on` when the page comes back online, in the frame the app's header
 * says *Online* (or a moment after the caption shows, if it is online already). The words count toward
 * the caption's reading time, as a sub-line's do; they are never spoken (the `.srt` follows the voice-over).
 */
export interface Route {
  on: 'device' | 'cloud';
  from?: 'device' | 'cloud';
  device: [why: string, what: string];
  cloud: [why: string, what: string];
}

/** A route callout's words, as read (for its reading time). */
export const routeText = (r?: Route) => (r ? [...r.device, ...r.cloud].filter(Boolean).join(' ') : '');

const line = (id: string, l: Omit<Line, 'id'>): Line => ({ id, ...l });

export const LINES = {
  title: line('title', {
    cap: 'Lantern: damage assessment that keeps working when the grid goes dark.',
    // The first words name both halves of the hybrid (Judge scorecard, Nov 19): the card shows them too.
    vo: 'Lantern: Gemini Nano on the device, even offline, and Gemini in the cloud for the big picture.',
  }),
  // Who it is for, and the network going down, in one line: the on-device result lands before 0:30.
  intro: line('intro', {
    cap: 'After a flood, CERT volunteers go door to door surveying the damage.',
    sub: 'The network is the first thing to fail. So: no signal.',
    vo: 'After a flood, CERT volunteers go door to door surveying the damage, and the network fails first. So: no signal.',
  }),
  typing: line('typing', {
    cap: 'As you type, Gemini Nano picks out people, needs and hazards, on this device.',
    sub: 'It also counts the name and house number it will redact.',
    vo: 'As I type, Gemini Nano in Chrome picks out people, needs and hazards on this device, and a name to redact before anything syncs.',
  }),
  assess: line('assess', {
    cap: 'Assess: a structured report from the on-device model. Offline, in seconds, 0 bytes sent.',
    vo: 'Firebase AI Logic runs it on-device: a structured report against a JSON schema, offline, in seconds, with zero bytes sent.',
  }),
  receipt: line('receipt', {
    cap: 'Every result has a route receipt. A volunteer confirms it: the AI suggests, people decide.',
  }),
  spanish: line('spanish', {
    cap: 'One tap switches the app to Spanish. Gemini Nano reads Spanish notes on-device; the coordinator still gets English.',
    vo: 'Many volunteers work in Spanish: one tap switches the app, Gemini Nano reads the note on the device, and the coordinator still gets English.',
  }),
  routes: line('routes', {
    cap: 'Every task has its own route. Offline, everything stays on this device.',
    sub: 'Photos never go to the cloud without the volunteer’s yes.',
    // The yes itself is said once, in the next scene, where the question is on screen (run 35).
    vo: 'Every task has its own route: extraction is device-only, and photo triage is device-first.',
  }),
  online: line('online', {
    cap: 'Back online: the redacted report syncs. No photo, no name.',
    vo: 'Back online, Firestore syncs the redacted report. No photo, no name.',
  }),
  // The photo question on screen (run 35). With Gemini Nano ready no photo task asks, so the film
  // shows it where it honestly comes up: a cloud second opinion, pressed once online, answered
  // Keep on device. One line with the sync's chapter.
  ask: line('ask', {
    cap: 'Online, a cloud second opinion still asks: “Send this photo to the cloud?”',
    sub: 'Keep on device, and nothing is sent.',
    vo: 'Online, a cloud second opinion still asks before the photo leaves the device.',
  }),
  // Said only when the queue doesn't show the first note's need (queueNeed below).
  queue: line('queue', {
    cap: 'The coordinator sees every report ranked by urgency.',
  }),
  // The person in the first note comes back (Judge scorecard, Nov 19): their need reached the team,
  // their name didn't. One line with the queue's, so the slow take keeps its time for the team laptop.
  queueNeed: line('queueNeed', {
    cap: 'Ranked by urgency: the oxygen concentrator from the first note is here, as a need.',
    sub: 'The name in that note never left the volunteer’s device.',
    vo: 'The coordinator sees reports ranked by urgency: the oxygen concentrator from the first note is here; the name stayed on the device.',
  }),
  payload: line('payload', {
    cap: 'For the big picture Lantern uses the cloud on purpose, with de-identified lines only.',
    sub: 'You can read the exact payload first: no photos, no names, no house numbers, no coordinates.',
    vo: 'For the big picture, Lantern goes to the cloud on purpose, with de-identified lines only. You can read the exact payload first.',
  }),
  sitrep: line('sitrep', {
    cap: 'Gemini writes the situation report. If the network drops, it is drafted on-device instead.',
    vo: 'Gemini writes the situation report; if the network drops, it is drafted on-device.',
  }),
  // The team leader's step after the reports (run 8): it has to work with no AI and no network.
  outputs: line('outputs', {
    cap: 'Print a one-page EOC briefing, or hand off an ICS 213 message: exact counts, no AI, no network.',
    vo: 'A one-page briefing prints for the operations center; the ICS 213 message needs no AI or network.',
  }),
  // Run 17: a phone with no built-in AI hands a report to a team laptop by file (run 16). Filmed as the
  // laptop's side (Try a sample request), which runs in every target, on real Gemini Nano when live.
  team: line('team', {
    cap: 'No built-in AI on a phone? A team laptop assesses its report from a file: on-device, never the cloud.',
    vo: 'A phone without built-in AI hands its report to a team laptop by file: Gemini Nano, never the cloud.',
  }),
  policy: line('policy', {
    cap: 'Routing policy lives in Firebase Remote Config: tuned live, no redeploy. App Check guards every cloud call.',
    vo: 'Routing policy lives in Remote Config: an agency can keep every photo on the device, live, with no redeploy. App Check guards every cloud call.',
  }),
  glance: line('glance', {
    cap: 'Hybrid at a glance: four AI tasks, each routed for what it needs.',
    // Run 52: said in the card's 10 s at an unhurried pace, its verb first (the photo's yes is the long cut's own scene).
    vo: 'Lantern routes four AI tasks through Firebase AI Logic, each for what it needs: capture on the device, the big picture in the cloud.',
  }),
  end: line('end', {
    cap: 'Lantern',
    // Run 63: the card's impact line, so the .srt (YouTube's captions and transcript) and the voice carry
    // it, not the card alone: the FCC's figure as the card shows it (checked against the report, run 62),
    // the source named in the line, then the card's answer. 23 words, about 8 s at 175 a minute; the card
    // holds END_CARD_SECONDS (10). Firebase AI Logic is said with the glance card, and is on this one.
    vo: 'Five days after Helene, the FCC counted 48.7% of cell sites out in North Carolina’s affected counties. Lantern triages at the door anyway.',
  }),
} satisfies Record<string, Line>;

/** YouTube chapters (written next to the video as .chapters.txt for the description). */
export const CHAPTERS: { from: keyof typeof LINES; title: string }[] = [
  { from: 'title', title: 'Lantern' },
  { from: 'typing', title: 'No signal: on-device assessment' },
  { from: 'spanish', title: 'In Spanish, with English reports' },
  { from: 'routes', title: 'Per-task routing and the privacy ledger' },
  { from: 'online', title: 'Sync, the photo question and the coordinator view' },
  { from: 'payload', title: 'Cloud situation report from de-identified lines' },
  { from: 'team', title: 'No built-in AI? A team laptop' },
  { from: 'policy', title: 'Remote Config policy and App Check' },
  { from: 'glance', title: 'Hybrid at a glance' },
];

/**
 * The rescue cut (the default since Nov 19, run 40): one trapped-person report, end to end, with the
 * hybrid split on screen. It opens on the moment (run 46; run 60: the note becoming the triaged card,
 * CRITICAL, with where it ran and which model; run 82: the problem first, then the queue with it first),
 * staged at the end of the take and shown first. Then the
 * story: James's note
 * (SAMPLE_NOTES.trapped) is typed with no signal and assessed on the device; back online, Command
 * ranks it Critical by 0:30; its de-identified line goes to the cloud for the situation report; the
 * request log and the glance card show the split and why.
 * No line says a trapped person is *always* critical: that rule is Rick's to keep,
 * and this report is Critical without it (Destroyed + trapped scores 12; Critical is 9).
 */
export const RESCUE = {
  // The opening (run 46): what Lantern is for, on screen, before how. The team's queue with the rescue
  // on top replaces the title card, and the first spoken line still names both halves of the hybrid
  // (Judge scorecard). The queue never holds James's name: the home is *someone*, its street on screen.
  // Run 52 (the hook): a stranger scrolling past reads it all in the main line, the trapped person, no
  // signal and Lantern putting them first, by 0:04 (13 words, in the opening's larger caption; the line
  // break is the caption's own, \n). Run 48's *the moment it came back* is scene 4's now (*Back online*).
  // Caption and sub-line are 23 words (run 51: 24): a silent take holds the still for their reading time
  // (190 wpm), about 7.9 s, and the voice-over starts as the caption reads.
  //
  // Run 52, the voice-over re-timed to the silent cut: each line fits the seconds from its cue to the next
  // in run 51's take (the opening's from this one's word count), said unhurried (about 3.8 syllables a
  // second, a breath at each comma), so Rick's own voice over the silent film, or `say` (178 wpm, quicker),
  // lands with the picture, and a voiced take's row comes no later than the silent one's.
  //
  // Run 60 (the wow first): the opening is the messy note becoming the triaged card, its route strip
  // naming the model and where it ran (*On-device · Gemini Nano … Firebase AI Logic*), CRITICAL leading.
  // The verbs are split as the app splits them: Gemini Nano reads the note, Lantern's score marks it
  // Critical (never *Nano ranks*). The level isn't named (real Gemini Nano may say Major). *On a laptop*,
  // not *this laptop*: a demo or test take simulates the model, and its band says so. The queue's row is
  // scene 4's (about 0:28). Caption and sub-line: 27 words (8.5 s at 190 wpm).
  //
  // Run 65 (the hybrid switch in the cold open): the sub-line is the switch itself. The card above it
  // shows the device half twice (its strip, *0 B sent*, and the dashed *Cloud · no signal*), so the
  // words go to the half that isn't on screen yet: back online, Gemini in the cloud, the team's report.
  // The band and the card's strip say *Firebase AI Logic*. 28 words (8.8 s), one more than run 64's
  // (the first take's *cloud Gemini writes the team's report* made the film 89.8 s).
  //
  // Run 82 (the problem, then the input to a ranked card inside 10 s): three beats, one caption line each,
  // each line appearing in its place in one box: the problem over the note at the door, the card Gemini
  // Nano made of it, then the team's queue with it ranked first (R01, CRITICAL), by about 0:07. The switch
  // left the opening for the time (13 words); scene 4 still shows it inside 0:30, and the card's own strip
  // says where it ran. *On a laptop* stays in the words: the film never shows a phone.
  rescueOpen: line('rescueOpen', {
    cap: 'Someone is trapped. No signal. Who does the team reach first?\nGemini Nano on a laptop reads the note; Lantern marks it Critical.\nBack online, the team’s queue puts it first.',
    // 22 words: the cut's voice-over stays inside its 62 s (tests/unit/video.test.ts).
    vo: 'Someone’s trapped, no signal: who does the team reach first? Gemini Nano reads the note on the laptop; back online, it’s first.',
  }),
  // The signal goes as this line starts: the pill flips to Offline, then the note is typed.
  rescueTyping: line('rescueTyping', {
    cap: 'Offline, Gemini Nano reads the note on this device: someone trapped, a gas leak.',
    sub: 'It also counts the name and house number it will redact.',
    vo: 'Gemini Nano in Chrome reads the note as it’s typed: someone trapped, a gas leak, a name to redact.',
  }),
  // The level isn't named: real Gemini Nano may call it Major (still Critical, 4 + 7 = 11). The zoom shows it.
  rescueAssess: line('rescueAssess', {
    cap: 'Assess: a structured report from the on-device model. Offline, in seconds, 0 bytes sent.',
    vo: 'Assess: a structured report from Gemini Nano, offline, in seconds, with zero bytes sent.',
  }),
  // Run 54: its row says, from its own record, *No signal* and *Arrived after N others* (it is the latest
  // to reach the team), so the line says what the row shows: last to arrive, first on the list.
  // Run 65: the switch moves to the cloud as the signal comes back (the sync close up), and names the
  // work it takes: the team's report (0:40), never the queue, which a score ranks with no AI. The caption
  // already says *Back online*, and the device half is its icon alone (the opening named it). Run 64's
  // sub-line (the name and house number never left the device) is the payload scene's point at 0:33.
  // 23 words, one fewer than run 64's.
  rescueQueue: line('rescueQueue', {
    cap: 'Back online, it reaches the team last, and the queue puts it first: Critical.',
    route: { on: 'cloud', from: 'device', device: ['', ''], cloud: ['', 'Cloud Gemini, via Firebase AI Logic, writes the team’s report'] },
    vo: 'Back online, it reaches the team last, and the queue puts it first: critical, someone trapped.',
  }),
  rescuePayload: line('rescuePayload', {
    cap: 'For the big picture, Lantern uses the cloud on purpose, with de-identified lines only.',
    sub: 'The need goes (trapped). The name and house number don’t.',
    vo: 'For the big picture, Lantern sends the cloud de-identified lines only: the need goes, the name doesn’t.',
  }),
  rescueSitrep: line('rescueSitrep', {
    cap: 'Gemini in the cloud writes the situation report. Its first action: the rescue.',
    vo: 'Gemini in the cloud writes the situation report, and its first action is the rescue.',
  }),
  // Run 49: the drill on the SITREP card. The cloud's stream is cut on purpose (that one request; the
  // app stays online), and Gemini Nano on the device redrafts it: "takes over", never "continues".
  rescueDrill: line('rescueDrill', {
    cap: 'A drill: the signal drops mid-report. Gemini Nano takes over.',
    sub: 'Lantern’s own fallback; the SDK doesn’t redraft a broken stream.',
    vo: 'Drill: the signal drops mid-report; Gemini Nano on the device takes over.',
  }),
  rescueLog: line('rescueLog', {
    cap: 'The request log shows the split: on the device, 0 bytes sent; to the cloud, de-identified lines.',
    vo: 'The request log shows the split: the note and photo on the device, de-identified lines to the cloud.',
  }),
  // The why, and the close: the same cards as the long cut.
  glance: LINES.glance,
  end: LINES.end,
} satisfies Record<string, Line>;

export const RESCUE_CHAPTERS: { from: keyof typeof RESCUE; title: string }[] = [
  { from: 'rescueOpen', title: 'Who to reach first: a rescue with no signal' },
  { from: 'rescuePayload', title: 'To the cloud, de-identified: the situation report' },
  { from: 'rescueLog', title: 'The hybrid split, and why' },
];

export type CutName = 'rescue' | 'long';
/** Each cut's lines (in story order), its YouTube chapters, and the length it must stay within. */
export const CUTS: Record<CutName, { lines: Line[]; chapters: { from: string; title: string }[]; limitSeconds: number }> = {
  rescue: { lines: Object.values(RESCUE), chapters: RESCUE_CHAPTERS, limitSeconds: 90 },
  long: { lines: Object.values(LINES), chapters: CHAPTERS, limitSeconds: 178 },
};
