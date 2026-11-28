/**
 * Local, deterministic PII redaction.
 *
 * Runs on the device before anything is stored in Firestore or sent to the cloud.
 * Regexes catch structured identifiers (phones, emails, SSNs, house numbers); person names come
 * from the on-device model's `personalNames` output (on-device NER), plus honorific patterns.
 */

export interface RedactionResult {
  text: string;
  counts: { phone: number; email: number; id: number; houseNumber: number; name: number };
}

const PHONE = /(?<!\w)(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\w)/g;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
// "123 Main St", "45B Elm Avenue", "1200 W. Oak Rd" -> keep the street, drop the number.
const SUFFIXES = [
  'st', 'street', 'ave', 'avenue', 'rd', 'road', 'blvd', 'boulevard', 'ln', 'lane', 'dr', 'drive', 'ct', 'court',
  'pl', 'place', 'way', 'ter', 'terrace', 'pkwy', 'parkway', 'cir', 'circle', 'hwy', 'highway',
];
// Case-insensitive suffix ("St", "st", "ST") while street names stay capitalized words.
const STREET_SUFFIX = `(?:${SUFFIXES.map((s) => `[${s[0].toUpperCase()}${s[0]}](?:${s.slice(1)}|${s.slice(1).toUpperCase()})`).join('|')})`;
const STREET_NAME = String.raw`(?:(?:[NSEW]\.?\s+)?(?:\d{1,3}(?:st|nd|rd|th)\s+|(?:[A-Z][a-z]+\s+){1,3}))`;
const HOUSE_NUMBER = new RegExp(String.raw`\b\d{1,6}[A-Z]?(?=\s+` + STREET_NAME + STREET_SUFFIX + String.raw`\b)`, 'g');
// Names may carry accents (María, Ángel, Peña), so these use Unicode letter classes. JS \b is
// ASCII-only, hence the explicit "not after a letter" lookbehind.
const NOT_AFTER_LETTER = String.raw`(?<![\p{L}\p{N}_])`;
const NAME_WORD = String.raw`\p{Lu}[\p{Ll}'’-]+`;
const HONORIFICS = ['Mr', 'Mrs', 'Ms', 'Miss', 'Dr', 'Mx', 'Sr', 'Sra', 'Srta', 'Don', 'Doña', 'Dña', 'Dra'];
const HONORIFIC_NAME = new RegExp(String.raw`${NOT_AFTER_LETTER}(?:${HONORIFICS.join('|')})\.?\s+${NAME_WORD}(?:\s+${NAME_WORD})?`, 'gu');
// The field convention "Maria (78)" / "María López (78)": a capitalized name followed by an age.
const NAME_AGE = new RegExp(String.raw`${NOT_AFTER_LETTER}${NAME_WORD}(?:\s+${NAME_WORD})?(?=\s*\(\d{1,3}\))`, 'gu');
// Spanish addresses put the number last: "Calle Olmo 412", "Avenida del Parque n.º 18".
const ES_STREET = String.raw`(?:[Cc]alle|[Aa]venida|[Aa]vda?\.|[Cc]amino|[Cc]arretera|[Pp]aseo|[Cc]allej[oó]n)`;
const ES_HOUSE_NUMBER = new RegExp(
  String.raw`(${ES_STREET}\s+(?:(?:de|del|la|las|los|el)\s+)*(?:${NAME_WORD}\s+){0,2}${NAME_WORD}\s+(?:n\.?\s?[ºo°]\.?\s*)?)\d{1,5}[A-Z]?(?![\p{L}\p{N}])`,
  'gu',
);

// The same patterns with their lookahead context consumed: a cut must not fall between a name and
// its "(78)", or a house number and its street, or the kept part would no longer match.
const HOUSE_NUMBER_SPAN = new RegExp(String.raw`\b\d{1,6}[A-Z]?\s+` + STREET_NAME + STREET_SUFFIX + String.raw`\b`, 'g');
const NAME_AGE_SPAN = new RegExp(String.raw`${NOT_AFTER_LETTER}${NAME_WORD}(?:\s+${NAME_WORD})?\s*\(\d{1,3}\)`, 'gu');
const SPAN_PATTERNS = [EMAIL, SSN, PHONE, HOUSE_NUMBER_SPAN, ES_HOUSE_NUMBER, HONORIFIC_NAME, NAME_AGE_SPAN];

/**
 * `text` cut to at most `max` UTF-16 units, "…" included, for text that is redacted AFTER the cut
 * (a team-laptop request's note): at a space, and never inside anything redact() matches, so half a
 * phone number, an email cut before its @-domain or "Rosa (8" can't slip past the patterns.
 */
export function cutForRedaction(text: string, max: number): string {
  if (text.length <= max) return text;
  const spans: [number, number][] = [];
  for (const re of SPAN_PATTERNS) for (const m of text.matchAll(re)) spans.push([m.index, m.index + m[0].length]);
  const outsideMatches = (end: number) => {
    for (let moved = true; moved; ) {
      moved = false;
      for (const [s, e] of spans) if (s < end && end < e) (end = s), (moved = true);
    }
    return end;
  };
  const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);
  let end = outsideMatches(max - 1);
  const anyCut = end;
  for (let moved = true; moved && end > 0; ) {
    const before = end;
    while (end > 0 && !isSpace(text[end - 1]) && !isSpace(text[end])) end--;
    end = outsideMatches(end);
    moved = end !== before;
  }
  if (end === 0) {
    // One unbroken run of 4,000 characters: cut outside the matches only, never inside an emoji.
    end = anyCut;
    const c = text.charCodeAt(end - 1);
    if (c >= 0xd800 && c <= 0xdbff) end--;
  }
  return `${text.slice(0, end).trimEnd()}…`;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redact(input: string, names: string[] = []): RedactionResult {
  const counts = { phone: 0, email: 0, id: 0, houseNumber: 0, name: 0 };
  let text = input;

  text = text.replace(EMAIL, () => (counts.email++, '[email]'));
  text = text.replace(SSN, () => (counts.id++, '[id]'));
  text = text.replace(PHONE, () => (counts.phone++, '[phone]'));
  text = text.replace(HOUSE_NUMBER, () => (counts.houseNumber++, '#'));
  text = text.replace(ES_HOUSE_NUMBER, (_m, street: string) => (counts.houseNumber++, `${street}#`));
  text = text.replace(HONORIFIC_NAME, () => (counts.name++, '[person]'));
  text = text.replace(NAME_AGE, () => (counts.name++, '[person]'));

  // Longest names first so "Maria Lopez" is replaced before "Maria".
  const uniqueNames = [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= 2))].sort((a, b) => b.length - a.length);
  for (const name of uniqueNames) {
    // Also redact each part of a multi-word name ("Maria Lopez" -> "Maria", "Lopez") when capitalized.
    const variants = [name, ...name.split(/\s+/).filter((p) => p.length >= 3 && /^\p{Lu}/u.test(p) && !HONORIFICS.includes(p.replace(/\.$/, '')))];
    for (const v of variants) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}_\\[])${escapeRegex(v)}(?![\\p{L}\\p{N}_\\]])`, 'gu');
      text = text.replace(re, () => (counts.name++, '[person]'));
    }
  }
  text = text.replace(/\[person\](?:\s+\[person\])+/g, '[person]');
  return { text, counts };
}

/**
 * Remove house numbers from a free-text area/street field. A cut number leaves a lone "#", first in
 * English ("# Elm Street") and last in Spanish ("Calle Olmo #"): a street label drops it either way.
 */
export function redactArea(area: string): string {
  return redact(area)
    .text.replace(/(^|\s)#(?=\s|,|$)/g, '$1')
    .replace(/\s+,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function totalRedactions(r: RedactionResult): number {
  return Object.values(r.counts).reduce((a, b) => a + b, 0);
}
