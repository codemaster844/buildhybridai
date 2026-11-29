# Lantern

**Tells disaster teams who to reach first, even with no signal.**

Lantern is an offline-first web app for volunteer damage-assessment teams. At each door, Gemini reads the volunteer's photo and note through **Firebase AI Logic hybrid inference**. It runs Gemini Nano on the device when it can, which sends 0 bytes and needs no signal, and Gemini in the cloud only when there is signal and someone says yes. Then Lantern's own code, not an AI, ranks every home by need, so the coordinator sees who to reach first.

**[Try it](https://lantern-7625c.web.app)** · **[Video (3 min)](https://youtu.be/<VIDEO-ID>)** · [Phone demo (scripted AI, no keys)](https://lantern-demo-7625c.web.app) · [Run it locally](#run-it-locally) · [Apache-2.0](LICENSE)

Built for **#BuildHybridAI 2026**, platform **Web (Chrome)**. It is an installable PWA that runs in Chrome on a laptop, a tablet or a phone.

![Hybrid at a glance: four AI tasks. Live extraction runs only on the device and is never sent. Photo triage prefers the device and stays on it until the volunteer says yes. A second opinion runs in the cloud and asks first. The situation report prefers the cloud and is drafted on the device when there is no signal.](docs/hybrid-at-a-glance.png)

<sub>The picture shows the default policy (`cloud_photo_policy = ask`). A unit test ([`tests/unit/glance.test.ts`](tests/unit/glance.test.ts)) checks every route in it against the app's router, so it can't drift from the code.</sub>

## Contents

- [Why Lantern](#why-lantern)
- [Try it in 2 minutes](#try-it-in-2-minutes)
- [What it does](#what-it-does)
- [In pictures](#in-pictures)
- [How Lantern uses Firebase AI Logic](#how-lantern-uses-firebase-ai-logic)
- [Run it locally](#run-it-locally)
- [Architecture](#architecture)
- [Privacy by design](#privacy-by-design)
- [Testing](#testing)
- [Project layout](#project-layout)
- [Limitations](#limitations)
- [License](#license)

## Why Lantern

After a flood, tornado or wildfire, local emergency managers and **CERT (Community Emergency Response Team)** volunteers go door to door. For example, the [Lowcountry CERT Standard Operations Guide](https://alert.charlestoncounty.org/departments/emergency-management/files/CERT-SOG.pdf) has its teams survey a neighborhood for damage, fires, gas leaks and medical emergencies. Each home is sorted into one of the four categories in FEMA's [Preliminary Damage Assessment pocket guide](https://www.fema.gov/sites/default/files/documents/fema_rd_pda-pocket-guide_07012025.pdf): *destroyed*, *major*, *minor* or *affected*. Those records decide where help goes first. The state also uses them as a basis for the Governor's request for federal help ([44 CFR § 206.33](https://www.law.cornell.edu/cfr/text/44/206.33)).

Three things make the job harder than it should be:

1. **There is no signal where it matters.** Five days after Hurricane Helene made landfall, 48.7% of the cell sites in North Carolina's affected counties were still out (707 of 1,452: [FCC status report, Oct 1, 2024](https://docs.fcc.gov/public/attachments/DOC-406055A1.pdf)). Cloud-only tools stall, and notes on paper wait to be typed up.
2. **The data is sensitive.** Photos of the inside of people's homes, names, and notes such as "uses an oxygen concentrator" should not be sprayed across third-party servers.
3. **Coordinators get a pile, not a picture.** Someone has to read every form to find the person who is trapped or who depends on powered medical equipment.

**What changes with Lantern.** Take the demo's example; it is fictional, like every report here. A volunteer types *Maria (78) on oxygen, smel gas by meter so didnt go in … no power since 6am*. Gemini reads it, and the name and the number become *[person]* and *[phone]* before anything syncs. First come, first served would put her 10th. Lantern's ranking ([`urgencyScore`](src/data/stats.ts#L93-L103)) adds up damage, needs and hazards with no AI and no network. It puts her 2nd and says why: *Power-dependent medical + Major damage + Gas leak*. In a night simulated from the demo's scripted reports, not field data, first come, first served leaves a Critical report 79th of 80, and Lantern lists all 40 Critical first ([how it is built](docs/SOURCES.md#6-one-bad-night-run-106-simulated-from-the-demos-scripted-reports)).

## Try it in 2 minutes

1. Open **[lantern-7625c.web.app](https://lantern-7625c.web.app)** in desktop **Chrome 148 or later**. There are no flags to set and no account to make.
2. Follow the **4-step quick tour** that opens on your first visit ([screenshot](docs/screenshots/13-first-visit-tour.png)).
   - Its first line, **See who to reach first, with sample reports**, adds 9 practice reports from two fictional teams.
   - **Assess an example** runs a note typed in a hurry at the door. The card shows where the read ran, what it found and why the home ranks where it does. It also shows the note with *[person]* and *[phone]* where the name and the number were.
3. **Lose the signal:** press **Go offline** (or turn off Wi-Fi) and assess another example. It still runs on the device and waits to sync, and **Back online** syncs it automatically.
4. **Open Command.** One line over the queue says where first come, first served would have put your report. **Preview exactly what the model receives** shows the input before **Generate** writes the situation report.
5. **Open Hybrid AI** to see the privacy ledger, the live route matrix, the Remote Config policy and a receipt for every request.

If Gemini Nano isn't downloaded yet, the tour has a one-click download. If this computer can't run it, the tour says so; the cloud path still works, and photos ask first.

<details>
<summary><b>Three more things to try</b>: a team laptop, the volunteer's own call, and Diagnostics</summary>

- **A phone with no built-in AI can borrow a teammate's laptop.** Go to Command → Hand off → **Try a sample request** → **Assess on this device**. Your Gemini Nano assesses a fictional teammate's photo and note without the cloud, and Lantern keeps nothing.
- **The volunteer's own call, with no signal and no built-in AI** (30 seconds):
  1. On **Hybrid AI**, set **Route override** to **Cloud** and turn on **Simulate offline**.
  2. Assess an example in **Field**. It is saved and waits.
  3. Press **Set the level yourself**, pick **Major** and **Person trapped**, then **Save my call**.
  4. Open **Command**. The queue ranks the report Critical and marks it *The volunteer's call at the door · awaiting AI*.
  5. Turn **Simulate offline** off and set the override back to **Auto**. Where this computer runs Gemini Nano, it assesses the waiting report on the device, and the card says whether the AI agrees with your call.
- **Diagnostics.** If something is slow or fails, Lantern says why in plain words. **Hybrid AI → Diagnostics** shows what this browser can run on the device. Its **on-device check** runs Lantern's prompt on this device's Gemini Nano.

</details>

### Where to look, criterion by criterion

| Criterion | In the code | In the app |
| --- | --- | --- |
| **Technological Implementation** | Four AI tasks, each with its own `InferenceMode`, picked per request by a pure router ([`router.ts`](src/ai/router.ts#L31-L43)). Every result names where it ran, from the SDK's `inferenceSource` ([`firebaseEngine.ts`](src/ai/firebaseEngine.ts#L152-L163)). The tests run the real SDK with only the model APIs simulated ([`firebaseEngine.test.ts`](tests/integration/firebaseEngine.test.ts#L78)). | **Hybrid AI → Request log**; **Command → Drill: lose the signal while it writes** |
| **Quality of the Idea** | Where the AI runs is the product. The read a home is ranked from runs on the device. The cloud sees a photo only after a yes, and it writes the team's report from de-identified lines ([`redact.ts`](src/data/redact.ts#L85), [`stats.ts`](src/data/stats.ts#L349)). The ranking is code, not an AI. | **Command → Preview exactly what the model receives** |
| **Design** | One card gives where the read ran, its time and bytes, the route not taken and why the home ranks ([`FieldView.tsx`](src/ui/FieldView.tsx#L898)). Then the queue's line and strip ([`CommandView.tsx`](src/ui/CommandView.tsx#L354-L373)). Dark and light themes, **Español**, 320 px phones to desktops, axe-checked ([`demo.spec.ts`](e2e/demo/demo.spec.ts)). | **Field → Assess an example** |
| **Potential Impact** | A home read with no signal joins the team's list by need once the signal returns. On a phone, the volunteer's own call is ranked while the report waits ([`stats.ts`](src/data/stats.ts#L93-L103)). **Hand off** gives an ICS 213 message and county files. [docs/SOURCES.md](docs/SOURCES.md) separates what is sourced from what is simulated. | **Command → Hand off** |

### What's live and what's scripted

- **The hosted app** calls the real models: Gemini Nano through Chrome's Prompt API where desktop Chrome can run it, and Gemini in the cloud through Firebase AI Logic. It also uses Firestore, Remote Config and App Check.
- **The phone demo** (and `npm run build:demo`) has no keys and no backend. [`DemoEngine`](src/demo/demoEngine.ts#L5-L15) scripts the AI in place of both models, following the rules of the four `InferenceMode` values, and sync is simulated. The screen says so: reads are labeled *Scripted AI* and times *(scripted)*. The router, runner, consent, redaction, receipts and ledger are the real app code.
- **The English for a Spanish note** is scripted in the demo. In the hosted app it comes from Gemini in the cloud, but it hasn't been run live yet.
- **The tests** run the real Firebase AI Logic SDK with only the browser's model API (`window.LanguageModel`) and the Gemini endpoint simulated. They check routes, fallbacks, consent, payloads and receipts, not what the real models write.

## What it does

Lantern has three views in one app.

### Field: the volunteer at the door

- **A photo and a note, read on the device.** Add up to 3 photos and a note. As you type, Gemini Nano picks out people, needs and hazards on the device. **Assess damage** returns:
  - a damage level (FEMA's four categories, or Lantern's own *Inaccessible*)
  - the structure type, hazards, needs, water line and occupants
  - a one-line summary and a confidence

  The card also says where the read ran, how long it took and how many bytes it sent. It shows the route it didn't take, and it explains the ranking.
- **Voice notes with no signal.** *Speak* uses Chrome's on-device speech recognition (the Web Speech API with `processLocally`), so the words become note text on the device and no audio is sent or saved ([`voice.ts`](src/ui/voice.ts)). Where Chrome can't recognize a language on the device, there is no *Speak* button.
- **Photos leave only after a yes.** A phone browser has no on-device model, so by default a phone asks before a photo goes to Gemini in the cloud. *Keep on device* is the first choice.
- **Location without signal.** GPS goes on each report as it starts, on a small street map with its accuracy. The street name comes from the saved map's own tiles, on the device (*Bradford Place near Glenside Avenue*, never a house number).
- **Ready for the field.** A checklist of what to do before losing signal, each item with the one tap that fixes it:
  - Lantern saved for offline
  - Gemini Nano downloaded
  - Chrome's speech pack
  - the area's street map
  - automatic GPS
  - every report sent
  - storage the browser keeps
- **No AI on this phone?** The volunteer can **set the level and needs themselves**, and the team ranks that call as soon as it syncs. Or the waiting reports go by file to a **team laptop**, whose Gemini Nano assesses them offline (see [Built for no signal](#built-for-no-signal)).
- **English or Español**, for notes and for the whole interface. Gemini Nano reads a Spanish note on the device, and the coordinator gets the assessment in English.

### Command: the coordinator

- A **priority queue** ranked by Lantern's own code, which adds needs, hazards and damage together. Someone trapped is always Critical. A line and a strip over the queue show where first come, first served would have put the top report.
- A **street map** of the geotagged reports, numbered as in the queue and colored by damage. With no signal, it is drawn from the device's saved copy.
- A **situation report (SITREP)** streamed from Gemini in the cloud, written from de-identified lines only. **Preview exactly what the model receives** shows every line first: *no photos, no names, no house numbers, no coordinates*.
- **Export CSV** for spreadsheets and GIS, a one-page **printable briefing** ([sample PDF](docs/sample-sitrep-briefing.pdf)), and **Hand off**, which gives an ICS 213 message and county files.
- **Practice reports** for anyone trying it alone: two fictional teams, marked *Sample*, kept in the browser and never uploaded.

### Hybrid AI: what ran where

- A **privacy ledger**: photos analyzed on the device vs sent to the cloud, bytes sent, median latency each way, and automatic fallbacks.
- A **live route matrix** that flips when you go offline, the **Remote Config** policy in force, and a **request log** with a receipt for every request.
- **Diagnostics**, with an **on-device check** that runs Lantern's prompt on this device's Gemini Nano.

### Built for no signal

- **Offline street maps.** Maps use [MapLibre GL](https://maplibre.org) with [OpenFreeMap](https://openfreemap.org)'s vector tiles of OpenStreetMap, with no API key.
  - *Save this area* keeps every tile from zoom 8 to 14, both map styles, icons and label fonts in Cache Storage. It stays within OpenFreeMap's limits for one download; a 2.6 km suburb is about 2 MB.
  - One file shares the saved areas with a teammate, and each part of a received file is checked before it is kept ([`pack.ts`](src/map/pack.ts)).
  - Lantern never prefetches from tile.openstreetmap.org, whose policy forbids it.
- **Reports sync through Firestore's offline cache.** Work done in a dead zone shows *waiting to sync* and uploads when the device reconnects. Photos stay in IndexedDB on the device that took them.
- **A team laptop for a whole shift.** Most volunteers carry phones, and phones don't have Gemini Nano yet, but a laptop at base does.
  1. On the phone, *Team laptop (N)* puts every report still waiting for an assessment into one file (photos and notes, at most 30 reports).
  2. On the laptop, *Command → Hand off → Import a file → Assess all on this device* runs Gemini Nano through them one after another, offline. Or *Watch a folder* picks up every file that lands in Downloads and writes the results beside it.
  3. Back on the phone, *Open the results* applies them all. Each note is redacted on the phone, and the reports sync as usual.

  Nothing goes to the cloud, and the results file has no photos and no note text. Both files are parsed field by field ([`teamAssess.ts`](src/data/teamAssess.ts)).

## In pictures

![With no signal, Gemini Nano on a laptop assesses a home on the device, 0 B sent; on a phone, cloud Gemini's situation report from de-identified lines.](docs/gallery/01-lantern-hero.jpg)

![Every AI request shows where it ran and why: Hybrid AI's request log, each request's route receipt with where it ran, how long it took and the bytes sent.](docs/gallery/03-every-request-explained.jpg)

<details>
<summary><b>Four more:</b> a photo leaves only after a yes · the coordinator's queue and exactly what the cloud receives · offline and in Spanish · when the signal drops mid-report</summary>

![With no on-device model, Lantern asks before a photo goes to the cloud: keep it on the device and assess later, send it once, or allow it for this session.](docs/gallery/04-photos-need-a-yes.jpg)

![For the coordinator: the top of the priority queue, and exactly what cloud Gemini receives for the situation report: no photos, no names, no house numbers.](docs/gallery/05-coordinator-sitrep.jpg)

![Offline, in English or Spanish: with no signal the AI runs on the device, and a Windows tablet shows a report in Spanish.](docs/gallery/06-offline-and-spanish.jpg)

![The signal drops mid-report: a drill cuts the cloud's stream and Gemini Nano on the laptop redrafts the situation report; on a phone, a busy cloud (429) is said plainly, and the report is saved and retried automatically.](docs/gallery/07-built-for-real-hardware.jpg)

</details>

<sub>Whole screens: [Field](docs/screenshots/02-field-on-device-result.png), [Command](docs/screenshots/03-command-sitrep.png), [Hybrid AI](docs/screenshots/04-hybrid-inspector.png), [a Windows tablet offline, in Spanish](docs/screenshots/18-tablet-offline-spanish.png), [a phone's photo question](docs/screenshots/11-mobile-consent.png) and [the printable briefing](docs/screenshots/sitrep-briefing-print.png). The gallery is composed from Playwright screenshots of fictional incidents, with Gemini Nano simulated (`npm run gallery`).</sub>

## How Lantern uses Firebase AI Logic

Hybrid inference is the core of Lantern, not a fallback. Each AI task has its own `InferenceMode`, picked per request by a pure router ([`router.ts`](src/ai/router.ts#L31-L43)):

| Task | Input → output | Route (`InferenceMode`) | Why |
| --- | --- | --- | --- |
| **Live extraction** | note → people, needs, hazards, names (JSON) | `ONLY_ON_DEVICE`, never sent | It runs on every pause in typing, and only on-device is instant, free and private enough. |
| **Photo triage** | photos + note → assessment (JSON) | `PREFER_ON_DEVICE`, held at `ONLY_ON_DEVICE` until the volunteer says yes to the cloud | Private, and works with no signal. On a phone it runs `ONLY_IN_CLOUD` after a yes. With no yes or no signal, the report is saved and waits. |
| **Second opinion** | photos + note → assessment (JSON) | `ONLY_IN_CLOUD`, after a yes | A larger model for a low-confidence read. It adds what it finds and never replaces the level. |
| **Situation report** | de-identified lines → streamed Markdown | Cloud first (`ONLY_IN_CLOUD`), with Lantern's own fallback to `ONLY_ON_DEVICE` | A bigger model and longer context. With no signal, or a cloud that fails or breaks off mid-stream, Gemini Nano on the laptop redrafts it. |
| **Who to reach first** | the assessments → the queue's order | **No AI** | Lantern's own ranking code, on the device, with no network ([`stats.ts`](src/data/stats.ts#L93-L103)). |

**Where it is in the code:**

- [`src/firebase/services.ts`](src/firebase/services.ts) starts App Check first, then calls `getAI(app, { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: true })`.
- [`src/ai/firebaseEngine.ts`](src/ai/firebaseEngine.ts) makes one `getGenerativeModel` per task, then calls `generateContent` or `generateContentStream`. It reads the SDK's `inferenceSource` into every receipt.
- [`src/ai/router.ts`](src/ai/router.ts) picks each request's mode.
- [`src/ai/runner.ts`](src/ai/runner.ts) adds the fallbacks, watchdogs and retries.
- [`src/ai/policy.ts`](src/ai/policy.ts) reads the team's policy from Remote Config.

Each task gets one hybrid model, with the same JSON Schema and system prompt on both sides:

```ts
getGenerativeModel(ai, {
  mode,                                   // chosen per request by the router
  onDeviceParams: {
    createOptions: {
      expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }],   // ['en', 'es'] for a Spanish note
      expectedOutputs: [{ type: 'text', languages: ['en'] }],
      initialPrompts: [{ role: 'system', content: [{ type: 'text', value: system }] }],
    },
    promptOptions: { responseConstraint: TRIAGE_SCHEMA },     // structured output on the device
  },
  inCloudParams: {
    model: 'gemini-3.5-flash-lite',       // from Remote Config
    systemInstruction: system,
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: TRIAGE_SCHEMA },
  },
});
// …then generateContent / generateContentStream, and response.inferenceSource
// ('on_device' | 'in_cloud') fills the route receipt and the privacy ledger.
```

The on-device model downloads only after a click, as Chrome requires. **Hybrid AI → Enable on-device AI** calls `model.initializeDeviceModel(onProgress)` and shows its progress.

**On the real models, as in the video:**

- Gemini Nano in desktop Chrome reads a note and a photo in 9.8 s on the device, with 0 B sent.
- The cloud's second opinion takes 2.6 s after a yes.
- A team laptop assesses 3 waiting phone reports in 57 s, offline.

### SDK details Lantern handles

We read the Firebase JS SDK source (firebase 13.3 / `@firebase/ai` 3.1) and designed around what we found:

- **`PREFER_ON_DEVICE` silently uses the cloud when the device model isn't ready.** For photos without consent, the router uses `ONLY_ON_DEVICE`, so a photo can never leave by accident. An exhaustive unit test enforces this.
- **On-device ignores `systemInstruction`.** The system prompt goes into `initialPrompts` as well.
- **`responseConstraint` is fixed per model instance.** Lantern caches one model per task, mode and cloud model.
- **`PREFER_ON_DEVICE` doesn't retry in the cloud when the on-device call throws.** Lantern's runner adds a fallback that is checked against the policy and consent, and counts it in the ledger.
- **`PREFER_IN_CLOUD` falls back to the device on a network or HTTP error, but not on a timeout or a stream that breaks partway, and its failed cloud leg never reaches the app.** So Lantern runs cloud first as `ONLY_IN_CLOUD`, with its own fallback to `ONLY_ON_DEVICE`, and both legs show in the receipt. Tests against the real SDK cover each case.
- **The on-device model accepts only JPEG and PNG.** Every photo is re-encoded on the device to a JPEG of at most 1024 px, which also strips EXIF and GPS metadata.
- **On-device quota or context errors.** The runner retries with a smaller input (fewer images, or fewer SITREP lines) before giving up.
- **Hybrid mode checks `LanguageModel.availability(createOptions)`, and those options include the input languages.** If a device can't take Spanish, `PREFER_ON_DEVICE` would quietly send a Spanish note and its photo to the cloud. Lantern probes the device with exactly the options each request declares, and the router asks before any photo leaves. A unit test keeps the probe and the requests in step.

### Built for real hardware

<details>
<summary>How Lantern handles slow models, busy clouds and half-finished downloads, in plain words</summary>

- **The SDK passes no `AbortSignal` or timeout to Chrome's model**, so a stuck GPU would spin forever. The runner races every on-device leg against a watchdog (`device_timeout_s` in Remote Config, 90 s by default; streams reset it on every chunk). Then it falls back as policy and consent allow, or saves the report for a retry. Cloud calls get a 60 s timeout instead of the SDK's 180 s.
- **The first Gemini Nano request after Chrome starts loads the model into memory.** A run panel says where the work is happening and for how long. After 8 s it explains the slow first run, and after 12 s it offers **Save for later** ([screenshot](docs/screenshots/19-tablet-slow-first-run.png)).
- **Errors in plain words.** [`failures.ts`](src/ai/failures.ts) turns Firebase AI Logic errors and Chrome's DOMExceptions into one sentence in English or Spanish, with a fix. It covers a 429 with `RetryInfo`, App Check 401/403, AI Logic not enabled, model or region problems, 5xx, timeouts and safety blocks. Nothing raw reaches the screen or Firestore.
- **Temporary failures retry automatically**, from 30 s doubling to 5 min, never sooner than the server's `RetryInfo`, and the card counts down to the next try ([screenshot](docs/screenshots/15-mobile-busy-cloud.png)). Problems that waiting can't fix say so instead.
- **Downloads.** If the page loads while Chrome is already downloading the model, Lantern follows it with live progress and no click. It explains 100 % ("unpacking and loading"), a download stalled for 45 s, and a refused download.
- **Diagnostics** builds a copyable report. It covers what this browser can run on the device (text, Spanish and image input probed separately), download state, App Check, the last cloud problem, policy sources and the last 16 requests. It never includes notes, names, photos or places, and a test checks that.

In the phone demo, Hybrid AI → **Simulate trouble** stages a 429 or a slow first run, so you can watch this without real hardware.

</details>

### Route receipts and the privacy ledger

Every AI request leaves a **route receipt** with:

- the planned mode, and where it actually ran (`inferenceSource`)
- each attempt and fallback, and the latency
- the photos sent, and the bytes sent to the cloud (the request body as Firebase AI Logic sends it, held to the byte by a test against the real SDK)

Receipts add up in the **privacy ledger**, for example *12 photos analyzed on this device · 0 sent to the cloud · 0 B*. A request the cloud refused still counts as sent, because it left the device; over-reporting is the safe side.

### Policy from Remote Config (no redeploy)

The router takes its policy from **Firebase Remote Config**, with real-time updates through `onConfigUpdate`.

- A change that lands while Gemini Nano is working counts too: before a fallback would carry photos to the cloud, the runner checks the rules as they are then.
- The device's on-device capability is sent as a custom signal (`device_ai`), so a rollout can target device classes.
- The template is [`remoteconfig.template.json`](remoteconfig.template.json), and a unit test checks it matches the code's defaults.

| Key | Default | Meaning |
| --- | --- | --- |
| `triage_mode` | `prefer_on_device` | Preferred route for photo triage (consent still applies) |
| `sitrep_mode` | `prefer_in_cloud` | Preferred route for situation reports (run as `ONLY_IN_CLOUD` with Lantern's own fallback, see above) |
| `cloud_photo_policy` | `ask` | `ask` / `allow` / `never` for photos going to the cloud |
| `live_extract_enabled` | `true` | Live on-device extraction while typing |
| `runtime_fallback` | `true` | Retry in the other location when a run fails |
| `second_opinion_at` | `low` | Suggest a cloud second opinion at this confidence |
| `cloud_model` / `sitrep_cloud_model` | `gemini-3.5-flash-lite` | Cloud models |
| `max_device_sitrep_items` / `max_cloud_sitrep_items` | `30` / `200` | SITREP detail lines per route |
| `cloud_calls_per_session` | `60` | Client-side cap on cloud calls (App Check is the real gate) |
| `extract_debounce_ms` | `700` | Pause in typing before live extraction runs |
| `device_timeout_s` | `90` | An on-device request with no output for this long is stopped, then falls back or waits for a retry |

### Other Firebase products

- **App Check** starts before anything else, with reCAPTCHA Enterprise (Google Cloud Fraud Defense) in production and a debug token on localhost. Firebase AI Logic requests carry limited-use App Check tokens.
- **Cloud Firestore** runs with a persistent multi-tab local cache: offline writes, live sync, and a per-report *waiting to sync* status. **Security rules** reject photo fields, raw notes and names, and are tested on the emulator.
- **Firebase Authentication** uses anonymous sign-in, so the rules can tie each report to its author and teammates can verify reports.
- **Firebase Hosting** serves the installable PWA, which works offline from the first visit once its files are saved. A new version waits until every Lantern window is closed, so a deploy never reloads a half-filled report. The web config comes from Hosting's `/__/firebase/init.json`, so no config is committed.

## Run it locally

### The demo, with no Firebase project

You need Node.js 22.12 or later (or 20.19+), and no keys or account:

```bash
npm install
npm test                                     # unit, integration (real SDK) and UI tests
npm run build:demo && npm run preview:demo   # the phone demo at http://localhost:4174 (scripted AI)
```

### With your own Firebase project

**You need:**

- Node.js 22.12 or later
- a Firebase project on the free Spark plan
- for on-device AI, desktop Chrome on hardware that meets [Chrome's built-in AI requirements](https://developer.chrome.com/docs/ai/get-started)

Without on-device AI, Lantern still works: it uses the cloud with consent, or saves the report and waits.

1. **Install.**
   ```bash
   git clone https://github.com/codemaster844/buildhybridai.git lantern && cd lantern
   npm install
   ```
2. **Set up Firebase** in the console (about 10 minutes):
   - Create a project, then go to **Build → AI Logic → Get started** with the **Gemini Developer API**.
   - Go to **Firestore → Create database** (production mode), and **Authentication → Sign-in method → Anonymous → Enable**.
   - Register a web app in **Project settings → Your apps → Web app**.
   - Go to **App Check → Apps** and register the web app with **Fraud Defense (formerly reCAPTCHA Enterprise)**. Its site key must come from the same Google Cloud project: enable the reCAPTCHA Enterprise API, and create a score-based web key for `<project-id>.web.app`, `<project-id>.firebaseapp.com` and `localhost`. Then go to **APIs → Firebase AI Logic → Enforce**.
3. **Configure.**
   - Run `cp .env.example .env.local`, and paste in the web app's config and the reCAPTCHA site key.
   - For local development, set `VITE_APPCHECK_DEBUG=true` and open the app once. Then add the debug token it prints under **App Check → Apps → ⋮ → Manage debug tokens**.
4. **Turn on on-device AI.** Use Chrome 148 or later, where the Prompt API with image input and structured output is on by default. On an older Chrome, enable `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input` and relaunch.
5. **Run.** Run `npm run dev`, open <http://localhost:5173>, and click **Download Gemini Nano** in the quick tour (or **Hybrid AI → Enable on-device AI**). `chrome://on-device-internals` shows the model's status.

### Deploy to Firebase Hosting

```bash
npx firebase login
npx firebase use --add          # pick your project
npm run deploy                  # build, then Hosting + Firestore rules, then the Remote Config template
```

- **Deploy with `.env.local` in place.** A build without it has no reCAPTCHA key, so its cloud calls are refused once App Check is enforced. Also add your Hosting domain to the reCAPTCHA key's allowed domains.
- **No debug token ships.** `npm run deploy` builds without `VITE_APPCHECK_DEBUG`, and Hosting's predeploy check ([`scripts/check-hosted-build.mjs`](scripts/check-hosted-build.mjs)) stops any deploy whose build still holds a debug token.
- **The Remote Config template goes out last, on its own.** If only that part fails, the site is live on the built-in defaults, and `npm run deploy:config` tries again.

## Architecture

```mermaid
flowchart LR
  subgraph Device["Browser (Chrome) — PWA"]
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

The production build makes a `FirebaseEngine` in [`boot/firebase.tsx`](src/boot/firebase.tsx#L77). The demo build swaps in `DemoEngine` and a simulated Firestore in [`demo/boot.tsx`](src/demo/boot.tsx#L114-L115), and keeps the rest.

How a photo triage request is routed ([`router.ts`](src/ai/router.ts#L153-L203)):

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

## Privacy by design

- **Photos never leave the device without a yes.** By default (`cloud_photo_policy = ask`), the volunteer decides, per request or per session, and the default button is *Keep on device*. A team can set a standing yes in Remote Config (`allow`) or forbid it (`never`). Photos are never written to Firestore or Cloud Storage.
- **Names are removed before anything is stored, synced or sent to the cloud.** Lantern combines the names the on-device model finds with local rules for phone numbers, emails, ID numbers, house numbers and the "Maria (78)" convention. The stored note is the redacted one, and so is the AI's summary. A report whose names can't be found yet is held on the device until they can.
- **A team laptop gets photos only by file, after a person makes it.** The laptop assesses with Gemini Nano on a fixed on-device route, keeps nothing, and sends back a result with no photos and no note.
- **Maps carry no report.** A tile request names a map square, as any web map does, and is answered from the saved copy when there is one. Coordinates go only to the team's own Firestore, never to a cloud model.
- **Voice notes stay on the device.** *Speak* runs only Chrome's on-device recognizer, and the audio is never stored or sent.
- **The SITREP's input is de-identified by construction.** It has counts plus one line per report (level, structure, street, needs, hazards, a short summary), and you can preview it before sending.
- **The Firestore rules enforce this on the server:** no `photos`, `note` or `personalNames` fields, no impersonation, and no listing other incidents. The rules are tested on the emulator.
- **AI agents get the same rules.** Lantern's controls are [ui-sdk](https://ui-sdk.dev) components, so an agent can use the app through ui-sdk's agent bridge (WebMCP `snapshot` / `query` / `act` tools, or `lanternAgent` in DevTools). It can write a note, assess a house and generate the SITREP. It can never send a photo to the cloud, because those steps fail with *Needs a person*, and it reads the note back only as `[redacted]`.
- **AI assists; people decide.** Every result has *Looks right / Correct level*, and low-confidence results suggest a second opinion. The footer says Lantern supports trained assessors and official procedures, and never replaces them.

## Testing

```bash
npm test             # unit + integration + UI (Vitest, jsdom)
npm run test:rules   # Firestore security rules on the emulator (needs Java 11+)
npm run typecheck    # app + e2e TypeScript
npx playwright install chromium
npm run test:e2e     # end to end on the production build in Chromium
npm run test:demo    # the static phone demo: flows, Spanish, print, offline, axe accessibility
npm run screenshots  # regenerates docs/screenshots/*.png on the Firestore emulator (needs Java 11+)
npm run gallery      # composes the gallery images (docs/gallery/*.jpg) from them
npm run video        # a captioned walkthrough video of the demo build, in docs/video/ (needs ffmpeg)
npm run video:live   # the same walkthrough, recorded in your Chrome with real Gemini Nano (VIDEO_SCRIPT.md)
# No Playwright browser download? Point CHROMIUM_PATH at any Chromium binary:
# CHROMIUM_PATH=/path/to/chromium npm run test:e2e
```

- **Unit:**
  - the router, with an exhaustive check that photos never route to the cloud without consent
  - the runner: fallbacks, shrink-and-retry and defer
  - the policy parser and the Remote Config template
  - JSON repair, redaction, urgency ranking, the SITREP payload and the ledger
- **Integration:** the **real Firebase AI Logic browser SDK**, against a simulated `window.LanguageModel` and an intercepted Gemini endpoint. It checks what the SDK hands the on-device model, the cloud payload, streaming, download progress, and the SDK's own fallbacks and the cases they miss.
- **UI:** the full app in jsdom: on-device assessment with redaction, live chips, the consent dialog, SITREP streaming with the payload preview, the route matrix going offline, the model download and the quick tour. Any `console.error` fails the test.
- **AI agents:** an agent fills in and assesses a house, switches views and writes the SITREP through ui-sdk's bridge, but only ever sees `[redacted]` for the note. The photo-consent controls fail with *Needs a person*.
- **End to end (Playwright):** the production build in Chromium, with Gemini Nano simulated. It covers:
  - the on-device flow with zero cloud requests
  - consent and a redacted cloud payload
  - airplane mode, and a busy cloud (429)
  - a reload in the middle of the model download
  - the installed PWA reloading with no network
  - a team-laptop round trip between two browser profiles
  - a Remote Config policy arriving live through the real SDK
- **Phone demo (Playwright, phone first):** the demo build at 390×844 in light and dark. It covers:
  - the whole quick tour
  - a Spanish walk that fails on any English left on screen
  - no horizontal scroll down to 320 px
  - a Tab walk of every view
  - an axe-core scan (WCAG 2.1 A/AA and 2.2 target size) of every view
- **Rules:** the Firestore emulator, including the documents the app itself writes through its own controller.
- **Real-hardware failures:** every Firebase AI Logic and Prompt API error Lantern knows of maps to a cause and a sentence in both languages. The watchdog, stop and timeouts are tested with fake timers. The real SDK is run against a 429 with `RetryInfo`, an App Check 401, a safety block and a cloud that never answers.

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
  map/       store.ts (offline tiles in Cache Storage) · MapView.tsx (MapLibre) · street.ts (street names from tiles, on the device)
  ui/        App · FieldView · CommandView · HybridView · FieldKit (Ready for the field) · parts · icons
             sdk/ (ui-sdk elements and the AI agent bridge, loaded after first paint)
  styles/    app.css (one set of color, type and spacing tokens, dark and light, responsive, reduced motion) · fonts/
tests/       unit · integration (real SDK) · ui (jsdom) · rules (emulator)
e2e/         Playwright harness, specs, fixtures
video/       story.ts (captions + voice-over) · walkthrough.spec.ts (screencast recorder)
scripts/     gallery.mjs (gallery and thumbnail) · glanceHtml.ts (draws the hybrid diagram)
firestore.rules · remoteconfig.template.json · firebase.json
```

[docs/SOURCES.md](docs/SOURCES.md) gives the source for every real-world figure and quote in Lantern's write-ups, and says what is simulated.

## Limitations

- On-device AI needs desktop Chrome 148 or later on capable hardware: about 20 GB of free disk, and a GPU with more than 4 GB of memory or 16 GB of RAM. Phone browsers use the cloud with consent, save the report and wait, or hand it to a team laptop. While a report waits, the team ranks the volunteer's own call.
- Gemini Nano is small. Lantern keeps on-device prompts short and output schema-constrained, repairs near-miss JSON, and lowers the confidence whenever it had to repair.
- Damage levels follow FEMA's four PDA categories (plus Lantern's own *Inaccessible* and *No damage*), as suggestions for trained people to confirm. Lantern is not an official FEMA tool.
- Automated tests simulate both models (there is no GPU in CI), so real model output will differ from the scripted test output.
- Command counts an incident's latest 500 reports, and says so when there are more.

## License

[Apache License 2.0](LICENSE).

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL), with tiles by [OpenFreeMap](https://openfreemap.org) and © [OpenMapTiles](https://www.openmaptiles.org/). Every map shows this credit.
- The Atkinson Hyperlegible Next and Mono fonts in `src/styles/fonts/` are © the Atkinson Hyperlegible Next and Mono Project Authors, under the SIL Open Font License 1.1. Their license files sit beside them.
