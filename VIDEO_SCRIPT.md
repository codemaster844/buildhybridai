# Lantern: demo video script (final, 2:41, under the contest's 3:00)

This file has three parts: **the script** (2:41, under the contest's 3:00, or 2:47 with the Spanish insert), **the film in place** (what `docs/video/lantern-walkthrough.mp4` shows today), and **how to record it**. Every quoted string is copied from captures of a tested demo build. The first 30 s (P1–P5, run 116) come from run 115's tested build, `index-CpLJ0oZO.js`. Judges watch the first 3 minutes of a public YouTube video, so 2:41 leaves 19 s for a slow take.

**What answers each criterion, and when:**
- **Potential Impact, from 0:00:** a woman of 78 on oxygen, with gas by the meter, is 10th in line by arrival and 2nd on Lantern's list (P1, P3, P4); a report written in Spanish, its English beside it for the coordinator (P5); the FCC's 48.7% (rows 1 and 16); a phone that waits, and the volunteer's own call (row 11).
- **Technological Implementation, from 0:03:** the question names Firebase AI Logic, and the phone's read goes to the cloud only after the yes, its label in P3's caption (P2–P3); on the laptop, Gemini Nano's read on the device, then the cloud's second opinion after a yes, each with its time and bytes (rows 2–6); the report's cloud-first route with Lantern's checked fallback (rows 9–10); routes, receipts, the ledger, Remote Config and the modes (rows 12–15).
- **Quality of the Idea, from 0:03:** a photo leaves only after a yes (P2, row 5); the ranking is code, not an AI, and shows first come beside it (P4); the cloud's English beside the note, kept out of the ranking (P5); the de-identified lines (row 8).
- **Design, from 0:00:** one focal line on the first screen (P1); one band per read and a dashed line for the route not taken (P3, rows 3 and 6); the queue's line and strip, one move from 10th to 2nd (P4, row 7).

**The recorder doesn't film this script yet.** `npm run video` and `npm run video:live` film the rescue cut in `video/story.ts` (`RESCUE`), the film in place, on a laptop-sized page. Making this script the recorder's cut, phone rows included, is recorder work (`video/story.ts`, `video/walkthrough.spec.ts`) plus a take. Both are Rick's call. Until then, B (*record it yourself*) can follow the table by hand, and *Filming the phone rows* (below the table) says how to film P1–P5 and row 11. Since run 113 the demo shows a notice when another team's report arrives, about 5 s after the first card; a new demo take, the recorder's or one by hand, carries it until it is closed, opened or another view is picked (*The notice in the laptop take*, below the table; **K**).

## The script (final, 2:41)

**The first 30 seconds (run 116): one person, one read, one move.** The film opens on a phone, in one take, in real time, with the taps paced as in the table.
1. **The hook (P1, 0:00).** The first words a judge hears: *"She's on oxygen. Gas by the meter."* On screen, the first screen's one focal line: without Lantern, Maria (78) is 10th in line.
2. **The person in danger (P2, 0:03).** The volunteer won't go in. The phone has no built-in AI, so it asks before the photo goes to the cloud, naming Firebase AI Logic; the volunteer says yes (0:05).
3. **The read (P3, 0:07).** Maria's card, read in the cloud after that yes. By 0:08 its band, *In the cloud, with your OK · 1.8 s (scripted)* and *Scripted AI, in place of Gemini via Firebase AI Logic*, its reason, *Power-dependent medical + Major damage + Gas leak*, and the redacted note, *on oxygen, smel gas by meter so didnt go in*, are on screen.
4. **The move (P4, 0:12).** Another team's report comes in, and the take taps **Command**: the queue's line says first come, first served would put her report 10th and Lantern puts it 2nd, and the strip moves it there once (about 0:14 to 0:15). Lantern's ranking is code, not an AI.
5. **That other report (P5, 0:21).** Willow Street's row: the volunteer's note in Spanish, and beside it the cloud's English, marked machine translated after that volunteer's yes (scripted, in place of Gemini). The ranking never reads it.

From 0:30 the film explains: why it matters (the FCC figure), then the laptop, where Gemini Nano runs, and the rest.

**What run 116 changed, and what it traded.**
- **The hook is spoken.** Run 113's first words were *"No AI built into this phone."*, which named a limit, not the stakes. Now the first 3 s say who is in danger, and the screen gives her place in line.
- **The person in danger is said, and shown.** The note's *smel gas by meter so didnt go in* was on Maria's card before, but no word or caption said it. Now P2 says it and P3 shows it.
- **The payoff comes straight after the card.** In run 113's order the queue's line came last, at 0:30, after Willow Street's row. Now the take waits for the notice, then taps **Command** (not **See it in the queue**), so the line and strip play at 0:14, and Willow Street's row follows by a scroll.
- **The cost:** the notice shows for about 1.5 s and its button is never pressed; its report is P5's. Run 113's P5 and P6 (the row, then its English in close up) are one row now, and run 113's P7 is P4. The film is 7 s shorter (2:41).
- **The night band still plays over the card's title** (P3), shown and not narrated, as since run 113.

**Why the phone opening is true.**
- **What a phone does.** A phone browser has no on-device model, so on a phone Lantern asks before the cloud (P2), or saves and waits (row 11). Gemini Nano runs only in desktop Chrome, which P1's lane says (*Gemini Nano (in desktop Chrome), even with no signal.*) and the film shows on the laptop from row 1 on.
- **The answer is scripted, and every phone frame says so.** In the demo build the phone's cloud answer is scripted:
  - the banner and the question say *Demo mode*, and the question adds *Nothing leaves this page: a yes runs the scripted cloud answer.*;
  - the time reads *(scripted)*;
  - the card reads *Scripted AI, in place of Gemini via Firebase AI Logic*;
  - Willow Street's English reads *(scripted, in place of Gemini)*.

  The night band in P3's frame says *(scripted)* and *Simulated from the demo's scripted reports.*; P1's caption says *Demo mode, scripted AI*; P3's caption carries the card's own label, *scripted AI, in place of Gemini via Firebase AI Logic*; P3's words and P5's caption and words say *scripted here*. Frames scrolled past the banner (P3, P5) carry the *Demo mode · scripted AI* corner tag.
- **Two yeses (run 113).** P2's yes is the film's volunteer's, for Maria's photo. Willow Street's English followed its own volunteer's yes, on another team's phone, which the film never shows: its row's label names it, and P5 says *that volunteer's*.
- **The ranking is never a model's.** P3 says what the read found; P4 says *Lantern's code* puts her report 2nd, and the line under the strip says *added up in code, not by an AI*.
- **What the film never claims.** It never claims an on-device result on a phone, and it never calls the scripted answer live Gemini.

**The moment.** The evening after a flood, a volunteer reaches a house on Elm Street. The woman inside is 78 and on oxygen, the power has been out since 6 am, water is about two feet up the living-room walls, and there's a smell of gas by the meter, so the volunteer doesn't go in.
- **Who it's about.** This is an illustrative scenario about no real person.
- **The demo's numbers.** *10th in line* and *2nd of 10* are the demo's own: 9 fictional reports from two fictional teams arrive first (`docs/SOURCES.md`, part 5).
- **Why it matters.** Row 1's caption gives the one outage figure a read page gives: FCC, Oct 1, 2024, 48.7% of cell sites out in the parts of North Carolina Hurricane Helene hit (`docs/SOURCES.md`).

**The demo's timing.** These are the demo's numbers, from a scripted read, not a phone's time over a real network.
- **The film's opening (run 116).** `v116/open116.mjs` in the build session's scratchpad (`YES=2000 CMD=13500 WILLOW=21000`), on run 115's tested demo build (`index-CpLJ0oZO.js`): headless Chromium at 390 × 844 with an iPhone user agent, a fresh browser, service workers blocked, no network or CPU throttle. Timed once each in three runs (light, dark, light, not medians), which agree within 0.1 s:
  - **Assess an example** tapped at 3.0 to 3.1 s from the page's open; the question up at once;
  - **Send photo once** at 5.2 s; the card at 7.0 s (the scripted 1.8 s read);
  - the notice at 12.0 s, 5 s after the card; the card's place then reads *2nd of 11*;
  - **Command** tapped at 13.6 s: the queue's line and strip open in view (383 to 619 px; the tab bar at 782), and the notice closes;
  - the strip's move falls between the 14.0 s and 15.0 s frames;
  - the scroll to Willow Street's row at 21.1 s; the row at the frame's top by 22.0 s (0 to 476 px of 844).
- **Tap Command only once the notice is up.** Tapped before the notice (11.5 s, run 116's first try), the report arrives while Command is open, and the notice rises over the strip.
- **Run 105's phone timing** (on 837ae90's demo build, `v105/phonefilm.mjs`, medians of 5): the photo question 118 ms after the tap on **Assess an example**; the ranked card 1.84 s after **Send photo once**. Run 107's build: the band over the card's title plays for 3.2 s from the card's arrival.
- **The cold path (run 113)**, a judge who taps **See it in the queue** instead (`v113/cold113.mjs`): at 390 × 844 the notice 12.1 s, the tap 15.2 s, Willow Street's row 16.4 s; at 1440 × 900 (the demo's simulated Gemini Nano) the card 4.4 s, the notice 9.4 s, the row 13.6 s.
- **The notice's wait** is the demo's: 5 s after the visitor's first card. With no card by 25 s after the open, the report comes into the queue then, and its notice waits for the first card.
- **Over a slow network.** Run 101 measured 6.35 s from opening the page to the card, unpaced, at 390 wide on Fast 3G with a 4× CPU slowdown.
- **The laptop.** The ranked card is on screen 1.9 s after the tap (median of 5 at 1440 × 900, `v101/cold.mjs` on 1be8e00; the read is scripted at 1.3 s). So row 2's 6 s is for the words, not a wait.

**Two kinds of take.** Each row's last column says which one can film it.
- **Demo take (can be filmed today, from the demo build).** The AI is scripted, and every frame says so:
  - the cards read *Scripted AI, in place of Gemini Nano via Firebase AI Logic* (the laptop's read) and *Scripted AI, in place of Gemini via Firebase AI Logic* (the cloud's);
  - every time reads *(scripted)*, and the drill reads *(scripted drill)*;
  - the banner reads *Demo mode*.

  Its words must not say that a model ran, so the voice-over uses the *Demo:* words.
- **The phone rows are demo only.** P1–P5 and row 11 exist only as a demo take:
  - the bad night, the before and after line, the rank number and the Spanish report's arrival are in the demo build only (a production card reads *Lantern ranks it critical: …*);
  - a phone has no on-device model to film.

  A film whose laptop rows are a live take keeps the *Demo mode · scripted AI* tag on every phone frame.
- **Live take (needs Rick's A).** Laptop rows 1–10 and 12–15 can be filmed live:
  - A is the deployed app in desktop Chrome 148 or later, with Gemini Nano downloaded;
  - the cloud rows also need the Firebase project;
  - the shots are the same, on the real models.

  Gemini Nano's level and words may differ from the demo's: say what it says (*If something goes wrong*, below).

**The times are targets.**
- **Words.** The voice-over runs at about 2.5 words a second, and every row's words fit its length at that pace. Each caption is 20 words at most.
- **Where the strings come from.**
  - P1–P5: run 116's captures of run 115's tested demo build at 390 × 844, × 2, with an iPhone user agent, light and dark (`v116/film/` and `v116/film2/` from `v116/open116.mjs`, `v116/cap/` from `v113/strip113.mjs`; the shot list with its frames is `v116/shotlist.html`).
  - The laptop rows: run 105's captures of the tested build at the recorder's 1024 × 576, × 1.875, dark (`v105/shots.mjs`, English and Spanish), and later runs' where a row says so.
  - Row 11: `v105/phone2.mjs`.

  The frames and their text are kept outside the repo.
- **Numbers vary by take.** Times, bytes and the drill's milliseconds vary a little from take to take:
  - the read line under the note: 284–288 ms;
  - the report's band: 1.3–1.4 s;
  - its preview: 3.2–3.5 KB;
  - the drill's strip: 2.8–2.9 s.

  Read a take's own numbers off its frames.

| # | Time | On screen (as captured) | Caption | Words said (voice-over; *Demo:* words where a live take's differ) | Runs | Take |
| --- | --- | --- | --- | --- | --- | --- |
| P1 | 0:00–0:03 | **A phone**, full height, 390 × 844 with an iPhone browser, on the demo build, cold: a fresh browser, no stored walkthrough. The first screen; the tour's step 1 leads with its before and after, a size up from the rest:<br>• *Without Lantern: Maria (78), on oxygen, is 10th in line.* / *With it: ranked by need.*<br>• the two lanes, *On the device · 0 B sent* (*Gemini Nano (in desktop Chrome), even with no signal.*) and *To the cloud · de-identified lines*<br>• *No built-in AI on this phone (simulated)*<br>• **Assess an example**, tapped at 0:03<br>Above the tour, the banner, *Demo mode* · *Scripted AI, no backend*, and a quiet link: *See it on a laptop with Gemini Nano* | **Demo mode, scripted AI. Maria is 78, on oxygen, gas by the meter. A phone with no built-in AI.** | "She's on oxygen. Gas by the meter." | — | Demo only (the before and after line is the demo's); a take from run 115's build or later (**K**) |
| P2 | 0:03–0:07 | 0.1 s after the tap, the question, over the filled form:<br>• *Send this photo to the cloud?*<br>• *A yes sends 65.8 KB: the photo and the redacted note. A no: 0 B.*<br>• *Photos would be sent to Google's Gemini API through Firebase AI Logic for this analysis only.*<br>• *Demo mode* · *Nothing leaves this page: a yes runs the scripted cloud answer.*<br>• **Keep on device (assess later)** · **Send photo once** · *Allow for this session*<br><br>At 0:05, the yes: **Send photo once**. | **The volunteer won't go in. No built-in AI here, so Lantern asks before the photo goes to the cloud.** | "The volunteer won't go in. The phone asks first." | `needs_consent`, then `ONLY_IN_CLOUD` (photo triage with no model on the device: `src/ai/glance.ts`) | Demo only |
| P3 | 0:07–0:12 | The card, 1.8 s after the yes (the scripted 1.8 s read), brought up by the page. Over its title the night band plays for about 3 s, shown and not narrated: *One bad night (scripted)*, 80 bars moving to Lantern's order, *A Critical report arrives 79th of 80.* / *Lantern ranks it 1st:* over its reason, *Simulated from the demo's scripted reports.* Under it, in frame by 0:08:<br>• *In the cloud, with your OK · 1.8 s (scripted)* · *65.8 KB sent* · *Scripted AI, in place of Gemini via Firebase AI Logic*<br>• a dashed line: *On-device · no built-in model in this browser* · *would send 0 B*<br>• **CRITICAL**, *Major*, *Single-family home*<br>• *Lantern ranks it 2nd of 10: Power-dependent medical + Major damage + Gas leak*<br>• at the frame's foot, the redacted note: *[person] (78) on oxygen, smel gas by meter so didnt go in. daughters cell [phone].*<br><br>From 0:09 the pill *Step 1 done · Next: Lose the signal* sits at the frame's top edge. | **Cloud read after the yes: scripted AI, in place of Gemini via Firebase AI Logic. Lantern's code ranks it 2nd.** | "Read in the cloud, scripted here: oxygen that needs power, and gas." | Cloud: `ONLY_IN_CLOUD` through Firebase AI Logic (scripted in the demo); the rank is Lantern's rule (`urgencyScore`) | Demo only |
| P4 | 0:12–0:21 | With no tap, 5 s after the card, the notice rises over the card's foot: *Just in from another team, in Spanish: Willow Street* · *Lantern ranks it 4th of 11: Medical need + Major damage + Standing water* · *Ranked in code, not by an AI.* Behind it, Maria's card now reads *Lantern ranks it 2nd of 11*.<br><br>At about 0:13.5, with the notice up, tap **Command** in the tab bar (not **See it in the queue**). The notice closes, and Command opens at its top, the queue's line and strip in view above the tab bar:<br>• *First come, first served would put R02, a Critical report, 10th. Lantern puts it 2nd.*<br>• under it, a strip of the 11 ranked reports: R02 moves once from a dashed ring at *10th* to *2nd*, between 0:14 and 0:15<br>• *First come: the order the demo's fictional reports reached the team. Lantern: needs, hazards and damage added up in code, not by an AI.*<br>• above, the collapsed tour (*Lose the signal*) and *Situation report · not written yet*; below, R01 *Oak Avenue*, **CRITICAL**, *Destroyed*<br><br>Hold to 0:21. | **The team's queue: first come, first served would put Maria's report 10th. Lantern's code puts it 2nd.** | "Another team's report comes in. First come, first served, her report would be tenth. Lantern's code puts it second." | No model: Lantern's ranking (`urgencyScore`) and first come (`firstCome`, `src/data/stats.ts`); the notice's report is a seeded fictional one (`src/demo/seed.ts`) | Demo only (the arrival and the line's *fictional reports* are the demo's) |
| P5 | 0:21–0:30 | Scroll down the queue to Willow Street's row, R04, at the frame's top by 0:22:<br>• **CRITICAL**, *Major*, **Willow Street**<br>• the read the team ranks, in English: *About 30 in of water inside; an older resident needs insulin kept cold; two dogs on the porch.*<br>• *Volunteer’s note, in Spanish*: *Unas 30 pulgadas de agua adentro, ya empieza el moho. [person] necesita la insulina fría y el refrigerador no funciona. Dos perros en el porche.*<br>• *English, machine translated in the cloud after the volunteer’s yes (scripted, in place of Gemini)*<br>• *About 30 inches of water inside, and mold is starting. [person] needs the insulin kept cold and the refrigerator is not working. Two dogs on the porch.*<br>• the tags *Medical need*, *Pets need help*, *Standing water*, *Mold*, then *just now* · *Cloud* | **Another team's report, in Spanish. Its English came from the cloud after that volunteer's yes (scripted here).** | "That report is in Spanish. Beside it, the cloud's English, after that volunteer's yes, scripted here. The ranking never reads it." | Cloud: the English comes back in the same `ONLY_IN_CLOUD` request as that volunteer's read (scripted in the demo); `urgencyScore` never reads it | Demo only; a live take would read *English, machine translated by Gemini in the cloud after the volunteer’s yes* (not yet run on the real model, **A**) |
| 1 | 0:30–0:37 | **The laptop** from here on: the Field view at the recorder's 1024 × 576, the tour closed, the header at **Offline**. Two beats:<br>(a) 0:30–0:33: **Flooded home (drawing)** is tapped. The drawing, the note's first line, and beside it *Assess with no signal. The team sees who to reach first.* In the demo build, under it, *On Oct 1, 2024, after Hurricane Helene, the FCC reported 48.7% of cell sites out in the parts of North Carolina it hit.* Then the before and after in full: *Without Lantern: Maria (78), on oxygen with the power out, is 10th in line, behind 9 others.* / *With it: Gemini Nano reads her note on the team's laptop via Firebase AI Logic (scripted here), even with no signal, and Lantern ranks it by need.* A live take, on the production build, has neither line.<br>(b) 0:33–0:37: a glide down to the whole note, *Maria (78) on oxygen, smel gas by meter so didnt go in. daughters cell 732-555-0142. water ~2ft up walls in livng rm (60cm?) no power since 6am*. Beside it is what the laptop read from it as it was typed: *On-device · Scripted AI · 286 ms (scripted)*, *Power-dependent medical*, *Gas leak*, *Standing water*, *3 details redacted before sending*. At 1024 × 576 the rest of the note is below the first frame, so the take needs this glide. | **Oct 1, 2024, after Helene: the FCC reported 48.7% of cell sites out where it hit North Carolina.** | "Disasters take the network down just when a team must know who to reach first." | (b) Live extraction: `ONLY_ON_DEVICE` | Demo now; live (b) needs **A** |
| 2 | 0:37–0:43 | Press **Assess damage**: *Scripted AI is reading 1 photo and the note on this device, in place of Gemini Nano.* (a live take names Gemini Nano), then *Assessing on-device…*. The header stays at **Offline**. | **On the laptop, the read runs on the device itself: no signal needed.** | "On a laptop, Gemini Nano reads it in Chrome itself, through Firebase AI Logic." *Demo: "On a laptop it reads on the device, scripted here in place of Gemini Nano."* | Device: `ONLY_ON_DEVICE` (`PREFER_ON_DEVICE` once a cloud retry is allowed) | Demo now; live needs **A** |
| 3 | 0:43–0:49 | The card:<br>• its band: *On this device · 1.3 s (scripted) · 0 B sent* · *Scripted AI, in place of Gemini Nano via Firebase AI Logic*<br>• a dashed line: *Cloud · no signal · would send 65.8 KB with the photo*<br>• **CRITICAL**, *Major*, and *Lantern ranks it 2nd of 10: Power-dependent medical + Major damage + Gas leak*<br><br>A live take's card reads *Lantern ranks it critical: …*; its place shows in row 7. | **The same call from the laptop's own read: 0 bytes sent.** | "Critical again, from the laptop's own read, and zero bytes sent." *Demo: "Second of ten again, from the laptop's own read, and zero bytes sent."* | Device (as row 2); the rank is Lantern's rule | Demo now; live needs **A** |
| 4 | 0:49–0:53 | The signal returns: the header shows **Online** and, a moment later, *All synced*. The dashed line now reads *Cloud · only after your yes · would send 65.8 KB with the photo* and holds **Get a cloud second opinion**. Press it. | **Back online, a bigger model can look, only with a yes.** | "Back online, a bigger Gemini can take a look," | Plan: *Ask first* | Demo now; live needs the project |
| 5 | 0:53–0:56 | The question again, as in P2: *Send this photo to the cloud?* · *A yes sends 65.8 KB: the photo and the redacted note. A no: 0 B.*, with **Keep on device** first. Hold for about 1 s, then press **Send photo once**. | (row 4's caption stays) | "but only with a yes." | `needs_consent`, then `ONLY_IN_CLOUD` | Demo now; live needs the project |
| 6 | 0:56–1:03 | Close up on the card's two bands:<br>• *Second opinion in the cloud, with your OK · 1.8 s (scripted) · 65.8 KB sent* · *Scripted AI, in place of Gemini via Firebase AI Logic*<br>• *Agrees: Major · adds: Needs shelter*<br><br>**CRITICAL** is unchanged and *Needs shelter* joins the needs. Keep the toast *Cloud second opinion agrees.* out of the close up. | **Only after a yes, the cloud adds detail. It never replaces the level.** | "Gemini agrees: major. It adds a need, shelter, and the level stays where it was." *Demo: "The cloud's answer, scripted here, agrees: major. It adds shelter; the level stays."* | Cloud: `ONLY_IN_CLOUD` through Firebase AI Logic | Demo now; live: real Gemini (what it adds is untested, **A**/**C**) |
| 7 | 1:03–1:08 | **Command**, scrolled to the queue:<br>• over the rows: *First come, first served would put R02, a Critical report, 10th. Lantern puts it 2nd.*<br>• under it, a strip of the 10 ranked reports: R02 moves once from a dashed ring at *10th* to *2nd* (about 1.5 s, as the strip comes into view; still, with both places, under reduced motion)<br>• R01 *Oak Avenue*, **CRITICAL**, *Destroyed* (in a panel)<br>• R02 **Elm Street**, **CRITICAL**, *Major*, *just now*, *On-device*, *No signal*, *Arrived after 9 others*<br>At 1024 × 576 R02's footer is under the fold (713 px; 626 before run 109's strip), so the shot scrolls on to it after the strip has played | **One queue for the whole team, ranked by need.** | "One queue for the whole team, ranked by need." | No model: Lantern's ranking (`urgencyScore`) | Demo or live (a live take first adds the practice reports, which bring Oak Avenue: *Before you record*, step 3) |
| 8 | 1:08–1:17 | Under **Situation report**, **Preview exactly what the model receives** (*3.3 KB, 10 of 10 reports in detail* in this capture) with *No photos. No names. No house numbers. No coordinates. Your report is highlighted.* The box opens on R02's line, highlighted: `R02 \| major \| single_family \| area: Elm Street \| needs: power_dependent_medical, shelter \| …` | **For the big picture, the cloud gets de-identified lines only.** | "For the big picture, the cloud gets de-identified lines only: the need goes, the name and house number don't." | — | Demo or live |
| 9 | 1:17–1:26 | Press **Generate**. The report's band reads *Cloud · Scripted AI · 1.4 s (scripted)*. Under *Priority actions (next 12 hours)*:<br>1. *R01 (destroyed, Oak Avenue): rescue the person trapped; …*<br>2. *R02 (major, Elm Street): restore power for medical equipment, arrange shelter; …* | **The cloud writes the team's situation report.** | "Gemini in the cloud writes the situation report: first the rescue, then power and shelter for Elm Street." *Demo: "The situation report, written in the cloud, scripted here: first the rescue, then Elm Street."* | Cloud first: `ONLY_IN_CLOUD`, with Lantern's own device fallback | Demo now; live: real Gemini |
| 10 | 1:26–1:35 | Press **Drill: lose the signal while it writes**. The strip reads:<br>• *On-device · Scripted AI · 2.9 s (scripted)*<br>• dashed: *Cloud: signal lost after 782 ms (scripted drill)* (the time varies by take)<br>• *Redrafted on this device by scripted AI, in place of Gemini Nano*<br>• *The cloud's half-written draft was dropped; nothing else left this device.* | **Signal lost mid-report: the laptop redrafts it, and the half draft is dropped.** | "If the signal drops mid-report, Lantern drops the cloud's half draft and Gemini Nano redrafts it on the laptop." *Demo: "If the signal drops mid-report, Lantern drops the half draft and the laptop redrafts it, scripted here."* | Fallback: `ONLY_ON_DEVICE` (the runner checks the policy first) | Demo now; live needs **A** |
| 11 | 1:35–1:47 | **The phone again**, in the same take as P1–P5, full height. Two beats:<br>(a) **Field**, at the tour's step 2, *Lose the signal*: press **Go offline**, then **Use another example** (a second drawing and note, at Hawthorn Drive), then **Assess damage**. The card shows *Saved on device · waiting to sync* and *Offline and this browser has no built-in model. Saved — once you reconnect, sending the photo to the cloud needs your yes: press Try now.* The tour says *Saved on this device; no AI could assess it here. Meanwhile, press Set the level yourself on the card: the team ranks your call as soon as it syncs.*<br>(b) **Set the level yourself** → *Major* + *Person trapped* → **Save my call**. The card shows *Your call* *Major*. Under *My reports (2)*: **Hawthorn Drive**, *Person trapped*, *Your call: Major*, *Waiting to sync*. | **No signal on a phone: Lantern saves it and waits, and still asks before a photo leaves.** | "With no signal, a phone saves the report and waits, and still asks before a photo leaves. Meanwhile the team ranks the volunteer's own call." | (a) `defer`; (b) no model | Demo only (the tour's offline is simulated); a real phone is Rick's **B** |
| 12 | 1:47–2:01 | **The laptop**: **Hybrid AI → Routing right now**: **Live extraction** *On-device only*, **Photo triage** *On-device only*, **Second opinion** *Ask first*, **Situation report** *Prefer cloud*. Then **Request log**, one receipt per call:<br>• **Second opinion**'s *Route receipt* *cloud · 1.8 s (scripted) · 65.8 KB sent · 1 photo out*<br>• **Photo triage**'s *Route receipt* *on-device · 1.3 s (scripted) · 0 B sent*<br>• the drilled **Situation report**, tagged *fallback*: *… 0 B sent · 3.3 KB went on the cloud try that was cut* | **Each task has its own route through Firebase AI Logic. Every call leaves a receipt.** | "Each task has its own route through Firebase AI Logic: extraction and triage on the device, the second opinion after a yes, the report cloud first. Every call leaves a receipt." | All four tasks. *Prefer cloud* is row 9's plan: the first call is `ONLY_IN_CLOUD`, with Lantern's own device fallback (the glance card in row 15 shows it the same way) | Demo now; live receipts need **A** |
| 13 | 2:01–2:09 | **Privacy ledger**:<br>• *1 photo analyzed on this device*, *1 photo sent to the cloud (with consent)*, *72.4 KB total data sent to cloud AI*<br>• *3 on-device* · *2 cloud*<br>• *Automatic fallbacks 1* | **One photo left the laptop, with consent.** | "The ledger counts what left: one photo, with consent." | — | Demo or live |
| 14 | 2:09–2:21 | **Live take:** in the Firebase console, open Remote Config, set `cloud_photo_policy` to `never` and press **Publish**. Back in the app, **Routing policy**'s *Photos to cloud* reads `never`, and *Second opinion* stops asking. **Demo take:** the **Routing policy** card only, which says *In this demo Remote Config is not connected, so these are the built-in defaults.* | **Routing policy lives in Firebase Remote Config: tuned live, no redeploy. App Check guards every cloud call.** | "Routing policy lives in Remote Config: an agency can keep every photo on the device, live, with no redeploy. App Check guards every cloud call." | Remote Config | The change is **live only** (console); a demo take shows the defaults |
| 15 | 2:21–2:31 | **Hybrid at a glance** (the recorder's card): the four tasks, each `InferenceMode`, the lock before a photo leaves, and the no-signal fallback. | **Hybrid at a glance: four AI tasks, each routed for what it needs.** | "Lantern routes four AI tasks through Firebase AI Logic, each for what it needs: capture on the device, the big picture in the cloud." | — | The recorder's card |
| 16 | 2:31–2:41 | The end card (the recorder's): *For disaster volunteers going door to door.* · *Five days after Hurricane Helene, 48.7% of the cell sites in North Carolina's affected counties were still out.* · **Lantern triages at the door anyway.** · the source (FCC, Oct 1, 2024, 707 of 1,452 sites) · the Firebase stack. The card repeats row 1's figure, so the voice-over doesn't say it again. | (the card) | "For volunteers going door to door: Lantern triages at the door anyway." | — | The recorder's card |

The captions of rows 14 and 16 and the voice-overs of rows 14–16 are `video/story.ts`'s (`policy`, `glance`, `end`), word for word.

**Optional insert after row 6 (6 s, 2:47 in all).** Tap **Español**. The card reads:
- *En este dispositivo · 1.3 s (guionizado) · 0 B enviados*;
- *IA guionizada, en lugar de Gemini Nano con Firebase AI Logic*;
- **CRÍTICO** and *Daño mayor*;
- *Lantern la pone 2.ª de 10*.

Caption: **Many volunteers work in Spanish: one tap switches the whole app.** Tap **English** to switch back.

**Where Mill Street's Spanish note could show too (run 112; not in the film, nothing new filmed).** Since run 113, Willow Street's row (P5 since run 116) shows a Spanish note beside its English, so this beat is a second example, not needed. After row 7, scroll **Command**'s queue on the laptop to Mill Street's row (*R07* once Willow Street has arrived, *R06* before; under *HIGH* and *Major*): *Volunteer’s note, in Spanish* beside *English, machine translated in the cloud after the volunteer’s yes (scripted, in place of Gemini)*, then *About 3 ft of water on the ground floor. Family of 3 upstairs, [person] uses a wheelchair. Call the daughter at [phone].* About 5 s, so 2:46 in all with it, or 2:52 with the Spanish insert too. A caption, if it is used, says only what the screen shows: the cloud's English sits beside the volunteer's Spanish, and the queue never reads it. A live take would read *English, machine translated by Gemini in the cloud after the volunteer’s yes*, which has not been run on the real model here.

**The notice in the laptop take (run 113; text only, nothing filmed).** The demo shows the notice when another team's report arrives: 5 s after the first card, or once the signal is back if the card was read offline, so in the laptop take during rows 4–6. It sits bottom right (400 px wide at 1440, over the card's lower right), hidden while a dialog, a sheet or a toast is up, until it is closed, opened or another view is picked. Since run 115 it first shows only when no request is running and no toast is up, one floating message at a time, so in the laptop take likely after row 6's toast, *Cloud second opinion agrees.* (seen on the 1440 cold path, not filmed). In a laptop take by hand, close it with **×** as it comes, before row 6's close up; the film's Spanish moment is the phone's (P5). After that, Willow Street sits at R04, under row 7's R02, with its Spanish note, and row 7's strip has 11 ranked reports. The recorder (`npm run video`) has not been run since run 113 and doesn't close it, so a new recorder take would likely show it from row 4 until the take's next change of view. Untested: whether it covers a control the recorder clicks, which would stall the take (recorder work, **K**).

### Filming the phone rows (P1–P5, row 11)

The recorder films a laptop-sized page only. Until **K**, film the phone rows by hand, from the demo build, in one take, in the app's order, which is the film's: P1–P5, then row 11 after the laptop's rows 1–10. No cut reorders them.
- **Start fresh for every take:** a new browser profile, or **Reset demo** in *About this demo* (the *Demo mode* band's button). A browser that has opened the demo keeps its walkthrough for up to 12 hours, and once Willow Street has arrived it never arrives again, so P4 and P5 need a fresh start; a reload is not enough. The night band plays once per page load, about 3 s from the card's arrival, and the queue's strip (P4) plays the first time it is fully in view after the load.
- **Touch nothing from the card to the notice; then tap Command, not the notice's button (run 116).** The notice comes 5 s after the card (0:12). With it up, tap **Command** in the tab bar at about 0:13.5: the notice closes for good, and Command opens at its top with the queue's line and strip in view (383 to 619 px of 844, the tab bar at 782); R02 is still at 10th at 0:14, and the strip has moved it to 2nd by 0:15. Tapped before the notice comes, Command is open when the report arrives, and the notice rises over the strip: start again. Hold the strip to 0:21, then scroll down slowly to Willow Street's row (R04, the fourth row) and hold it at the frame's top to 0:30. **See it in the queue** would open on that row instead, skipping the strip: run 113's order (the cold path, in *The demo's timing*).
- **On a real phone (best; Rick's B).**
  - Open the demo build in the phone's browser: the Cloudflare demo, once **H** is deployed.
  - Record with the phone's own screen recording.
  - Since run 115 the first screen leads with the before and after line at any height, with no phone hint (P1). No real phone has been checked yet (B).
- **On the Mac.** Use desktop Chrome's device toolbar at 390 × 844 with an iPhone user agent, on the same demo build. The demo reads the user agent, so the page takes the phone's path: no built-in model, and the question first.
- **Pacing (run 116).** Tap **Assess an example** at 0:03 and **Send photo once** at 0:05; the card comes at 0:07, the notice at 0:12; tap **Command** at about 0:13.5; start the scroll to Willow Street at 0:21. Run 116's three timed runs took this path (*The demo's timing*).
- **In the film.** Show the phone full height in the centre of the 16:9 frame, with the caption beside it. Add the *Demo mode · scripted AI* tag top right, as the recorder does.
- **Still frames.** `v105/phonefilm.mjs` in the build session's scratchpad (`PICS=<dir>`) takes the question, the card and the queue as stills at 390 × 844, × 3, from a demo build, and `v107/phone7.mjs` takes the whole opening, with six frames of the band as it plays: enough for a cut made of stills, not a film. Run 113's `v113/cold113.mjs` (`KIND=phone PATH_=arrival`) takes run 113's opening at 0, 5, 10, 20 and 30 s, and `v113/strip113.mjs` adds the strip after the row. Run 116's `v116/open116.mjs` (`KIND=phone YES=2000 CMD=13500 WILLOW=21000`, frames at the `AT` list) takes this table's opening, 19 frames from 0 to 30 s; `v116/shotlist.html` has one per beat, light and dark.

### Keep it true (every take)
- **Gemini Nano runs only in desktop Chrome** (a laptop or a Windows tablet). P1–P5 and row 11 show what a phone does instead: it asks first (P2), or saves and waits (row 11), and the team ranks the volunteer's own call. Never film an on-device result on a phone.
- **The level and the order are Lantern's ranking, not a model's.** Say *Lantern ranks it*, never that a model ranks.
- **The phone opening never says live Gemini.** P2's question names *Google's Gemini API through Firebase AI Logic*, which is where a yes goes in the deployed app. In the demo the answer is scripted: P2's *Demo mode* line, P3's band, caption and words, and P5's label, caption and words say so.
- **The night is simulated, and says so.** It plays in P3's frame, not narrated. The band says *(scripted)* and *Simulated from the demo's scripted reports.* Never call it field data or a forecast: it is the demo's own fictional reports in a seeded order (`docs/SOURCES.md`, part 6), where first come, first served leaves that report 79th of 80 and Lantern lists all 40 Critical first (the laptop's tour line says both). *1st* is seed 1's place; over other seeds the same report is 1st, 11th, 21st or 31st, and the film says nothing about it beyond what the band says.
- **Two yeses, never merged (run 113).** P2's yes is the film's volunteer's, for Maria's photo, and P3 is its result. Willow Street's English followed its own volunteer's yes on another team's phone, never filmed: the notice (up for about 1.5 s in P4) and its row's label (P5) say *after the volunteer’s yes*, and P5's caption and words say *that volunteer's*. No cut, caption or word may make P2's yes seem to bring Willow Street's English.
- **In a demo take, every close up of an AI result keeps its label and time in frame.** That means *Scripted AI* and *(scripted)* on:
  - P3's band;
  - P5's label, *(scripted, in place of Gemini)*, and the notice's *(scripted here)* in P4;
  - row 1(b)'s read line under the note;
  - the card's band (row 3);
  - the second band (row 6);
  - the report's band;
  - the drill's strip;
  - the log.

  On the phone, P2's *Demo mode* line stays in frame too. The *Demo mode · scripted AI* corner tag stays on every frame: the recorder adds it, and a take made by hand adds it in the editor. The voice-over uses the *Demo:* words.
- **No line says *always*.** The trapped default is Rick's to keep or veto, and no caption or voice-over states it.
  - Since run 115 no frame shows it: P1's first screen no longer carries the phone hint.
  - P3's band names *Person trapped* in its reason, and P4's frame shows Oak Avenue's row, R01 (its note says *an older man is stuck there*; its *Person trapped* tag sits under the tab bar and passes in P5's scroll): both are the score's own parts, not the default, and no word repeats them.
  - **The opening doesn't rest on G (run 116).** Maria's danger is oxygen that needs power and gas by the meter, so the volunteer doesn't go in. No one in P1–P5's words or captions is trapped, and none says *trapped*. Her place, 2nd, comes from her own needs, with no one trapped at Elm Street.
  - If Rick vetoes G, check the README's before and after screenshot: run 105's first screen predates run 115's and may carry the hint.
- **No shot depends on that default.** Lantern's score puts Critical at 9 (`src/data/stats.ts`).
  - **Elm Street** scores 13: *Major* 4, power-dependent medical 5, gas 3, water 1. It ties Garden Court Apartments (13), and the list puts the newer report first on a tie (`byUrgency`). So *2nd of 10* in P3 and row 3 is that tie broken by time. Once the second opinion adds shelter (row 6), it scores 15 and is second outright.
  - **Willow Street** (P4's notice, R04 in P5) scores 11: *Major* 4, medical 5, standing water 1, pets 0.5, mold 0.5. No one is trapped there, so its place needs no default.
  - **Oak Avenue** (R01 in P4 and row 7) scores 18: *Destroyed* 5, trapped 7, collapse 3, gas 3.
  - **Row 11's call** (*Major* + *Person trapped*) would score 11 once it syncs, Critical by score; the film doesn't show where it ranks.
  - **The night (in P3's frame)** has one report with someone trapped, Oak Avenue, at 18 without that default; its Critical set and Lantern's order are the same without it, so the band's *1st* holds (`tests/unit/night.test.ts`). Its reason names *Person trapped* because that need weighs most (7), not because of the default.

  All of these stay Critical whatever Rick decides on **G**.

## The film in place

`docs/video/lantern-walkthrough.mp4` (1:26) is run 78's take of the rescue cut (`video/story.ts`, `RESCUE`). It films the demo build, with captions only, and was committed in 2ae8607 on Nov 24.
- **Chapters:**
  - 0:00 *Who to reach first: a rescue with no signal*
  - 0:32 *To the cloud, de-identified: the situation report*
  - 0:54 *The hybrid split, and why*
- **What it shows, in order:**
  1. James's typed note at Hawthorn Drive, with no signal (the tree-on-roof drawing);
  2. the card, Critical;
  3. the queue with it first;
  4. the payload's de-identified line;
  5. the cloud's situation report;
  6. the drill;
  7. the request log;
  8. the glance card;
  9. the end card.

  *Demo mode · scripted AI* is on every frame.
- **What it doesn't have:**
  - this script's opening (since run 116, on a phone: Maria's danger, the cloud's read after a yes, the queue's move from 10th to 2nd, and Willow Street's Spanish note with its English);
  - the cloud second opinion after a yes;
  - the phone;
  - Remote Config;
  - the app's look since run 83 (*Scripted AI* labels, *(scripted)* times, run 93's bands).

  A new take of the rescue cut on today's demo build would likely also show run 113's notice from row 4's *Back online* until it is closed or the take changes view; not run (*The notice in the laptop take*).

- **History:** that take's measured timing and its shot table, cue by cue, are in git history (`git show a1867d2:VIDEO_SCRIPT.md`).
- **Run 82's take:** `lantern-rescue-run82.mp4` in Rick's folder is the same cut with a newer opening, waiting on Rick's yes (**K**).

## Two ways to make it

- **A. Record it automatically (recommended, about 45 minutes, mostly waiting).** One command drives Lantern in your own Chrome, with real Gemini Nano and real Firebase. It types, clicks, goes offline and back, and films the screen. It adds captions, a cursor and title cards, plus an optional macOS voice-over. It writes a finished MP4, YouTube subtitles (`.srt`) and chapters. It films the rescue cut, the film in place (with `LANTERN_CUT=long`, the long cut); this file's script needs recorder work first. See the next section.
- **B. Record it yourself** with the script above (about 1 hour with editing). A demo take made this way adds the *Demo mode · scripted AI* tag, top right, in the editor, as the recorder does. You can also take A's captioned MP4 and record your own voice over it in iMovie: the `.srt` file is your script, with timings.

To see what A produces before setting anything up, open `docs/video/lantern-walkthrough.mp4` (1:26): the same recorder filming the rescue cut of the demo build (simulated AI, captions only), run 78's take, committed on Nov 24 (2ae8607, in place of run 77's 88bdf0a) under Rick's OK for the redesign's pictures and film. The same film is `lantern-rescue-run78.mp4` in Rick's project folder, with its `.srt` and chapters. It is a ready film if the rules accept the demo build; a take on real Gemini Nano (A, below) is the stronger one.

## A. Record it automatically

First set up the code, the Firebase project and `.env.local` with a fixed App Check debug token (README → Run it locally). Then, in Terminal on the Mac:

```bash
brew install ffmpeg                         # once (no `brew`? install Homebrew from https://brew.sh first)
cd ~/lantern
npm run build && npm run preview            # production build with your .env.local → http://localhost:4173 (leave it running)
```

1. In a **second Terminal tab**, start a separate Chrome for recording. Chrome only allows remote control of a profile of its own, so this uses a new one:
   ```bash
   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9222 --user-data-dir="$HOME/lantern-video-chrome" --window-size=1400,900 http://localhost:4173
   ```
2. Check `chrome://version` in that window: Chrome 148 or later needs no flags, so skip to step 3. *(On an older Chrome only: open `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input` → **Enabled**, quit that window with ⌘Q, and run the command in step 1 again.)*
3. In Lantern, go to **Hybrid AI → Enable on-device AI** and wait for **Gemini Nano ready**. This new profile downloads the model again, which takes about 10–30 minutes. You only do this once.
4. If you rebuilt Lantern since step 1, reload Lantern's tab in that Chrome once and wait about 10 seconds, then close the tab (⌘W) and open http://localhost:4173 in a new window (⌘N). The first open after a rebuild still shows the old version while it fetches the new one, and a reload keeps it; the new one shows once no Lantern tab is open.
5. In a **third Terminal tab**, record:
   ```bash
   cd ~/lantern
   LANTERN_VOICE=say:Samantha npm run video:live     # or leave out LANTERN_VOICE for captions only
   ```
   Keep the Chrome window **in front and uncovered** and don't touch it until Terminal prints the take's last lines (about 3 minutes; rescue takes on the build box ran 2.4–2.7, long ones 4.8–6.3). Chrome stops drawing a hidden window, and the video would freeze. First it makes a fresh incident with 3 homes (not filmed), then it films the walkthrough.
6. Watch `docs/video/lantern-live.mp4`. If you like it, upload it to YouTube as **Public**. If the take has a voice-over (`LANTERN_VOICE`), add `docs/video/lantern-live.srt` under **Subtitles** (with captions only, skip it: they are on the picture, and YouTube's subtitles would sit over them), and paste `docs/video/lantern-live.chapters.txt` into the description. These files are git-ignored, so they never land in the repo by accident. Either way, paste the last lines the recorder printed (*Notes on this take*, the *frames* line, the length and the last line, *Take: …*) into a bug report: they say when the rescue's Critical row came on screen (*Rescue: its critical row was on screen at 0:24 on the recorder's clock*; the film can show it 1–3 s later, and the mark is 0:30 in the film; a late one comes with *Cut for 0:30* below, and means record again only if the row is still after 0:30 on the clock with the cut), and, in the long cut, whether it skipped or cut the team laptop scene, and why. The last line says whether a scene should be recorded again (*Take: record again*) or the recorder found nothing to redo (*Take: nothing to redo found*; it checks that each result came, not what it says, so watch it anyway, first at any time it names where the picture stopped), and the notes marked **[record again]** say which scene the film shows differently from its caption, for example an assessment Gemini Nano answered off script. The take never stops for that: it notes it and films the rest.

   **If the take prints *Cut for 0:30*, run the `ffmpeg` line under it before uploading (or cut the stretches it lists in any editor, the later one first), then upload `lantern-live.cut.mp4` (with `lantern-live.cut.srt` only if it has a voice-over, as in step 6) and paste `lantern-live.cut.chapters.txt` instead.** It prints that when the rescue's row came after 0:27 on the recorder's clock, with where the row lands on the clock after the cut (the film never shows it sooner, so if that is still after 0:30 the last line says record again; between 0:27 and 0:30, check the row in the cut film), and lists only stretches before the row where nothing is said and the picture barely changes: mostly the waits for Gemini Nano (its spinner and seconds counter barely move; the counter, and the result's *On-device · 8.0 s*, keep the real time, so the wait isn't hidden). The last words of the note being typed, or the pointer moving to the next button, barely change the picture too, so they can fall inside a cut and jump (seen once, at 15 s a call: the note jumps to its last words). Measured on the build box with the model slowed to 8 s a call: the take ran 1:27 with the row at 0:38 on its clock; the printed command cut 11.7 s, and the row came at **0:27.3** in the cut film (1:15), every voice-over line its full length, the result's zoom kept, the last line *nothing to redo found*. Slowed to 15 s a call, the take ran 1:47 with the row at 0:54 on its clock; the command cut 29.6 s and the row came at **0:26.9** in the cut film (1:18). A slower model lengthens only the waits, and those are what the cut takes out. Without the printout, by eye: cut the stretches before the row where the screen sits on *Reading note on-device…* or *Assessing on-device…* and nothing is said (in a long wait, the line about the first request and the **Save for later** button appear mid-wait: cut through them), keeping a quarter second at each end. Cut before uploading if you can: YouTube Studio's **Editor → Trim & cut** can also take out a middle stretch (Google's help page *Trim your videos*, seen here only through search results), but what it does to subtitles already added couldn't be checked from here, so there, trim first and add the `.cut.srt` (with a voice-over) after the trim has finished processing.

**Options:**
- `LANTERN_VOICE="say:Ava (Premium)"`: better voices are free under System Settings → Accessibility → Spoken Content → System voice → Manage Voices. `say -v '?'` lists the installed ones. `LANTERN_VOICE_RATE=170` slows the voice down.
- `LANTERN_URL=https://<project-id>.web.app` films the hosted app instead of localhost. Then App Check uses reCAPTCHA rather than the debug token.
- `LANTERN_CUT=long` films the long cut (summary at the end) instead of the rescue. The rest of this item is about the long cut.
- Words and pacing live in `video/story.ts` (`RESCUE` for the rescue cut, `LINES` for the long one). Each caption stays up for as long as its voice-over runs. The recorder warns if the rescue cut passes 1:30, and the long cut 2:58. In the slowed takes on the build box, all the extra time was the on-device calls, so try **Hybrid AI → Diagnostics → Run the on-device check** once to warm Gemini Nano up (untested against a real slow model), then record again. If the next take runs over too, keep the shorter one (anything under 3:00 can be submitted, since only the first 3 minutes are judged) and paste both takes' last lines into a bug report. Long-cut takes here, with a simulated Gemini Nano (0.9 s an assessment) and the Nov 19 opening, ran 2:16–2:19 captions only and 2:17–2:20 with a test voice-over, the result on screen at about 0:28–0:30; with the simulated model slowed to 8 s a call, 2:42 and 0:41. The photo question after *Back online* (run 35: **Get a cloud second opinion**, *Send this photo to the cloud?*, **Keep on device**) adds about 3 s with a voice-over and 4–5 s captions only (a harness take ran 2:30, 2:25 before it); slowed to 8 s a call, a take ran 2:37 (2:38 before, when the routes line was longer), with insert 8b skipped in both. The recorder presses for the question only while **Routing right now** says *Ask first* for a second opinion, once back online (with `cloud_photo_policy` at `allow` or after *Allow for this session* the press would send the photo without asking; under `never` nothing asks), and says so under *Notes on this take* when it leaves it out. Real Gemini Nano is slower, most of all on its first run after Chrome starts. To stay under 3:00 on its own, the recorder plays insert 8b only if a full 12 s wait for its result still fits (`LANTERN_TEAM_WAIT=8` makes it 8 s), and cancels it if the result takes longer; either way it says so under *Notes on this take* at the end. Each YouTube chapter also lasts 10 s at least (YouTube's minimum; a list that breaks it may show no chapters): the recorder holds a scene a moment longer when it needs to, and leaves a chapter out of `.chapters.txt` if one still runs short. If you see the warning, record again with the model warmed up (assess one home by hand first). If it still warns, paste the output into a bug report, which can shorten a scene.

**If it stops:**
- *Could not attach to Chrome*: the window from step 1 isn't running, or it was started without `--remote-debugging-port=9222`.
- *The device pill says "…", not "On-device AI ready"*: do step 3 in that window.
- *Page errors during the walkthrough*: paste the output into a bug report.
- *this screen's scale: 1* at the start (and a note at the end): the Chrome window is on a screen that isn't Retina, so the film is 1024×576 enlarged to 1080p, easy to read in a small player but a little soft full screen. A Retina screen gives sharp frames. To try on this screen: quit the recording Chrome (⌘Q), add `--force-device-scale-factor=2` to step 1's command, and record again; the line says 2 if it took. Either way, the take is usable.
- *Notes on this take* says *A newer build of Lantern is waiting in this Chrome*: the take filmed the build from before your last one. It doesn't stop for this, since the two may look the same; if your last build changed anything on screen, do step 4 and record again.
- *Notes on this take* says *The picture stopped for … s at m:ss* (the last line names those times too): Chrome drew slowly there, or its window was covered (step 5), and until it caught up the picture trailed the voice by about that long or more. Watch those moments. If the voice runs ahead of the picture, keep the window in front, close other apps and record again.
- Any other stop: the last lines say where it stopped (*The take stopped in the "…" scene, m:ss into the film*) and what it noted until then. Paste them into a bug report.

## Before you record (one-time setup, about 20 minutes)

1. Deploy the app (see the README's Deploy section) and open the **Hosting URL** in desktop Chrome 148 or later, not localhost. No flags are needed. The **Quick tour** opens on the first visit: close it with **×** before you record. **Quick tour** in the footer brings it back. (The automatic recorder in A starts with it closed.)
2. In Lantern, go to **Hybrid AI → Enable on-device AI** and wait for **Gemini Nano ready**. The download can take a while, so do it the day before.
3. Click the incident name and choose **New incident**: `Riverside flood — Nov 14`. Assess **4 homes** beforehand so the Command view has data. Use the notes from the table at the bottom, with GPS on and a sample photo or your own. Then open **Command → Add practice reports**: 9 fictional reports from two other teams fill the queue (they stay marked *Sample* and are never uploaded). The automatic recorder does this step itself. For this script's laptop rows, skip the 4 homes and add only the practice reports (see the note above the table at the bottom). The phone rows (P1–P5, row 11) are filmed on the demo build, which holds its 9 fictional reports already.
4. *(Long cut only.)* **Coordinator window.** Open a second window as a *different Chrome profile* (or a Guest window) at the share link. Click the incident name and copy the link. Because this window is a different profile, reports appear in it only after the field window really syncs. The rescue cut stays in one window: Command there shows the same queue, and the payload preview opens at James's line only in the window that assessed it.
5. Recording: 1920×1080 with the browser zoom at 175% (about the 1024-pixel-wide page the automatic recorder films, so the badges read in a small YouTube player), bookmarks bar hidden, notifications off, cursor highlight on. Record the screen and voice separately if that helps. Keep each shot short.
6. The rescue cut's photo is the **Tree on roof (drawing)** sample: type the note first, then tap it, so it keeps your note and fills *27 Hawthorn Drive*. (The long cut's is **Flooded home (drawing)**, or a real photo.)
7. *(Long cut only.)* In the **Firebase console**, keep a tab open on **Remote Config** showing `cloud_photo_policy`.

## The long cut (`LANTERN_CUT=long`, 2:16–2:35 in takes here)

The full tour, as before Nov 19:
1. the title card;
2. the flood note (Maria's oxygen concentrator);
3. Spanish;
4. the routes and the ledger;
5. the photo question, answered **Keep on device**;
6. the queue, the payload and the situation report;
7. the briefing and ICS 213;
8. the team laptop;
9. Remote Config;
10. the glance card.

Pre-seed it with Oak Avenue's note instead of Elm Street's (the table below). Its shot table is in git history (`git show a1867d2:VIDEO_SCRIPT.md`). For a judge, this file's script replaces it: rows 11–14 carry its phone, routes, ledger and Remote Config.

## Notes to pre-seed the incident (step 3)

**For the script above, pre-seed nothing from this table.** Add only the practice reports (**Command → Add practice reports**), which bring Oak Avenue. Row 1 assesses Elm Street on camera, so it arrives after 9 others and ranks R02, behind Oak Avenue (row 7). The table is for the rescue and long cuts.

| Area | Note | Photo |
| --- | --- | --- |
| Elm Street *(rescue cut)* | Water about 2 ft in the living room. Maria (78) uses an oxygen concentrator and the power is out. Smell of gas by the meter. | Flooded home (drawing) |
| Oak Avenue *(long cut, instead of Elm Street: the rescue cut types this note itself, at Hawthorn Drive)* | neighbors say James (64) trapped upstairs!! back of house partly collapsed, strong gas smell | Tree on roof (drawing) or your own |
| River Road | Water in the unfinished basement only, about 6 inches. Yard full of debris. | none |
| Birch Lane | Shingles missing on the north side and two broken windows. Family of 4 is fine, staying with neighbors. | Missing shingles (drawing) |
| Maple Court | Large oak fell on the roof, kitchen wall cracked. 3 people inside, one uses a wheelchair. Downed power line in the driveway. | your own, if you have one |

## If something goes wrong while recording

- **"On-device model not downloaded yet"**: go to Hybrid AI → Enable on-device AI and wait for *Gemini Nano ready* before recording.
- **Turning Wi-Fi off is awkward on camera**: use **Hybrid AI → Simulate offline**. It stops Firestore sync and routes as if offline. Say "simulating airplane mode" in the voice-over to stay honest.
- **The cloud call fails with an App Check error**: the Hosting domain must be on the reCAPTCHA key's domain list, and the App Check app must be registered (README → Run it locally).
- **The first on-device assessment is slow**: the first Gemini Nano request after Chrome starts loads the model into memory. Do one warm-up assessment after opening Chrome, before you start recording. (On camera, the panel under *Assess damage* says what is happening, so a slow take is still honest.)
- **A cloud step says "The cloud AI is busy"**: that is a 429 from the Gemini API free tier. Wait for the countdown or press **Try now**. Hybrid AI → *Diagnostics* shows the details.
- **Gemini Nano gives a different level than the script**: that's fine. Say what it says, and use *Correct level* to show the human-in-the-loop step.
- **The Remote Config change doesn't show up within about 15 s**: the live update uses the Remote Config real-time API (`firebaseremoteconfigrealtime.googleapis.com`). Check that it's enabled for the project in Google Cloud → APIs & Services. A page reload refetches at most every 10 minutes. If the update still won't come through, record row 14 over the Routing policy card without the console part.
