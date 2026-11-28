# Sources

Every real-world figure and quote in Lantern's write-ups comes from the four pages in **part 1**. That covers README, SUBMISSION, VIDEO_SCRIPT and the demo's first screen. The only other numbers are the demo's own counts and timings, from fictional reports and a scripted read; **part 5** says what each one is, and none is a field result. **Part 2** lists pages that web searches returned on Nov 25, 2026 but that couldn't be opened from the build box; nothing from them is cited anywhere. **Part 3** says what the research asked, and what is still missing.

## 1. Read, and cited

The build box's network proxy refuses these hosts. On Nov 23, 2026, the reader of the build's directives opened each page and quoted it, and the write-ups say only what those quotes say.

| Title | Publisher | Year | URL |
| --- | --- | --- | --- |
| Communications Status Report for Areas Impacted by Hurricane Helene (October 1, 2024, as of 9:00 a.m. EDT) | Federal Communications Commission (FCC) | 2024 | <https://docs.fcc.gov/public/attachments/DOC-406055A1.pdf> |
| 44 CFR § 206.33, Preliminary damage assessment | U.S. Code of Federal Regulations (via Cornell Law School's Legal Information Institute) | current text, read 2026 | <https://www.law.cornell.edu/cfr/text/44/206.33> |
| Preliminary Damage Assessment Pocket Guide | FEMA | 2025 (July) | <https://www.fema.gov/sites/default/files/documents/fema_rd_pda-pocket-guide_07012025.pdf> |
| Lowcountry CERT Standard Operations Guide (Charleston, Dorchester and Berkeley counties; updated 04/30/2013) | Charleston County Emergency Management (host) | 2013 | <https://alert.charlestoncounty.org/departments/emergency-management/files/CERT-SOG.pdf> |

What each page says, as read:

1. **FCC, Helene.** In the areas of North Carolina impacted by Helene, 48.7% of cell sites were out (down from 54.0%). Its North Carolina table totals 1,452 cell sites served and 707 out (48.69%).
   - **Used in:**
     - README: the first beat (*Who is in trouble*, run 117) and *The problem*.
     - SUBMISSION: the pitch and About's first beat (*Who is in trouble*, run 117). *Inspiration* points up to it.
     - VIDEO_SCRIPT: row 1's caption and row 16's end card.
     - The demo build's first screen, under *Assess with no signal*.
   - **Limit:** this is one storm in one state on one day. It does not measure how often networks fail after disasters.
2. **44 CFR § 206.33.** *"Information collected is used by the State as a basis for the Governor's request"*. Its paragraph (d) lets the assessment be waived in some cases, so it is not always required.
   - **Used in:** README *The problem*, SUBMISSION *Inspiration*.
   - **Limit:** it says what the information is for, not how long an assessment takes.
3. **FEMA PDA Pocket Guide.** *"FEMA has established four categories of damage that an impacted home may fall within: affected, minor, major, or destroyed."* And: *"inaccessible residences are those in which damage to the home cannot be visually validated because of disaster-related loss of access."*
   - **Used in:** README, SUBMISSION and the app's damage levels. Lantern's own *Inaccessible* status is marked as Lantern's, not FEMA's.
4. **Lowcountry CERT guide, item 9.** *"Upon receiving instructions from the designated point of contact for Law Enforcement or Fire-Rescue Department, the CERT will survey the neighborhood or other designated area for damage, fires, gas-leaks, medical emergencies, etc."*
   - **Used in:** README *The problem*, SUBMISSION *Inspiration*.
   - **Limit:** it does not say what forms or tools the survey uses.

## 2. Found by search on Nov 25, 2026, not opened: nothing from these is cited

None of these pages was read. For each one, the build box's proxy refused its host, or the same site's other hostname (with or without *www*). Not every URL here was tried itself: the bare fema.gov and redcross.org ones, the 2017 docs.fcc.gov reports and Kentucky's guide weren't, and nothing was retried after a 403.
- **No figures here.** A search engine's summary named figures for several of them. Those figures aren't repeated here, because a summary is not the page.
- **Year:** where the page wasn't read, the year is taken from its URL or file name, and the table says so.

| Question it may answer | Title, as the search gave it | Publisher | Year | URL |
| --- | --- | --- | --- | --- |
| How long a PDA takes | Declaration Process Timelines | FEMA | not shown | <https://www.fema.gov/sites/default/files/documents/declaration-process-timelines.pdf> |
| How long a PDA takes, and what delays it | National Advisory Council, Preliminary Damage Assessment Advisory Panel, Final Report | FEMA | 2024 (December, from the file name) | <https://fema.gov/sites/default/files/documents/fema_nac_pdaap-final-report_122024.pdf> |
| How a PDA is run | Preliminary Damage Assessment Guide | FEMA | 2025 (July, from the file name) | <https://www.fema.gov/sites/default/files/documents/fema_rd_pda-guide_07012025.pdf> |
| How long a PDA takes, in one state | Damage assessment (a state guidance document) | Washington Military Department, Emergency Management Division | not shown | <https://mil.wa.gov/asset/5bac041b36536> |
| How long a PDA takes, in one state | Damage Assessment | Colorado Division of Homeland Security and Emergency Management | not shown | <https://mars.colorado.gov/recovery/disaster-information-hub/presidential-disaster-declaration-process/damage-assessment> |
| How a PDA is run, in one state | Preliminary Damage Assessment (PDA) Guide | Kentucky Emergency Management | not shown | <https://kyem.ky.gov/recovery/Documents/Preliminary%20Damage%20Assessment%20(PDA)%20Guide.pdf> |
| How long a PDA takes | Preliminary Damage Assessments for Major Disasters: Overview, Analysis… (R44977) | Congressional Research Service | not shown | <https://www.congress.gov/crs_external_products/R/PDF/R44977/R44977.4.pdf> |
| How volunteer damage assessment works | Born of necessity: new American Red Cross program speeds assessm… (title cut off in the search) | American Red Cross | not shown | <https://www.redcross.org/local/florida/north-central-florida/about-us/news-and-events/news/born-of-necessity--new-american-red-cross-program-speeds-assessm.html> |
| How volunteer damage assessment works | Disaster assessment critical part of disaster relief operations | American Red Cross | 2022 (from the URL) | <https://redcross.org/about-us/news-and-events/news/2022/disaster-assessment-critical-part-of-disaster-relief-operations.html> |
| What forms CERT volunteers use | IS-315.a, Using Forms to Communicate with Responders/Emergency Management | FEMA Emergency Management Institute | not shown | <https://emilms.fema.gov/is_0315a/groups/77.html> |
| How CERT triage works | CERT Basic Training, Unit 4: Disaster Medical Operations, Part 2 (FEMA's curriculum, a city's copy; no FEMA-hosted copy came up) | City of Berkeley | not shown | <https://berkeleyca.gov/sites/default/files/documents/CERT%20Basic%20Training%20Unit%204%20-%20Disaster%20Medical%20Operations%20Part%202.pdf> |
| How often networks fail after disasters | GAO-21-297 | U.S. Government Accountability Office | 2021 (from the report number) | <https://www.gao.gov/assets/gao-21-297.pdf> |
| How often networks fail after disasters | Communications status reports from 2017 (DOC-347091A1, DOC-347244A1, DOC-347352A1; which covers which storm and date is unread) | FCC | 2017 (from the release path) | <https://docs.fcc.gov/public/attachments/DOC-347091A1.pdf>, <https://transition.fcc.gov/Daily_Releases/Daily_Business/2017/db1016/DOC-347244A1.pdf>, <https://docs.fcc.gov/public/attachments/DOC-347352A1.pdf> |
| Who is hurt when help is slow to reach them (run 111) | Mortality in Puerto Rico after Hurricane Maria (the search gave Harvard's repository copy of the paper) | New England Journal of Medicine; the copy is Harvard's DASH repository | not shown | <https://dash.harvard.edu/bitstream/1/37309252/1/nejmsa1803972.pdf> |
| How many people at home depend on powered medical equipment (run 111) | • What is the emPOWER program? | U.S. Department of Health and Human Services, emPOWER Program | not shown | <https://empowerprogram.hhs.gov/faqs.html> |
| Helene's toll, the storm in the FCC figure (run 111) | AL092024 Helene (the National Hurricane Center's Tropical Cyclone Report) | NOAA, National Hurricane Center | not shown | <https://www.nhc.noaa.gov/data/tcr/AL092024_Helene.pdf> |
| How calls for help pile up faster than people can answer them (run 111) | could problems calling 911 during harvey happen again today (from the URL; no title shown) | KHOU, a Houston TV station | not shown | <https://www.khou.com/article/news/investigations/could-problems-calling-911-during-harvey-happen-again-today/285-589328501> |

## 3. The three questions, as far as the read pages go

- **How long a preliminary damage assessment takes: no figure was read.**
  - 44 CFR § 206.33 says what the information is for, not how long it takes.
  - The write-ups give no day count. The "before" in their before and after is *a wait*, with no number of days. Since run 103 the demo's version adds *10th in line*: a place in the demo's own queue of fictional reports, not a wait (part 5).
  - FEMA's own pages in part 2 are the place to look.
- **How often connectivity is lost after a disaster: no rate was read.**
  - The one read figure is Helene in North Carolina on Oct 1, 2024, and the write-ups present it as that: one storm, one date.
  - The searches found no peer-reviewed study of outage rates after disasters; the search summary said so itself.
- **How volunteer and CERT triage works today: one read page.**
  - The Lowcountry guide has CERT teams survey for damage, fires, gas leaks and medical emergencies on instruction from law enforcement or fire-rescue.
  - Nothing read says what forms or tools volunteers use now. So *a clipboard* in the write-ups' before and after is Lantern's scenario, not a claim from a source.
  - CERT's medical triage (FEMA's CERT Basic Training) came up only in city copies, which weren't opened.

- **How long people wait for help after a disaster, and who is hurt by the wait: no figure was read (run 111).**
  - Every page the searches gave was refused (part 4), so the write-ups still open on the FCC line.

## 4. Hosts the build box's proxy refused

- **Nov 23, 2026** (the four pages in part 1): docs.fcc.gov, www.law.cornell.edu, www.fema.gov, alert.charlestoncounty.org.
- **Nov 25, 2026:**
  - **FEMA:** www.fema.gov, emilms.fema.gov.
  - **Red Cross:** www.redcross.org.
  - **Federal:** www.gao.gov, files.gao.gov, www.congress.gov, transition.fcc.gov.
  - **State and local:** mars.colorado.gov, mil.wa.gov, kyem.ky.gov, dotd.la.gov, berkeleyca.gov.
  - **Other:** faculty.nps.edu.

- **Nov 25, 2026 (run 111),** looking for a figure on delays in reaching people after a disaster (16 hosts, every URL from a web search, each tried once):
  - **Federal:** empowerprogram.hhs.gov, asprtracie.hhs.gov, www.cdc.gov, stacks.cdc.gov, pmc.ncbi.nlm.nih.gov, www.nhc.noaa.gov.
  - **Universities and academies:** dash.harvard.edu, fxb.harvard.edu, www.nationalacademies.org.
  - **State:** portal.ct.gov.
  - **Public health and research groups:** www.astho.org, ghdx.healthdata.org, www.preventionweb.net.
  - **Science news:** www.eurekalert.org, sciencedaily.com.
  - **News:** www.khou.com.

A 403 from the proxy is a policy refusal, so these were not retried.

## 5. The demo's own numbers (run 103): Lantern's, not sources

These come from the demo build: fictional reports and a scripted AI, measured on the build box. The write-ups label each one as the demo's.
- **Used in:**
  - the demo's first screen (the tour's lead on a wide screen; on a phone, two shorter lines leading step 1 since run 115 (over its button from run 104), with the full text in the Field view's hero under the form) and the example's card;
  - README's and About's second and third beats (run 117: the scripted read times, then *What changes*);
  - SUBMISSION's pitch;
  - VIDEO_SCRIPT's *The moment*, *The demo's timing*, the phone opening's P1, P3 and P4, and row 3.

| Number | What it is | How it was found |
| --- | --- | --- |
| *10th in line, behind 9 others* | The demo's incident holds 9 ranked fictional reports from two fictional teams before the example, so hers is the 10th to arrive. *In line* means arrival order: Lantern's scenario for a paper process, not a sourced claim. | `BeforeAfter` and the phone's two-line `BeforeAfterLine` (`src/ui/beforeAfter.tsx`) count the ranked reports that aren't this volunteer's own. |
| *Lantern ranks it 2nd of 10* | Her place in the queue after the scripted read on the laptop: 13 points (Power-dependent medical + Major damage + Gas leak), behind Oak Avenue (18). Garden Court also has 13, and the tie goes to the newer report, hers. After the cloud second opinion adds *Needs shelter* she has 15, 2nd outright. | `queueAt` and `byUrgency` (`src/data/stats.ts`); pinned by the demo suite (`e2e/demo/demo.spec.ts`). |
| *1.9 s after the tap, 2.2 s after the page opened* | Median of 5 runs from a cold load to the ranked card. | 1440 × 900, a desktop Chrome user agent, headless Chromium 141 on the build box, no network or CPU throttle. The scratchpad script is `v101/cold.mjs`, run on the build of 1be8e00, the code pub103 ships (1.89 s and 2.23 s; f3ae59b's build gave 1.95 s and 2.30 s). |
| *118 ms* to the photo question, *1.84 s* from the yes to the card (run 105) | The phone opening's timing in VIDEO_SCRIPT: from the tap on **Assess an example** to the question, then from **Send photo once** to the ranked card (the scripted 1.8 s cloud read). Median of 5 runs. | 390 × 844, an iPhone user agent, headless Chromium 141 on the build box, served locally with no network or CPU throttle, on the build of 837ae90 (the code the phone page v120 ships). The scratchpad script is `v105/phonefilm.mjs`. Not a phone's time over a real network. |
| *1.3 s (scripted)*, *1.8 s (scripted)* | The demo's simulated read times for the example: the laptop's read, then the cloud's. | `src/demo/demoEngine.ts`: a base for the task and the photo count, plus a jitter fixed by the note's text, so the example reads the same each time. |

**Limits:**
- These are not field results.
- No real Gemini Nano or cloud Gemini read has been timed.
- No read page gives a real-world wait to compare them with (part 3).


## 6. One bad night (run 106): simulated from the demo's scripted reports

Not field data. Every report in it is fiction: the demo's own fictional reports, read by its scripted AI. It shows how far down first come, first served leaves the most urgent reports, beside Lantern's list, on the demo's own mix of reports.
- **Used in:**
  - on a phone or tablet at 640 px wide and under (run 107), a band over the demo's first card, open: the reports arriving, the scripted triage reading each one (a bar's height is its score), the move to Lantern's list, and the Critical report that arrived 79th marked, with the ranking's reason for it on one line;
  - elsewhere, the demo's quick tour, in its header once the first card is in (a wide screen: beside the title; a desktop browser at phone width: under it), with how it is built behind the summary;
  - README's and About's third beat (*What changes*, run 117);
  - VIDEO_SCRIPT's row P3 (the band plays in its frame, not narrated).

| Figure | What it is |
| --- | --- |
| *first come, first served leaves a Critical report 79th of 80* | In arrival order, the last of the night's 40 Critical reports is the 79th to be reached. |
| *Lantern lists all 40 Critical first* | On Lantern's list (`byUrgency`, the code Command's queue uses), places 1 to 40 are all Critical. This half is true by construction: Critical is Lantern's own top tier, so the replay measures how far down first come, first served leaves them, not whether Lantern's rule is right. |
| *A Critical report arrives 79th of 80. Lantern ranks it 1st:* *Person trapped + Destroyed + Structural collapse* | The phone's band (run 107). The report that arrived 79th is one of Oak Avenue's 5 copies, score 18. Ten reports score 18 (Oak Avenue's 5 and Ridge Road's 5), and a tie goes to the newer report, so the last of them to arrive, this one, is 1st. The reason is the ranking's own: its three heaviest factors (`urgencyFactors`), someone trapped (7), destroyed (5) and structural collapse (3), worded as the card's why line words them. |
| *In the first 10: 4 Critical in arrival order, 10 on Lantern's list* | Shown behind the summary. Over other seeds this number moves a lot (below), so the line leads with the last place instead. |

**How it is built** (`src/demo/night.ts`; every number pinned by `tests/unit/night.test.ts`):
1. **The pool: 16 distinct fictional reports, each once.** These are the reports the demo shows:
   - the two teams' 9 seeded reports;
   - the teammate's report;
   - the north team's 5 in the sample hand-off file;
   - the flooded-home drawing's note (Maria's), read by the demo's scripted AI through the app's own prompt (`triageText`) and parser (`parseTriage`).

   The tree and shingles drawings are left out: their notes are Maple Court's and Birch Lane's, already in the pool.
2. **The night: 5 copies of each, 80 reports.** They arrive one a minute, in an order shuffled by a seeded generator (mulberry32, seed 1, fixed before the first run), so every load and every test gives the same night. Nothing is weighted toward Lantern.
3. **First come, first served** is that arrival order. **Lantern's list** is `byUrgency`: the score, highest first, with a tie going to the newer report. The whole night is on the list at once; no team pace is modelled.
4. **Urgent means Lantern's Critical tier**, a score of 9 or more from the weights the ranking already uses (`src/data/stats.ts`). In the pool, 8 of the 16 are Critical:
   - Oak Avenue, 18 (destroyed, someone trapped, collapse, gas leak);
   - Ridge Road, 18 (destroyed, medical, shelter, collapse, downed lines);
   - Garden Court Apartments, 13 (major, power-dependent medical, shelter, standing water, sewage);
   - Maria's report, 13 (major, power-dependent medical, gas leak, standing water);
   - Cedar Park, 11 (destroyed, chemical, collapse);
   - Willow Street, 11 (major, medical, pets, standing water, mold);
   - Maple Court, 9.5 (major, mobility assistance, downed lines, debris);
   - Ridge Road's second report, 9.5 (major, power-dependent medical, debris).

   So half the night is Critical, as in the demo's own mix. A real night's mix is unknown here: no read page gives one (part 3).
5. **Rick's trapped default changes nothing here.** Only one report in the pool has someone trapped, Oak Avenue, and it scores 18 without the floor that makes a trapped report Critical. With the person trapped taken out altogether, it still scores 11. The test checks that the Critical set and Lantern's order are the same with the floor removed, so the band's *1st* holds without it. The band's reason names *Person trapped* because that need weighs most in the score (7), not because of the floor.

**Not a lucky seed.** Over seeds 1 to 1000 (the same test):
- the last Critical report in arrival order is 72nd to 80th (median 80th), and 79th or later for 748 of the 1000 seeds;
- the Critical reports in arrival order's first 10 range from 0 to 9 (median 5): seed 1's 4 is under the median;
- Lantern's list has all 40 Critical first for every seed;
- the band's report, the last Critical one to arrive, is 1st on Lantern's list for 276 of the 1000 seeds, and otherwise 11th (231), 21st (230) or 31st (263): always first among the reports with its score, because it is the newest of them, behind the Critical reports that score higher. Seed 1's *1st* is the best case, and the band says only what seed 1 gives.

**Limits:**
- It is fiction: the demo's own fictional reports, scripted reads, and a made-up night. It is not field data and predicts no real response.
- It compares two orderings of one list. It says nothing about how fast a team reaches anyone.
- With half the night Critical, some Critical report nearly always arrives near the end (the median over 1000 seeds is the 80th, the very last). So *79th of 80* shows how far down first come, first served can leave a Critical report, not a typical wait. The first 10 say more about a typical night (4 Critical in arrival order for seed 1, median 5 over the seeds; 10 on Lantern's list), and the demo gives them behind the summary.


## 7. The queue's own line (run 108): worked out from the reports in the queue

Not a source and not a simulation. In the hosted app and the demo alike, Command's queue compares two orders of the reports it holds: the order they reached the team (first come, first served) and Lantern's list. When a Critical report of the team's own is further back the first way, one line over the rows says where each order puts it. It is worked out on the device, from the queue on screen, with no AI and no network call, so it works offline and on a phone.
- **Used in:** Command's queue; README's and About's third beat (*What changes*, run 117) and their criterion lists' Design and Impact lines; VIDEO_SCRIPT's rows P4 and 7.
- **On screen, how it is worked out (run 111):** one line under the strip, in the hosted app *First come: the order these reports reached the team. Lantern: needs, hazards and damage added up in code, not by an AI.*, and in the demo *First come: the order the demo's fictional reports reached the team.*, then the same second sentence. It names neither Rick's trapped floor (the rule below) nor the list's tie rule, the newer report first (part 6, step 3).
- **Code:** `firstCome` in `src/data/stats.ts`; the sentence in `src/ui/CommandView.tsx` (`PriorityList`). Pinned by `tests/unit/firstCome.test.ts`, `tests/ui/fifoLine.test.tsx` and the demo suite (`e2e/demo/demo.spec.ts`).

| Line | Where | What it is |
| --- | --- | --- |
| *First come, first served would put R01, a Critical report, 9th. Lantern puts it 1st.* | The demo's Command queue as it opens, on its 9 seeded fictional reports. | Oak Avenue (18 points, and 18 without the trapped floor) was made last of the nine, 14 minutes before the demo opened, so first come, first served puts it 9th; Lantern's list puts it 1st. Nothing in the seed was changed for this line. |

**The rule:**
1. **First come, first served** is the order the ranked reports reached the team: Firestore's server time for the write (`reachedAt`; in the demo, its simulated sync), or, where that isn't known (the demo's seeded reports, a handed-off file), when the report was made. Reports still waiting on this device come after all of those, in the order saved. A report's place counts only the reports strictly before it, so a tie never makes the gap look bigger.
2. **Lantern's place** is the report's row on the queue (`byUrgency`, the R-number the row shows). Only the 25 rows the queue shows are named.
3. **Which report:** the team's own (never a practice report, whose time is when it was added, nor a handed-off one), Critical (9 points or more) without Rick's trapped floor, and in the same place on the list with that floor taken out. Of those, the one Lantern moves up most; on a tie, the one first come, first served puts further back.
4. **Nothing at all** when the queue has fewer than 5 ranked reports, or when no such report moves up (arrival order and Lantern's agree for it).

**Rick's trapped default changes nothing here:** a report Critical only because someone is trapped, or whose place on the list comes from that floor, is never named. The tests check both.

**What the hosted app shows** (its tests drive it with a simulated Gemini Nano; real reads may score differently): the practice reports alone, nothing (they all arrive at once); a Critical report of your own after them, its place each way (the practice reports count, as the queue holds them); your own report before them, nothing.

**Limits:**
- It compares two orderings of the queue on screen. It says nothing about how fast a team reaches anyone, and no team pace is modelled.
- *Reached the team* is when a report synced, not when the door was knocked.
- In the demo the reports are fiction, read by the scripted AI.
- In the hosted app with the practice reports loaded, the named report's first-come place is counted against those fictional reports. A line from real reports alone needs five of a team's own ranked reports, which needs real use.
