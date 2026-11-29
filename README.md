# Lantern: tells disaster teams who to reach first, even with no signal

**Who is in trouble: Maria, 78, on oxygen, with gas by the meter and no signal.** Her power has been out since 6am, and the volunteer at her door smells gas by the meter and doesn't go in. There may be no signal to send that from: after Hurricane Helene, the FCC reported 48.7% of cell sites out in the parts of North Carolina it hit ([FCC status report, Oct 1, 2024](https://docs.fcc.gov/public/attachments/DOC-406055A1.pdf)). Maria is illustrative, the demo's fictional example, like every report here; the volunteer types *Maria (78) on oxygen, smel gas by meter so didnt go in … no power since 6am* ([the problem](#the-problem)).

**What Lantern does, in seconds: Gemini reads the note and the photo through Firebase AI Logic.** On a laptop, Gemini Nano in desktop Chrome reads them on the device, through Firebase AI Logic's hybrid inference: 0 B sent, even with no signal. A phone browser has no on-device model, so by default a phone asks before the photo goes to Gemini in the cloud (the demo's question: *A yes sends 65.8 KB: the photo and the redacted note. A no: 0 B.*). With no yes, or no signal, the report is saved on the phone and waits, and the volunteer can make their own call in two taps, which the team ranks once it syncs. Either way the name and the number become *[person]* and *[phone]* before anything syncs, and the cloud writes the team's situation report from de-identified lines only ([Privacy by design](#privacy-by-design)). **In the demo build the AI is scripted, and the card says so:** *Scripted AI, in place of Gemini Nano via Firebase AI Logic* (in the cloud, *in place of Gemini via Firebase AI Logic*). Its reads take *1.3 s (scripted)* on a laptop and *1.8 s (scripted)* in the cloud; no real model has been timed yet.

**What changes: first come, first served puts her 10th; Lantern puts her 2nd, and says why.** Her card reads **CRITICAL** and *Lantern ranks it 2nd of 10: Power-dependent medical + Major damage + Gas leak*: damage, needs and hazards added up by Lantern's own code ([`urgencyScore`](src/data/stats.ts#L93-L103)), with no AI and no network. Over **Command**'s queue, one line and a strip show the move: *First come, first served would put R02, a Critical report, 10th. Lantern puts it 2nd.* ([`firstCome`](src/data/stats.ts#L151-L166); the hosted app draws the same line from the team's own reports, by [this rule](docs/SOURCES.md#7-the-queues-own-line-run-108-worked-out-from-the-reports-in-the-queue)). In the demo, about 5 s later, another team's report arrives in Spanish, and the coordinator reads its English beside it, returned by the same cloud request that volunteer said yes to (scripted in the demo, not yet run on the real Gemini; the ranking never reads it). On a phone the card opens on *One bad night (scripted)*. Simulated from the demo's scripted reports, not field data, first come, first served leaves a Critical report 79th of 80, and Lantern lists all 40 Critical first ([how it is built](docs/SOURCES.md#6-one-bad-night-run-106-simulated-from-the-demos-scripted-reports)).

### How we use Gemini and Firebase AI Logic, criterion by criterion

- **Technological Implementation:** four AI tasks, each with its own Firebase AI Logic `InferenceMode`, picked per request by a pure router ([`router.ts:31`](src/ai/router.ts#L31-L43), the table below); every result names where it ran, from the SDK's `inferenceSource` ([`firebaseEngine.ts:152`](src/ai/firebaseEngine.ts#L152-L163)); tested on the real SDK with only the model APIs simulated ([`firebaseEngine.test.ts:78`](tests/integration/firebaseEngine.test.ts#L78)). Open **Hybrid AI** → **Request log**, and **Command** → **Drill: lose the signal while it writes**.
- **Quality of the Idea:** where the AI runs is the product. The read a home is ranked from runs on the device; the cloud reads a photo only after a yes (by default) and writes the team's report from de-identified lines ([`redact.ts:85`](src/data/redact.ts#L85), [`stats.ts:349`](src/data/stats.ts#L349)); the ranking is code, not an AI. Open **Command** → **Preview exactly what the model receives**; [How Lantern uses hybrid inference](#how-lantern-uses-hybrid-inference).
- **Design:** one card gives where the read ran, its time and its bytes, the route not taken (dashed), the level and why it ranks ([`FieldView.tsx:898`](src/ui/FieldView.tsx#L898)); the queue's line and strip ([`CommandView.tsx:354`](src/ui/CommandView.tsx#L354-L373)); dark and light, **Español**, 320 px to desktop, axe and a walk of every screen in Spanish ([`e2e/demo/demo.spec.ts`](e2e/demo/demo.spec.ts)). Open **Field** → **Assess an example**.
- **Potential Impact:** a home read with no signal joins the team's list by need once the signal returns, and on a phone the volunteer's own call is ranked while the report waits ([`stats.ts:93`](src/data/stats.ts#L93-L103)); a Spanish note's English is asked of the cloud only, on a send the volunteer said yes to ([`tasks.ts:47`](src/ai/tasks.ts#L47-L48), [`controller.ts:480`](src/app/controller.ts#L480-L481)); **Hand off** gives an ICS 213 and county files. What is sourced, and what is simulated: [docs/SOURCES.md](docs/SOURCES.md). Open **Command**: the line, the strip, the tile *Ranked, no cloud AI*, and **Hand off**.

**Where Firebase AI Logic and Gemini do the work, and where no AI does:**

| Step | Model (Firebase AI Logic hybrid inference) | Where it runs | Code |
| --- | --- | --- | --- |
| Read the photo and the note at the door, on a laptop | Gemini Nano | On the device, in desktop Chrome, 0 B sent, even with no signal: `ONLY_ON_DEVICE`, or `PREFER_ON_DEVICE` when the team's policy and the volunteer's yes allow a cloud retry | [`router.ts:153`](src/ai/router.ts#L153-L178), [`runner.ts:373`](src/ai/runner.ts#L373-L382) |
| The same read on a phone (a phone browser has no on-device model) | Gemini in the cloud | `ONLY_IN_CLOUD`, only after the volunteer's yes (*Keep on device* is focused first); with no yes the report is saved and waits | [`router.ts:180`](src/ai/router.ts#L180-L202), [`controller.ts:407`](src/app/controller.ts#L407-L439) |
| Pick out people, needs and hazards as the note is typed | Gemini Nano | `ONLY_ON_DEVICE`, never sent | [`router.ts:33`](src/ai/router.ts#L33-L40) |
| A second opinion on the card | Gemini in the cloud | `ONLY_IN_CLOUD`, after a yes; it adds what it finds and never replaces the level | [`router.ts:42`](src/ai/router.ts#L42) |
| The team's situation report | Gemini in the cloud, from de-identified lines | Cloud first; Lantern's own fallback to the laptop's Gemini Nano if the cloud fails or there is no signal | [`router.ts:205`](src/ai/router.ts#L205-L267), [`stats.ts:349`](src/data/stats.ts#L349) |
| **Who to reach first:** the queue's order, its line and its strip | **No AI:** Lantern's ranking adds damage, needs and hazards from the read (or from the volunteer's own call) | On the device, no network | [`stats.ts:93`](src/data/stats.ts#L93-L103), [`stats.ts:124`](src/data/stats.ts#L124-L126), [`stats.ts:151`](src/data/stats.ts#L151-L166) |

Each task is its own `getGenerativeModel(ai, { mode, onDeviceParams, inCloudParams })`, with one JSON Schema for both sides when it returns JSON ([`firebaseEngine.ts:18`](src/ai/firebaseEngine.ts#L18-L41)). A pure router picks each request's `mode` ([`router.ts:4`](src/ai/router.ts#L4-L18)), the team can set photos to `allow` or `never` in Remote Config ([`router.ts:52`](src/ai/router.ts#L52-L57)), and every request's receipt says where it ran (the SDK's `inferenceSource`), why, and the bytes sent. A unit test checks the photo rule across every device, network, answer and policy ([`router.test.ts:23`](tests/unit/router.test.ts#L23)).

**[Try it](https://lantern-7625c.web.app)** · **[Video](https://youtu.be/<VIDEO-ID>)** (3 min, on the real models: Gemini Nano at the door with no signal, a team laptop, the command center) · [Phone demo](https://lantern-demo-7625c.web.app) (scripted AI, no keys) · [Architecture](#architecture) · [Live vs scripted](#whats-live-and-whats-scripted) · [Run it locally](#run-the-demo-and-tests-no-firebase-project) · Apache-2.0 · Built for #BuildHybridAI (Web / Chrome desktop)

**Which device:** Chrome runs Gemini Nano on desktop systems only, so the field device for on-device AI is a **laptop or a Windows tablet** (16 GB of RAM, or a GPU with more than 4 GB). On a phone, Lantern still works: it asks before a photo goes to the cloud, saves the report and waits, or hands it by file to a teammate's laptop, whose Gemini Nano assesses it, never the cloud. While a report waits, the volunteer can **set the level and needs themselves**, and the coordinator's queue ranks that call as soon as it syncs, with no AI needed, marked as theirs, not the AI's. The coordinator's view works anywhere.

![Hybrid at a glance: four AI tasks. Live extraction runs only on the device and is never sent. Photo triage prefers the device and stays on it until the volunteer says yes. A second opinion runs in the cloud and asks first. The situation report prefers the cloud and is drafted on the device when there is no signal.](docs/hybrid-at-a-glance.png)

<sub>The picture shows the default policy (`cloud_photo_policy = ask`). Every route in it is checked against the app's router by a unit test ([`tests/unit/glance.test.ts`](tests/unit/glance.test.ts)), so it can't drift from the code.</sub>

### Judging? Start here

1. Open the hosted URL in desktop **Chrome 148 or later**. There are no flags to set and no account to make.
2. Follow the **4-step quick tour** that opens on your first visit (about 2 minutes). Its first line is **See who to reach first, with sample reports**: one click adds 9 practice reports from two fictional teams (marked *Sample*, kept in your browser), and the line names the queue's top report, *CRITICAL Oak Avenue · someone trapped*. It goes through an on-device assessment, losing the signal, the cloud situation report (first opening exactly what the cloud will get, your own home's line highlighted: the street without its number, the need without the name) and the receipts. Step 1's **Assess an example** runs, in one tap, a note typed in a hurry at the door (*Maria (78) on oxygen, smel gas by meter so didnt go in. daughters cell 732-555-0142…*): the card says where it ran, shows the needs, hazards and water line it found, says why it ranks (*Lantern ranks it critical: Power-dependent medical + Major damage + Gas leak*), and keeps the note with *[person]* and *[phone]* where the name and the number were. The other steps point at the real button, and each checks itself off from what actually happened. ([screenshot](docs/screenshots/13-first-visit-tour.png))
3. **Then open Command.** Over the queue, when Lantern has moved one of your own Critical reports up past where first come, first served would put it (in a queue of 5 or more ranked reports), one line gives both places, and a strip under it moves the report from the one to the other: Lantern's own ranking code, on the device, no AI. With the practice reports and the example, on the production build with the end-to-end tests' simulated Gemini Nano, it read *First come, first served would put R02, a Critical report, 10th. Lantern puts it 2nd.*; a real read can place the example elsewhere.
4. **Gemini Nano not downloaded yet?** The tour has a one-click download. **Can't run it on this computer?** The tour says so, and the cloud path still works; photos ask first (the default policy).
   **Alone in a new incident?** The tour's first line, or Command, offers the practice reports (two fictional teams, marked *Sample*, kept in your browser), so the coordinator's queue and situation report have something to work with.
5. **A phone with no built-in AI can borrow a teammate's laptop.** To try the laptop's side: Command → Hand off → **Try a sample request** → **Assess on this device**. Your Gemini Nano assesses a fictional teammate's photo and note, never the cloud, and Lantern keeps nothing. (The link shows only where Chrome can run Gemini Nano; if it is missing, **Hybrid AI** says why.)
6. **No signal and no built-in AI? The volunteer's own call** (30 seconds). On **Hybrid AI**, set **Route override** to **Cloud** and turn on **Simulate offline**, then assess an example in **Field**: it is saved and waits. Press **Set the level yourself**, pick **Major** and **Person trapped**, **Save my call**, and open **Command**: the queue ranks it Critical, marked *The volunteer's call at the door · awaiting AI*. Then turn **Simulate offline** off and the override back to **Auto**, in either order, and go back to **Field**: where this computer runs Gemini Nano, it has assessed the waiting report on the device, and the card says *Your call at the door; the AI agrees* (or that your call stands, and what the AI said).
7. If something is slow or fails, it says why in plain words. **Hybrid AI → Diagnostics** shows what this browser can run on-device, and its **on-device check** runs the bundled samples through Lantern's prompt on this device's Gemini Nano.

### Run the demo and tests (no Firebase project)

Node.js 22.12 or later (or 20.19+); no keys, no account:

```bash
npm install
npm test                                     # unit, integration (real SDK) and UI tests
npm run build:demo && npm run preview:demo   # the phone demo: http://localhost:4174 (scripted AI)
```

The browser suites need Chromium (`npx playwright install chromium`): `npm run test:demo` runs the demo build on a phone-sized screen and a desktop, and `npm run test:e2e` the production build with Gemini Nano and the Gemini endpoint simulated. For the real models, set up Firebase: [Getting started](#getting-started).

### What's live and what's scripted

- **The hosted app** (*Try it*, above) calls the real models: Gemini Nano through Chrome's Prompt API where desktop Chrome can run it, and Gemini in the cloud through Firebase AI Logic, with Firestore, Remote Config and App Check.
- **The phone demo** (and `npm run build:demo`) has no keys and no backend. Its AI is scripted: [`DemoEngine`](src/demo/demoEngine.ts#L5-L15) answers in place of both models, following the location rules of the four `InferenceMode` values, and sync is simulated. The screen says so: reads are labeled *Scripted AI*, times *(scripted)*. On a phone it starts as a phone with no built-in AI; on a desktop, as a laptop whose Gemini Nano is simulated. The router, runner, consent, redaction, receipts and ledger are the real app code ([`boot.tsx:114`](src/demo/boot.tsx#L114-L115)).
- **A Spanish note's English** (run 112): in the demo, scripted for its sample notes and the Willow Street and Mill Street rows, labelled *English, machine translated in the cloud after the volunteer’s yes (scripted, in place of Gemini)*; in the hosted app it comes from Gemini in the cloud, which has not been run live for it here.
- **The tests:** the integration tests and the production e2e run the real Firebase AI Logic SDK, with only the browser's model API (`window.LanguageModel`) and the Gemini endpoint simulated ([`firebaseEngine.test.ts:78`](tests/integration/firebaseEngine.test.ts#L78)); the unit and UI tests use stand-in engines, the demo's tests its scripted AI, and the e2e has no Firestore backend. They check routes, fallbacks, consent, payloads and receipts, not what the real models write.

### In pictures

From the Devpost gallery; open one for full size.

![With no signal, Gemini Nano on a laptop assesses a home on the device, 0 B sent; on a phone, cloud Gemini's situation report from de-identified lines.](docs/gallery/01-lantern-hero.jpg)

![Every AI request shows where it ran and why: Hybrid AI's request log, each request's route receipt with where it ran, how long it took and the bytes sent, and a receipt's reason for its route.](docs/gallery/03-every-request-explained.jpg)

![The signal drops mid-report: a drill cuts the cloud's stream and Gemini Nano on the laptop redrafts the situation report. When the cloud can't answer, the report is kept: on a phone, a busy cloud (429) is said plainly, the report saved and retried by itself.](docs/gallery/07-built-for-real-hardware.jpg)

<details>
<summary><b>Three more:</b> a photo leaves only after a yes · the coordinator's queue and exactly what the cloud receives · offline, in English or Spanish</summary>

![With no on-device model, Lantern asks before a photo goes to the cloud: keep it on the device and assess later, send it once, or allow it for this session.](docs/gallery/04-photos-need-a-yes.jpg)

![For the coordinator: the top of the priority queue, and exactly what cloud Gemini receives for the situation report: no photos, no names, no house numbers.](docs/gallery/05-coordinator-sitrep.jpg)

![Offline, in English or Spanish: with no signal the AI runs on the device, and a Windows tablet shows a report in Spanish.](docs/gallery/06-offline-and-spanish.jpg)

</details>

<sub>`npm run gallery` composes the gallery (`docs/gallery/`) from the screenshots Playwright takes in headless Chromium, of the production build on the Firestore emulator (`npm run screenshots`) and of the static demo build (`npm run test:demo`); Gemini Nano is simulated in the tests, and the incident is fictional. Whole screens: [Field](docs/screenshots/02-field-on-device-result.png), [Command](docs/screenshots/03-command-sitrep.png), [Hybrid AI](docs/screenshots/04-hybrid-inspector.png), [a Windows tablet offline, in Spanish](docs/screenshots/18-tablet-offline-spanish.png), [a phone's photo question](docs/screenshots/11-mobile-consent.png) and [the printable SITREP briefing](docs/screenshots/sitrep-briefing-print.png) ([sample PDF](docs/sample-sitrep-briefing.pdf)); see [Testing](#testing).</sub>

---

## The problem

After a flood, tornado or wildfire, local emergency managers and **CERT (Community Emergency Response Team)** volunteers canvass neighborhoods door to door (the [Lowcountry CERT Standard Operations Guide](https://alert.charlestoncounty.org/departments/emergency-management/files/CERT-SOG.pdf) of Charleston, Dorchester and Berkeley counties, for one, has its teams survey a neighborhood for damage, fires, gas leaks and medical emergencies on instruction from law enforcement or fire-rescue). A damage assessment sorts each home into one of the four categories in FEMA's [Preliminary Damage Assessment pocket guide](https://www.fema.gov/sites/default/files/documents/fema_rd_pda-pocket-guide_07012025.pdf): *destroyed*, *major*, *minor* or only *affected*. Lantern adds a status of its own, *Inaccessible*, for a home that can't be reached or seen; it is not one of FEMA's categories. Those records decide where help goes first, and the state uses a preliminary damage assessment's information as a basis for the Governor's request for federal help ([44 CFR § 206.33](https://www.law.cornell.edu/cfr/text/44/206.33)).

Three things make the job harder than it should be:

1. **The network is down or overloaded** in exactly the places being assessed. Days after Hurricane Helene, about half the cell sites in North Carolina's affected counties were still out (48.7%, 707 of 1,452, five days after landfall: [FCC status report, Oct 1, 2024](https://docs.fcc.gov/public/attachments/DOC-406055A1.pdf)). Cloud-only tools stall, and notes on paper wait to be typed up.
2. **The data is sensitive.** Photos of the inside of people's homes, names, and notes such as "uses an oxygen concentrator" should not be sprayed across third-party servers.
3. **Coordinators get a pile, not a picture.** Someone has to read every form to find the person who is trapped or who depends on powered medical equipment.

## What Lantern does

| View | For | What happens |
| --- | --- | --- |
| **Field** | Volunteer at the door, on a laptop or tablet (a phone works through the cloud, with consent for photos) | Add up to 3 photos and a note. As you type, Gemini Nano picks out people, needs and hazards **on the device**. Before you submit, Lantern shows where the request will run and why. You get a damage level (FEMA's four categories, or Lantern's own *Inaccessible*), structure type, hazards, needs, water line, occupants, a one-line summary and a confidence level. **GPS goes on each report by itself** as it starts (after one tap the first time), shown on a small street map with its accuracy: drag the pin onto the house if the fix is off. The **street fills in from the map's own tiles, on the device and with no signal** (*Bradford Place near Glenside Avenue*, never a house number). **Ready for the field** checks what a volunteer needs before losing signal, with the one tap that fixes each: Lantern saved for offline, Gemini Nano downloaded, Chrome's speech pack for voice notes, the area's street map saved, automatic GPS, every report sent, storage the browser keeps. A volunteer confirms or corrects it, and can ask for a cloud second opinion. **Speak the note instead of typing it, with no signal:** *Speak* beside the note uses Chrome's on-device speech recognition (the Web Speech API with `processLocally`), so the words become note text on the device and no audio is sent or saved; Gemini Nano then reads the note as it would a typed one ([`voice.ts`](src/ui/voice.ts)). Where Chrome can't recognize a language on the device there is no *Speak* button: Lantern never uses the browser's cloud recognizer. Notes can be written, or spoken, in **English or Español**. Gemini Nano reads a Spanish note on the device, and the coordinator gets the assessment in English. **Español** in the header switches the whole interface (routing explanations, consent and receipts included); reports, the CSV and the briefing stay English. **No built-in AI on this phone?** A report kept on the device can go to a **team laptop** instead of the cloud: the phone makes a file (photos and the note), a teammate's laptop assesses it with its own Gemini Nano, never the cloud, and sends back a result file the phone applies and syncs. **A whole shift at once:** *Team laptop (N)* above My reports puts every waiting report in one file; the laptop assesses them one after another, offline, and one results file applies them all. A laptop can also **watch its Downloads folder** and do it with no clicks. Or, while it waits, **Set the level yourself**: the level and needs the volunteer saw (no text) sync, the queue ranks them (someone trapped is Critical), and when the AI's assessment comes, the volunteer's level stands as a verification, with the model's kept. |
| **Command** | Coordinator | Totals (one counts the homes ranked with no cloud AI: Gemini Nano on a device or the volunteer's own call, beside those that used the cloud), a severity bar, a priority queue ranked by urgency (needs, hazards and damage added together; someone trapped weighs most and is always critical), a **street map** of the geotagged reports, numbered as in the queue and coloured by damage (it draws from the device's saved copy with no signal, and falls back to a relative plot without WebGL), and a **situation report (SITREP)** streamed from Gemini. Before sending, you can open exactly what the model receives, the de-identified data and then Lantern's fixed instructions, at the size the receipt will count: *no photos, no names, no house numbers, no coordinates*. It opens at the viewer's own newest report, its lines highlighted (the bytes unchanged), so the first thing you read is what the cloud gets about the home you just assessed. **Export CSV** gives spreadsheets and GIS the same redacted fields, ranked by urgency, and works offline. **Print / PDF** turns the SITREP into a one-page briefing for an EOC wall or a shift handover, with totals, the SITREP and the ranked list ([sample](docs/sample-sitrep-briefing.pdf)). On an incident where no other team has reported yet (a judge, a trainee), **Add practice reports** mixes in two fictional teams' de-identified reports, marked *Sample*, kept in that browser, never uploaded; a SITREP written with them is shown but not saved. |
| **Hybrid AI** | Anyone curious, judges | Device model status and a one-click download. A **privacy ledger** (photos analyzed on device vs sent to the cloud, bytes sent, median latency each way, automatic fallbacks). A **live route matrix** that flips when you go offline. The **Remote Config** policy in force. Controls for override, consent, "simulate offline" and the request log. |

### Street maps that work with no signal

Maps are [MapLibre GL](https://maplibre.org) with [OpenFreeMap](https://openfreemap.org)'s vector tiles of OpenStreetMap: no API key, and OpenFreeMap allows offline downloads a person starts. Before leaving signal, a volunteer pans to the area they're going to and taps **Save this area**: Lantern keeps every tile from zoom 8 to 14 (MapLibre draws closer zooms from zoom 14), both map styles, their icons and the label fonts in Cache Storage. It stays within OpenFreeMap's limits for one download (at most 3,000 tiles and 50 MB, four requests at a time), shows the size before saving (a 2.6 km suburb is about 2 MB), and keeps nothing partial from a failed or cancelled download. Every map file goes through a `lantern://` protocol that answers from the device's copy first and the network second, so the Field and Command maps and the street lookup work offline. The map code (about 300 KB compressed) loads on first use and the service worker precaches it, so the first screen's JS budget doesn't change. Lantern never prefetches from tile.openstreetmap.org, whose policy forbids it.

**One download serves the team.** *Ready for the field → Street map → Send to a teammate* puts every saved area in one file (tiles, styles, icons and fonts; a 2.6 km suburb is a 3.7 MB file), sent by AirDrop, Quick Share or a cable; *Open a map file* on another phone or laptop keeps it, with no signal and no download of its own (Command → Hand off → Import a file opens one too). The file comes from another device, so each part is checked before it is kept (`src/map/pack.ts`): tiles only inside the areas it names, files only at OpenFreeMap's own paths and of the kind the path says, and a style only if every file it names is OpenFreeMap's, so a map file can't point the map anywhere else. OpenFreeMap's TileJSON is never taken from a file.

Reports sync through **Firestore's offline cache**. Work done in a dead zone shows "waiting to sync" and uploads when the phone or laptop reconnects. Photos stay in IndexedDB on the device that took them.


### Photos all day, assessed at base: a team laptop for a whole shift

Most volunteers carry phones, and phones don't have Gemini Nano yet. A laptop at base does. Lantern lets the two work together **with no signal and nothing sent to the cloud**:

1. **On the phone,** *Team laptop (N)* in the My reports header puts every report still waiting for an assessment into one file: photos and notes as typed, at most 30 reports. Send it with AirDrop, Quick Share, Bluetooth or a cable.
2. **On the laptop,** *Command → Hand off → Import a file* opens the queue: *Assess all on this device* runs Gemini Nano through it one report after another, with progress, a per-house result and *Stop after this one*. Or **Watch a folder** (Chrome and Edge on a desktop, through the File System Access API): pick Downloads once, and every team-laptop file that lands there is assessed by itself, its results file written beside it (`lantern-assess-…` → `lantern-result-…`). A request with a results file beside it is never run twice.
3. **Back on the phone,** *Open the results* applies all of them in one go: each note is redacted on the phone with the names the laptop found, and the reports sync as usual. The results file has no photos and no note text.

**Street maps go both ways with the reports** (*Swap saved street maps*, on unless the volunteer turns it off): the phone's saved areas ride in its file and the laptop keeps them as it opens it; the file also lists the areas the phone has, so the laptop's results bring back only the saved areas the phone lacks. A team that saved its map once, on any device, has it on every device it hands reports through. Measured in Chrome with the network off on the receiving side: a phone's Clifton area (1.8 MB) reached the laptop inside a 3.8 MB file of two reports; the laptop's Paterson area came back in the results, and the phone, offline, then filled in *Market Street near Veterans Place* from it.

Both files are parsed field by field (`src/data/teamAssess.ts`): an invalid or duplicate item, or one from another incident, is left out and counted; a result applies only to the phone owner's own waiting report.

## Architecture

```mermaid
flowchart LR
  subgraph Device["Browser (Chrome desktop) — PWA"]
    UI["Field · Command · Hybrid AI<br/>src/ui/ (Preact + signals)"]
    C["Controller<br/>consent · redaction · ledger<br/>src/app/controller.ts"]
    R["Router — planRoute()<br/>pure function, per-task policy<br/>src/ai/router.ts"]
    RT["Runner — runTask()<br/>fallback · shrink-and-retry · defer<br/>src/ai/runner.ts"]
    E["FirebaseEngine<br/>getGenerativeModel(ai, {mode, onDeviceParams, inCloudParams})<br/>src/ai/firebaseEngine.ts"]
    DE["DemoEngine, demo build only<br/>scripted AI, no network<br/>src/demo/demoEngine.ts"]
    N["Gemini Nano<br/>Chrome Prompt API"]
    IDB[("IndexedDB<br/>photos + held notes<br/>never uploaded")]
    FSC[("Firestore<br/>offline cache")]
    UI --> C --> R --> RT --> E
    RT -. demo build .-> DE
    E -- "on_device" --> N
    C --> IDB
    C --> FSC
  end
  subgraph Firebase["Firebase"]
    AC["App Check<br/>reCAPTCHA Enterprise / debug"]
    AIL["Firebase AI Logic<br/>Gemini Developer API"]
    RC["Remote Config<br/>routing policy, real-time"]
    FS[("Cloud Firestore<br/>redacted reports, SITREPs")]
    AU["Auth (anonymous)"]
    H["Hosting<br/>PWA + init.json"]
  end
  E -- "in_cloud (consented photos,<br/>de-identified SITREP lines)" --> AIL
  AC -. token .-> AIL
  RC -- policy --> R
  FSC <-- sync when online --> FS
  AU --> FS
  H --> UI
```

Where each box lives: [`controller.ts`](src/app/controller.ts) · [`router.ts`](src/ai/router.ts) · [`runner.ts`](src/ai/runner.ts) · [`firebaseEngine.ts`](src/ai/firebaseEngine.ts) · [`policy.ts`](src/ai/policy.ts) (Remote Config keys and defaults) · [`services.ts`](src/firebase/services.ts) (App Check, AI Logic, Firestore, Auth, Remote Config). The production build makes a `FirebaseEngine` in [`boot/firebase.tsx:77`](src/boot/firebase.tsx#L77); the demo build swaps in `DemoEngine` and a simulated Firestore in [`demo/boot.tsx:114`](src/demo/boot.tsx#L114-L115), and keeps the rest.

How a photo triage request is routed ([`router.ts:153`](src/ai/router.ts#L153-L203)):

```mermaid
flowchart TD
  A[Photo triage requested] --> D{On-device model ready?}
  D -- yes --> C1{"Cloud allowed for these photos, and online?<br/>(no photos · consent given · policy 'allow')"}
  C1 -- yes --> M1["PREFER_ON_DEVICE<br/>+ policy-checked cloud fallback"]
  C1 -- no --> M3["ONLY_ON_DEVICE<br/>photos cannot leave"]
  D -- no --> O{Online?}
  O -- no --> W["Save the report; photos + note held on device"]
  O -- yes --> C2{Cloud allowed for these photos?}
  W -- back online --> C2
  W -. model ready here .-> D
  C2 -- yes --> M2[ONLY_IN_CLOUD]
  C2 -- "policy 'ask'" --> ASK["Ask (for a saved report, on Try now):<br/>send once · allow for session · keep on device"]
  ASK -- send --> M2
  ASK -- keep --> K["Save the report; photos stay on device.<br/>Assessed once the model is ready here,<br/>or on a team laptop"]
  C2 -- "denied / policy 'never'" --> K
```

## How Lantern uses hybrid inference

Hybrid is the core of Lantern, not just a fallback. Each AI task has its own routing policy, chosen for what that task needs:

| Task | Input → output | Default route (`InferenceMode`) | Why | When that route is unavailable |
| --- | --- | --- | --- | --- |
| **Live extraction** | note → JSON (people, needs, hazards, names) | `ONLY_ON_DEVICE` | Runs on every pause in typing. Only on-device is instant, free and private enough. | Chips are hidden. Nothing is sent. |
| **Photo triage** | photos + note → JSON assessment | `PREFER_ON_DEVICE`; **`ONLY_ON_DEVICE` whenever photos lack consent** | Private, and works offline | With consent, falls back to the cloud. Without it, the report is saved and assessed later on the device. |
| **Situation report** | de-identified lines → streamed Markdown | Cloud first: `ONLY_IN_CLOUD`, then `ONLY_ON_DEVICE` if the cloud fails | Bigger model and longer context | Offline: on-device with fewer detail lines. With Gemini Nano ready, a cloud error, a timeout or a stream that stalls or breaks partway is redrafted on the device; **Drill: lose the signal while it writes** on the SITREP card cuts one on purpose, to watch it. |
| **Second opinion** | photos + note → JSON | `ONLY_IN_CLOUD` | A larger model for low-confidence cases | Asks for photo consent first |

Under the hood ([`firebaseEngine.ts:18`](src/ai/firebaseEngine.ts#L18-L41)), each task gets a hybrid model from **Firebase AI Logic**. The same JSON Schema constrains both sides, and the system prompt reaches both sides:

```ts
getGenerativeModel(ai, {
  mode,                                   // chosen per request by the router
  onDeviceParams: {
    createOptions: {
      expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }],   // ['en', 'es'] for a Spanish note
      expectedOutputs: [{ type: 'text', languages: ['en'] }],
      initialPrompts: [{ role: 'system', content: [{ type: 'text', value: system }] }],
    },
    promptOptions: { responseConstraint: TRIAGE_SCHEMA },     // structured output on-device
  },
  inCloudParams: {
    model: 'gemini-3.5-flash-lite',       // from Remote Config
    systemInstruction: system,
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: TRIAGE_SCHEMA },
  },
});
// …then generateContent / generateContentStream, and we read response.inferenceSource
// ('on_device' | 'in_cloud') to fill the route receipt and the privacy ledger.
```

The on-device model is downloaded only after a click, as Chrome requires: **Hybrid AI → Enable on-device AI** calls `model.initializeDeviceModel(onProgress)` and shows a progress bar.

### SDK details Lantern handles

We read the Firebase JS SDK source (firebase 13.3 / `@firebase/ai` 3.1) and designed around what we found:

- **`PREFER_ON_DEVICE` silently uses the cloud when the device model is not ready.** For photos without consent, the router uses `ONLY_ON_DEVICE`, so a photo can never leave by accident. An exhaustive unit test enforces this invariant.
- **On-device ignores `systemInstruction`.** The system prompt goes into `initialPrompts` as well.
- **`responseConstraint` is fixed per model instance.** Lantern caches one model per task, mode and cloud model.
- **`PREFER_ON_DEVICE` does not retry in the cloud when the on-device call throws.** Lantern's runner adds a fallback that is checked against the policy and consent, and counts it in the ledger.
- **`PREFER_IN_CLOUD` falls back to the device on a network or HTTP error, but not on a timeout or a stream that breaks partway, and its failed cloud leg never reaches the app.** A 503 had reached the server, yet the result said only *on device*, so the receipt and the ledger couldn't count it. Lantern therefore runs cloud first as `ONLY_IN_CLOUD` with its own fallback to `ONLY_ON_DEVICE`, and both legs show in the receipt. Tests against the real SDK cover each case.
- **The on-device model accepts only JPEG and PNG.** Every photo is re-encoded on the device to a JPEG of at most 1024 px. This also strips EXIF and GPS metadata.
- **On-device quota or context errors.** The runner retries with a smaller input (fewer images, or fewer SITREP lines) before giving up.
- **Hybrid mode decides on-device vs cloud by calling `LanguageModel.availability(createOptions)`, and those options include the declared input languages.** If a device can't take Spanish, `PREFER_ON_DEVICE` quietly sends a Spanish note and its photo to the cloud. Lantern therefore probes the device with exactly the options each request declares (`['en']`, or `['en','es']` for Spanish notes; output is always `['en']`). A unit test enforces that the probe and the requests match. When the device declines, the router asks before any photo leaves. Real-SDK integration tests cover both cases.

### Built for real hardware: slow models, busy clouds, half-finished downloads

Simulated models never fail the way real ones do, so Lantern was checked against the real SDK and Chromium's own Prompt API source (Nov 2026) for what actually goes wrong, and handles each case in plain words:

- **The SDK passes no `AbortSignal` or timeout to Chrome's model.** A stuck GPU would spin forever. The runner races every on-device leg against a watchdog (`device_timeout_s` in Remote Config, 90 s by default; streams reset it on every chunk, and chunks from an abandoned run are ignored), then falls back as policy and consent allow, or saves the report for a retry. Cloud calls get a 60 s SDK timeout instead of the 180 s default.
- **The first Gemini Nano request after Chrome starts loads the model into memory.** Under **Assess damage**, a run panel says where the work is happening and for how long. After 8 s it explains the slow first run; after 12 s it offers **Save for later**, which stops the run (the runner races the volunteer's stop too) and keeps the report on the device. ([screenshot](docs/screenshots/19-tablet-slow-first-run.png), on a tablet)
- **Cloud errors arrive as the full request URL plus a status.** `src/ai/failures.ts` turns Firebase AI Logic errors (429 with `RetryInfo`, App Check 401/403, AI Logic not enabled, API key or model problems, region, 5xx, the SDK's timeout, safety blocks) and Chrome's DOMExceptions (user-gesture, policy, unsupported, filtered, input too large, session errors) into one sentence in English or Spanish, an owner fix, and the technical detail without the URL. Nothing raw reaches the screen or Firestore.
- **Temporary failures are retried by themselves.** A saved report says why it waits (*The cloud AI is busy (too many requests right now). Saved; Lantern retries by itself.*) and counts down to the next try: 30 s, doubling to 5 min, never sooner than the server's `RetryInfo`. A report saved on an earlier visit is tried once when Lantern opens again, and a signal that drops and comes back while saved reports are going out assesses none of them twice (in one open tab). A one-time yes to send photos covers one send, so after it the card says what moves the report on (*press Try now*, which asks again) and shows no countdown. Problems waiting can't fix (App Check, configuration) say so instead, and Hybrid AI shows the last cloud problem with its fix until the next cloud success. ([screenshot](docs/screenshots/15-mobile-busy-cloud.png))
- **Downloads.** Chrome requires a click only while the model is `downloadable` (Chromium `RequiresUserActivation`). If the page loads while Chrome is already `downloading`, after a reload or from another tab, Lantern follows the download with live progress and no click. If an older Chrome refuses, it stays quiet and never loops. It explains 100 % ("unpacking and loading") and a download with no progress for 45 s, and a refused download says why and what to do.
- **Diagnostics.** Hybrid AI → **Diagnostics** first offers an **on-device check**: Lantern's bundled samples (fictional notes and drawings) through the real triage prompt on this device's Gemini Nano only, one at a time, reporting per sample whether the JSON came back clean, repaired or invalid, the time, the level beside the guide's reference and the names found; nothing is kept and nothing goes to the cloud. Then it builds a copyable report, the check's lines included: browser, Gemini Nano availability probed separately for text, Spanish and image input (Chrome gates image input by device class), download state, App Check, the last cloud problem, policy sources and the last 16 requests since the page opened, each try with its photo count and failure cause (so a retry with fewer photos for Gemini Nano shows as one). It never includes notes, names, photos or places, and a test checks that.

In the phone demo, Hybrid AI → **Simulate trouble** stages a 429 or a slow first run so you can watch all of this without real hardware.

### Route receipts and the privacy ledger

Every AI request leaves a **route receipt**: the planned mode, where it actually ran (`inferenceSource`), each attempt and any fallback, latency, photos sent, and bytes sent to the cloud (the request body as Firebase AI Logic sends it, held to the byte by a test against the real SDK; not the HTTP headers or the App Check token). Receipts add up in the **privacy ledger**, so a volunteer can see, for example, "12 photos analyzed on this device · 0 sent to the cloud · 0 B". Each send counts, and a request the cloud refused (a 429, say) still counts as sent, because it left the device. So does a cloud request that timed out, was stopped or lost its connection on the way, unless the browser was offline as it started: Lantern can't tell whether it arrived, and over-reporting is the safe side. Every cloud leg is in the receipt: Lantern never hands the SDK `PREFER_IN_CLOUD`, whose failed cloud leg the app couldn't see (above).

### Policy from Remote Config (no redeploy)

The router takes its policy from **Firebase Remote Config**, with real-time updates via `onConfigUpdate`. A change that lands while Gemini Nano is working counts too: before a fallback would carry photos to the cloud, the runner checks the rules as they are then (the team's policy, the volunteer's photo choice, the route override). A change also closes a photo question it answers (the team's `never` or `allow`, with a toast saying so), and sends reports that are waiting round again, each on the route it has now. The device's on-device capability is sent as a custom signal (`device_ai`), so a rollout can target device classes. The template is in [`remoteconfig.template.json`](remoteconfig.template.json) and deploys with `firebase deploy`. A unit test checks it matches the code defaults.

| Key | Default | Meaning |
| --- | --- | --- |
| `triage_mode` | `prefer_on_device` | Preferred route for photo triage (consent still applies) |
| `sitrep_mode` | `prefer_in_cloud` | Preferred route for situation reports (Lantern's policy word: it runs as `ONLY_IN_CLOUD` with Lantern's own fallback to the device, not the SDK's `PREFER_IN_CLOUD`; see above) |
| `cloud_photo_policy` | `ask` | `ask` / `allow` / `never` for photos going to the cloud |
| `live_extract_enabled` | `true` | Live on-device extraction while typing |
| `runtime_fallback` | `true` | Retry in the other location when a run fails |
| `second_opinion_at` | `low` | Suggest a cloud second opinion at this confidence |
| `cloud_model` / `sitrep_cloud_model` | `gemini-3.5-flash-lite` | Cloud models |
| `max_device_sitrep_items` / `max_cloud_sitrep_items` | `30` / `200` | SITREP detail lines per route |
| `cloud_calls_per_session` | `60` | Client-side cap on cloud calls (App Check is the real gate) |
| `extract_debounce_ms` | `700` | Pause in typing before live extraction runs |
| `device_timeout_s` | `90` | An on-device request with no output for this long is stopped, then falls back (consent permitting) or waits for a retry |

### Other Firebase products

- **App Check** is initialized before anything else. It uses reCAPTCHA Enterprise (Google Cloud Fraud Defense) in production and a debug token on localhost. Firebase AI Logic requests carry the App Check token.
- **Cloud Firestore** runs with a persistent multi-tab local cache: offline writes, live sync, and a per-report "waiting to sync" status from `hasPendingWrites`. **Security rules** reject photo fields, raw notes and names, and are tested against the emulator.
- **Firebase Authentication** uses anonymous sign-in. It lets the rules tie each report to its author and lets teammates verify reports. Sessions persist offline.
- **Firebase Hosting** serves an installable **PWA** that works offline from the first visit, once its files are saved (Workbox precache), and says so then: *Lantern is saved on this device. It now opens and saves reports with no signal.* A new version waits until every Lantern window is closed, so a deploy never reloads a half-filled report. The app reads its web config from `/__/firebase/init.json` on Hosting, so no config needs to be committed, and keeps a copy for a start with no signal (on a first visit the page reads that file before the service worker serves it, so the worker hasn't cached it yet).

## Privacy by design

- **Photos never leave the device without a yes.** By default (`cloud_photo_policy = ask`) it is the volunteer's, per request or per session, and the default button is "Keep on device". A team can set a standing yes in Remote Config (`allow`: then nobody is asked, not even a volunteer who chose **Never** for the session, and the route preview, the receipts and the tour say *the team's policy allows photos* instead of *photo consent given*), or forbid it (`never`: no yes sends a photo). Under either, the session's photo choice in Hybrid AI says it doesn't apply. They are never written to Firestore or Cloud Storage.
- **A team laptop gets photos only by file, after a yes.** On a phone with no built-in AI, *Use a team laptop* makes a file with a kept report's photos and the note as typed, when a person presses *Make the file* (an agent can't). The laptop assesses it with Gemini Nano on a fixed on-device route with no fallback, whatever its own session allows, keeps nothing, and sends back a result with the assessment and the names to hide, no photos and no note. Both files are parsed field by field, the photos re-encoded, and a result applies only to the author's own waiting report. A whole shift in one file (at most 30 reports, 40 MB) follows the same rules. A watched folder reads only the folder a person picked, and writes nothing there but the results file beside each request.
- **Names are removed before anything is stored, synced or sent to the cloud.** Names the on-device model finds are combined with local rules (phone numbers, emails, ID numbers, house numbers, the "Maria (78)" convention). The stored note is the redacted one, and so is the AI's own summary, since on the device the model reads the names it is told to leave out. A report whose names could not yet be found is held on the device until they can. The one exception is the team-laptop file above: a person makes it on purpose, for a teammate's on-device model, and the result that comes back carries no note.
- **Maps carry no report.** A tile request names a map square (about 2 km across at zoom 14), as any web map does, and is answered from the device's saved copy when it has one. The street for a report is looked up on the device from those tiles. Coordinates go only to the team's own Firestore, never to a cloud model: the SITREP and every AI request carry none.
- **Voice notes stay on the device.** *Speak* runs only Chrome's on-device recognizer (`processLocally`), with the microphone held only while it listens; the audio is never stored or sent, and the words land in the note, where redaction applies as to typed text.
- **SITREP input is de-identified by construction:** counts plus one line per report (level, structure, street, needs, hazards, short summary). You can preview it before sending.
- **The Firestore rules enforce all of this server-side:** no `photos`, no `note`, no `personalNames` fields, no impersonation, no listing other incidents. These rules are tested on the emulator.
- **AI agents get the same privacy rules.** Lantern's controls are [ui-sdk](https://ui-sdk.dev) components, so an AI agent can use the app through ui-sdk's agent bridge: in a browser with WebMCP (`document.modelContext`) it gets `snapshot` / `query` / `act` tools, and in DevTools it is `lanternAgent`. An agent can write a field note, assess a house, switch views and generate the SITREP. It can **never send a photo to the cloud or allow it**: those steps fail with *Needs a person*, and the agent is told to let the person press the button. (Under a team's standing yes, `cloud_photo_policy = allow`, there is no such step: nobody is asked, person or agent.) It can write the field note but reads it back only as `[redacted]`, because the note holds names before redaction. (Open the app as the page itself for WebMCP: ui-sdk's docs note that agents don't discover site tools inside an iframe, such as the embedded preview. WebMCP is tested here with a mocked `document.modelContext`; the bridge itself in a real Chromium.)
- **AI assists; people decide.** Every result has *Looks right / Correct level*. Low-confidence results suggest a second opinion. The footer says plainly that Lantern supports, and never replaces, trained assessors and official procedures.

## Getting started

**You need:** Node.js 22.12 or later (or 20.19+); a Firebase project on the free Spark plan; and, for on-device AI, desktop Chrome on hardware that meets [Chrome's built-in AI requirements](https://developer.chrome.com/docs/ai/get-started). Without on-device AI, Lantern still works: it uses the cloud with consent, or saves and waits.

1. **Install.**
   ```bash
   git clone https://github.com/codemaster844/buildhybridai.git lantern && cd lantern
   npm install
   ```
2. **Set up Firebase** (console, about 10 minutes):
   - Create a project.
   - **Build → AI Logic → Get started** with the **Gemini Developer API**.
   - **Firestore → Create database** (production mode).
   - **Authentication → Sign-in method → Anonymous → Enable**.
   - **Project settings → Your apps → Web app** to register an app.
   - **App Check → Apps →** register the web app with **Fraud Defense (formerly reCAPTCHA Enterprise)**. Its site key must come from the same Google Cloud project: enable the reCAPTCHA Enterprise API there and create a score-based web key for `<project-id>.web.app`, `<project-id>.firebaseapp.com` and `localhost` (Google Cloud console → Security → Fraud Defense). Then **APIs → Firebase AI Logic → Enforce**. reCAPTCHA Classic (v3 with a secret key) is deprecated in App Check.
3. **Configure.** Run `cp .env.example .env.local` and paste the web app's config values and the reCAPTCHA site key. For local development, set `VITE_APPCHECK_DEBUG=true`, open the app once, copy the debug token printed in the console, and add it under **App Check → Apps → ⋮ → Manage debug tokens**.
4. **On-device AI in Chrome:** use Chrome 148 or later. The Prompt API, with image input and structured output, is on by default there, so there is nothing to enable. (Chromium lists `AIPromptAPI` and `AIPromptAPIMultimodalInput` as *stable* and has removed their flags.) On an older Chrome only: open `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input`, set it to **Enabled**, and relaunch.
5. **Run.** Run `npm run dev` and open <http://localhost:5173>. Click **Download Gemini Nano** in the quick tour (or **Hybrid AI → Enable on-device AI**); the model downloads once. Then follow the tour, or assess something in **Field**. The *drawing* sample photos work out of the box. `chrome://on-device-internals` shows the model's status.

### Deploy (Firebase Hosting)

```bash
npx firebase login
npx firebase use --add          # pick your project
npm run deploy                  # build, then Hosting + Firestore rules, then the Remote Config template
```

With `.env.local` (step 3) the web config is built in. A build without it reads Hosting's `/__/firebase/init.json` instead (and keeps a copy for a start with no signal), but that file has no reCAPTCHA key, so such a build runs without App Check and its cloud calls are refused once App Check is enforced: deploy with `.env.local` in place. Add your Hosting domain to the reCAPTCHA key's allowed domains. `npm run deploy` builds without `VITE_APPCHECK_DEBUG`, since a production build inlines every `VITE_` variable and a debug token in the hosted code would let anyone pass App Check; Hosting's predeploy check (`scripts/check-hosted-build.mjs`) stops a `firebase deploy` whose build still holds one.

The Remote Config template goes out last, on its own: `firebase deploy` prepares every target before it releases any, so a template that fails (its API off in a new project, say) would otherwise hold back the site too. If only that part fails, the last line says so: the site is live and runs on the same values, built in, and `npm run deploy:config` tries the template again.

## Testing

```bash
npm test             # unit + integration + UI (Vitest, jsdom)
npm run test:rules   # Firestore security rules on the emulator (needs Java 11+)
npm run typecheck    # app + e2e TypeScript
npx playwright install chromium
npm run test:e2e     # end-to-end on the production build in Chromium
npm run screenshots  # regenerates docs/screenshots/*.png, on the Firestore emulator (needs Java 11+)
npm run gallery      # composes the Devpost gallery images (docs/gallery/*.jpg) and thumbnail from them
npm run test:demo    # the static phone demo (390 px + desktop + sandboxed frame): flows, Spanish, print, offline, axe a11y
npm run video        # captioned walkthrough video of the demo build -> docs/video/ (needs ffmpeg)
npm run video:live   # the same walkthrough recorded in your Chrome with real Gemini Nano (VIDEO_SCRIPT.md)
# No Playwright browser download? Point CHROMIUM_PATH at any Chromium binary:
# CHROMIUM_PATH=/path/to/chromium npm run test:e2e
```

- **Real-hardware failures:** every Firebase AI Logic and Chrome Prompt API error message Lantern knows of maps to a cause and a sentence in both languages. The runner's watchdog, stop and timeout are tested with fake timers; the real SDK is run against a 429 with `RetryInfo`, an App Check 401, a safety-blocked answer and a cloud that never answers. Controller tests cover the retry loop and its backoff, the download follow-up after a reload (and an older Chrome refusing it), stall detection and download errors. A test checks that the diagnostics report never contains a note, name, phone number or street.
- **Unit:** the router, including an exhaustive check that photos never route to the cloud without consent, and that every Spanish routing explanation is Spanish and changes nothing but the words. Also the runner (fallbacks, shrink-and-retry, defer), the policy parser and the Remote Config template, JSON repair, redaction, urgency ranking, the SITREP payload and the ledger. The *hybrid at a glance* picture at the top of this page is data (`src/ai/glance.ts`), and every route it shows is run through the router.
- **Integration:** the **real Firebase AI Logic browser SDK**, run against a simulated `window.LanguageModel` and an intercepted Gemini endpoint. These check what the SDK hands to the on-device model (`initialPrompts`, `responseConstraint`, image parts), the cloud payload (`responseJsonSchema`, `systemInstruction`), streaming, download progress, the SDK's own `PREFER_IN_CLOUD → device` fallback and the cases it misses (a timeout, a stalled or broken stream, the hidden cloud leg), Lantern's cloud-first and consent-gated fallbacks, and a connection that says online and then carries nothing.
- **UI:** the full app in jsdom. Covers on-device assessment with redaction and verification, live chips, the consent dialog with the deferred retry, SITREP streaming with the payload preview, the route matrix going offline, and the model download. It also covers the **quick tour**: all four steps checked off from real app events, minimizing it, a browser with no built-in AI, a photo sent with consent, the download from the tour, and Spanish. Any `console.error` fails the test.
- **AI agents (ui-sdk bridge):** every control on each view has a name an agent can find; an agent fills in and assesses a house, switches views and writes the SITREP; the note reaches the app in full but the agent only ever sees `[redacted]`; *Send photo once*, *Allow for this session* and the *Photo consent* setting are refused, then allowed when a person says yes (jsdom), and fail with *Needs a person* through a mocked WebMCP and in a real Chromium on the demo build.
- **If ui-sdk never loads:** a phone demo e2e refuses ui-sdk's chunks, as a browser that can't run it would, and checks that every control still works on its native element: the note language, a sample and *Assess damage*, the About sheet, the incident menu, the offline switch, the simulated device and the photo consent.
- **Rules:** the Firestore emulator. Covers auth required, no listing, no photos, raw notes or names, no impersonation, teammate verification, and immutable SITREPs. Also the documents the app itself writes, through its own controller and Firestore code: each way a report is saved or changed (on the device, the cloud after a yes, *Keep on device* then a team-laptop result, a teammate's check, a second opinion, the offline outbox), a situation report, and the longest note, street name and SITREP a person or model can produce, which are stored cut to the rules' limits with a mark.

<details>
<summary><b>End to end, the walkthrough video and the phone demo:</b> what each suite checks</summary>

- **E2E (Playwright):** the production build in Chromium, with Gemini Nano simulated through `window.LanguageModel` (enforcing Chrome's user-activation rule for downloads) and Google endpoints intercepted. Also covers a **busy cloud** (a real 429 response after a one-time yes: plain sentence, no countdown since a retry would need another yes, cloud status, then **Try now**, which asks again) and a **reload in the middle of the Gemini Nano download** (followed with progress, no click). Covers the on-device flow with zero cloud requests, consent plus a redacted cloud payload, "keep on device", **airplane mode** (both assessment and SITREP on-device), the streamed cloud SITREP, the model download, and the **installed PWA reloading with no network** (served by the service worker) and still assessing on-device. The **quick tour's Download Gemini Nano** button drives the real SDK's `initializeDeviceModel`, and the tour's example then runs on-device with zero cloud calls. A press Chrome **refuses at once** says so (the SDK alone resolves as if it had worked), and the next click downloads. The first result comes into view on a laptop (1280×800, the tour's next step beside it) and on a phone. A **team laptop round trip** in two browser profiles: a phone with no built-in AI makes the request file, the laptop assesses it through the real SDK with zero cloud requests and nothing queued for Firestore, and the phone queues the result with the name redacted. Also **Try a sample request** with Gemini Nano ready (zero cloud requests, nothing kept) and while it is still downloading (it says so). **Two at once:** a report saved offline, Lantern closed and opened again online, and a new Assess while Gemini Nano is still running the saved one: both end on the device and nothing goes to the cloud (on the engine before one-call-at-a-time, the saved one was stopped and stayed *Awaiting AI*). **A team policy from Remote Config:** `cloud_photo_policy = never`, activated through the real Remote Config SDK on a 320 px phone with no built-in AI: no photo question, the report saved with zero cloud requests, the tour and Hybrid AI say the team's policy keeps photos here, and the routing policy shows the value as *remote*. The same `never` also arrives live, through the real SDK's real-time channel (a stand-in for Google's server): on Hybrid AI the policy row and *Second opinion* change with no reload, and on a phone with the photo question open the question closes, nothing is sent, and a toast says why. **Hybrid AI's view**, which loads just after the first screen: if its file never arrived before the signal went, the tab says so, **Try again** asks again, and the view opens once the signal is back; the same for **Use a team laptop**, whose sheet loads on first use (a toast says it didn't load, and the next press fetches it again); and the installed PWA's service worker answers that retry from its precache. On a **first visit with no reload**, a toast says when Lantern is saved on the device (in English and Spanish, clear of the tour's button at 360×640, and not again on a reload or an update), and the service worker takes the page as soon as it is ready, so once the signal goes **Use a team laptop** opens and the on-device check runs from its precache; and a **deploy while a report is half filled** waits: the note, street and photo stay, a reload keeps the old version, and the new one shows when Lantern opens after every Lantern window has closed. After a deploy while Lantern is closed, the first open still shows the old version while it fetches the new one, which shows on the next open. On **Hosting's own config path** (no config built in, read from `/__/firebase/init.json`), a first visit and then a start with no signal at all, the service worker's own requests cut too, opens Lantern and assesses on-device; it showed the setup screen before Lantern kept a copy. Code that is gone since a new deploy (a 404, or Hosting's rewrite answering with the app's page) says to reload instead, and the saved report is there after the reload. Fails on any unexpected console error.
- **Walkthrough video (Playwright + ffmpeg):** records the whole story from a real browser with a CDP screencast: captions, a cursor, title cards, an optional voice-over (`LANTERN_VOICE=say:Samantha` on macOS), an `.srt` for YouTube subtitles and a chapter list. The same script films the demo build, the production build with the e2e fakes (`npm run video:harness`, which tests the live path here), or your own Chrome with real Gemini Nano (`npm run video:live`). By default it films the rescue cut: one trapped-person report from the door to the situation report, checking each claim on screen before it is said, with the Critical row in the queue by 0:30 and the whole film inside 1:30 (`LANTERN_CUT=long` films the full tour, inside 3:00). It fails on any page error and warns past each cut's limit. Unit tests keep each cut's voice-over inside it.
- **Demo e2e (Playwright, phone first):** the static demo build at 390×844 with touch and DPR 3, in light and dark. Covers no outside requests and no horizontal scroll, the whole **quick tour** (one-tap example, spotlight on the real buttons, the next-step pill, offline and back, the SITREP brought into view on a phone, the last step landing on the request log with the newest receipt open at 360×640, 390×844 and 1440×900 in both languages, or on the privacy ledger after a reload has cleared the log, receipts recap, hide and restore), the sample photo → on-device → redacted → synced flow, a **Spanish note** turned into an English report, offline and back, consent with no built-in model, the **team laptop** with real files between two browser profiles (and the demo playing both parts at 360×640, and **Try a sample request** at 360×640 in both languages), the model download, reset, a report saved offline assessed by itself after a reload (one request), **a phone's own user agent** (the demo starts as that phone, with no built-in AI, and one switch shows a laptop with Gemini Nano; a desktop browser keeps simulated Gemini Nano), the quick tour folding to its row when the tab bar is used, the result card's *Photos* fact never broken mid-phrase at 390, 360 and 320 px, the **printable SITREP** (a real PDF), and losing the network after one load. It also serves the demo from a sub-path **inside a sandboxed iframe** (with and without an opaque origin), where printing and downloads are blocked, and checks that the briefing and CSV are shown on screen instead. An **axe-core scan (WCAG 2.1 A/AA, plus 2.2's target size: 24 px, or enough space around a smaller target)** of every view and the About sheet, in dark and light, fails on any serious or critical issue; the Spanish walk and the sheet checks at 360×640 use the same rules. The **Spanish interface** test walks the whole flow in Spanish at 390 px (field, consent, Command, Hybrid AI, About). It fails on any English left on screen that isn't marked `lang="en"` (Lantern's reports and situation reports are English, so a screen reader reads them with an English voice), on horizontal scrolling, on a dialog wider than the screen and on axe issues. A Tab walk of every view at 390×844 and 360×640, in both languages, fails if a focused control sits under the phone's tab bar. At 320 px, in both languages, nothing may scroll sideways; and with WCAG 1.4.12's wider text spacing on each view, a saved report and the incident menu, nothing may scroll sideways, a report's street mustn't be cut, and the menu must have the whole name the header shortens.

</details>

## Project layout

```
src/
  ai/        router.ts (routing policy) · runner.ts (fallback/retry/defer, watchdog) · firebaseEngine.ts (AI Logic hybrid)
             engine.ts (the InferenceEngine both builds implement) · failures.ts (errors in plain words) · diagnostics.ts
             tasks.ts (prompts) · schemas.ts (JSON Schemas) · parse.ts (JSON repair) · policy.ts (Remote Config) · device.ts
             glance.ts (the "hybrid at a glance" picture, as data)
  app/       controller.ts (state, consent, redaction, ledger, outbox)
  boot/      firebase.tsx (the production build's wiring: Firebase services, FirestoreRepo, FirebaseEngine)
  demo/      boot.tsx (the demo build) · demoEngine.ts (scripted AI) · scripted.ts · demoRepo.ts (simulated sync) · seed.ts
  data/      model.ts · redact.ts · stats.ts (urgency, SITREP payload) · repo.ts (Firestore) · photos.ts (IndexedDB) · outbox.ts
  firebase/  config.ts · services.ts (App Check, AI, Firestore, Auth, Remote Config)
  map/       store.ts (offline tiles in Cache Storage, OpenFreeMap limits) · MapView.tsx (MapLibre, lantern:// protocol)
             street.ts (street and cross street from vector tiles, on the device) · tiles.ts · style.ts
  ui/        App · FieldView · CommandView · HybridView · FieldKit (Ready for the field) · parts · icons
             sdk/ (ui-sdk elements and the AI agent bridge, loaded after first paint)
  styles/    app.css (one set of colour, type and spacing tokens, dark and light, responsive, reduced motion)
             fonts/ (Atkinson Hyperlegible Next and Mono, latin subset, loaded after first paint)
tests/       unit · integration (real SDK) · ui (jsdom) · rules (emulator)
e2e/         Playwright harness, specs, fixtures
video/       story.ts (captions + voice-over) · walkthrough.spec.ts (screencast recorder: demo, harness, live)
scripts/     gallery.mjs (Devpost gallery and thumbnail) · glanceHtml.ts (draws the diagram for the gallery and the video)
firestore.rules · remoteconfig.template.json · firebase.json
```

## Limitations

- On-device AI needs desktop Chrome 148 or later on capable hardware (about 20 GB of free disk, and a GPU with more than 4 GB of memory or 16 GB of RAM). Mobile browsers use the cloud (with consent), save and wait, or hand the report to a team laptop by file; while it waits, the volunteer's own call (level and needs) is what the team ranks.
- Gemini Nano is small. Lantern keeps on-device prompts short and output schema-constrained, repairs near-miss JSON, and lowers confidence whenever it had to repair.
- Damage levels follow FEMA's four PDA categories (plus Lantern's own *Inaccessible* and *No damage*) as *suggestions* for trained people to confirm. Lantern is not an official FEMA tool.
- Automated tests simulate both models (no GPU in CI), so real model output will differ from the scripted test output.
- Command counts an incident's latest 500 reports and says so when there are more (there is no paging past them yet). Each volunteer's own reports, older ones too, stay in *My reports* and are still assessed when they can be.

## License

[Apache License 2.0](LICENSE). Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL), tiles by [OpenFreeMap](https://openfreemap.org) and © [OpenMapTiles](https://www.openmaptiles.org/); every map shows this credit. The Atkinson Hyperlegible Next and Mono fonts in `src/styles/fonts/` are © the Atkinson Hyperlegible Next and Mono Project Authors, under the SIL Open Font License 1.1 (the license files sit beside them).
