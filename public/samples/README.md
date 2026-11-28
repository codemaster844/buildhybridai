# Sample photos

Judges without a damaged house handy can try Lantern with sample photos: every file listed in `manifest.json`
becomes a "Try a sample" button in the Field view, and the quick tour's *Assess an example* and *Use another example* use the first two
(flooded home, then tree on roof), so keep that order. The flood note is typed the way a volunteer types at the door, on
purpose (run 84): typos, *2ft* beside *60cm?*, a name and a phone number to redact, the gas in mid-sentence.

## What ships now: three drawings

| File | Shows (the manifest's `hint`) | Source | Licence |
| --- | --- | --- | --- |
| `illustration-flood.jpg` | Floodwater about 2 ft up the walls; gas meter just above it; a pole's line drooping (power out) | Drawn by `scripts/make-fixtures.py` | Apache-2.0, like the repo |
| `illustration-tree-on-roof.jpg` | An oak fallen across the roof, the roof caved in under it, a cracked wall, a power line down on the driveway | Drawn by `scripts/make-fixtures.py` | Apache-2.0 |
| `illustration-roof-shingles.jpg` | Shingles missing in patches with the underlayment showing, two broken windows, the structure intact | Drawn by `scripts/make-fixtures.py` | Apache-2.0 |

No real people or places. The labels say *(drawing)*. Each sample also has an `area`, a made-up street with a house number (*412 Elm Street*), filled in with the note so the report, the queue and the cloud payload show the street with the number cut (*Elm Street*). The script writes the same three files to
`e2e/fixtures/` (the browser tests upload those). Run 14 (Nov 16 2026) redrew them: a house seen from the
corner, the damage each note describes, in the middle of the frame where thumbnails crop. Each is 960×720
and 43–56 KB (about 150 KB for the three, fetched when the Field view opens so they work offline; the
old flat drawings were 58 KB in all).

## Why not real photos yet

Real public-domain photos would make a better demo, for example FEMA's on Wikimedia Commons (works of the
US federal government are public domain in the US, 17 U.S.C. § 105). They could not be fetched from the
build box on Nov 16 2026: its network proxy refuses wikimedia.org, fema.gov, noaa.gov, weather.gov,
usgs.gov, nps.gov, nasa.gov, dvidshub.net, loc.gov, archives.gov, Openverse and Flickr. Copies elsewhere
(GitHub, S3) were not used, because their licence can't be checked against the source's own page.

## Swapping in real photos (three files and their pages; the swap is one commit)

1. Pick three photos that match the three notes (a flooded house from the outside, a tree on a roof, missing
   shingles), for example from https://commons.wikimedia.org/wiki/Category:Photographs_by_FEMA. On each
   file's page, check the *Licensing* box says public domain (or CC BY / CC BY-SA, which need credit), and
   note the author and the page URL. No people's faces, house numbers or street signs readable.
2. Resize each to 960 px wide, like the drawings, and under about 150 KB. The Field view fetches all three
   on a first visit so they work offline (about 150 KB for the three drawings), and Lantern re-encodes a
   photo to 1024 px anyway.
3. The swap reaches past this folder. On Nov 18 2026 the earlier steps here were followed
   on a scratch copy with three stand-in photos. Changing `file` in `manifest.json` and dropping *(drawing)*
   from the labels stopped the video recorder (`video/walkthrough.spec.ts` clicks *Flooded home (drawing)*)
   and most browser tests, which find the samples by those labels. Diagnostics' on-device check lost its
   reference too: `src/ai/selfcheck.ts` keys each sample's level and names by file name, so it read *0 of 0
   at the reference level*. With the tests' labels made suffix-free, the rest passed (the demo suite, the
   film, perf). So one commit changes, together:
   - the three files and `manifest.json`: each `file`, and the labels without *(drawing)* / *(dibujo)*.
     Keep the order and the notes. The demo's simulated AI answers from each sample's `note` and `hint`, so
     make the `hint` say what the new photo shows;
   - `SELF_CHECK_REFERENCE` in `src/ai/selfcheck.ts`, and the sample labels in `e2e/`,
     `video/walkthrough.spec.ts` and `tests/unit/selfcheck.test.ts`;
   - the words that call the samples drawings: Hybrid AI's on-device check (`src/ui/HybridView.tsx`), the
     team laptop's practice line (`src/ui/TeamLaptop.tsx`), the demo's About (`src/ui/Demo.tsx`), this
     README, the main README and VIDEO_SCRIPT;
   - the table below (the credit the licence asks for), and a *Photo credits* line under *License* in the
     main README:

     | File | Title | Author | Source page | Licence |
     | --- | --- | --- | --- | --- |
     | | | | | |

4. Then `npm test`, `npm run test:demo`, `npm run test:e2e` and one `npm run video`, and look at
   `docs/screenshots/phone-demo*.png`.
