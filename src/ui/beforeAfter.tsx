import { useState } from 'preact/hooks';
import { isRanked, urgencyFactors, urgencyScore } from '../data/stats';
import { badNight, isCritical, type Night } from '../demo/night';
import { L, label, nth } from '../i18n';
import { useController } from './context';
import { Icon } from './icons';

// Her report is this volunteer's own: leaving their own out keeps *10th, behind 9* beside her card's *2nd of 10*, and after a reload.
function useAhead() {
  const { state, derived } = useController();
  const mine = new Set(derived.myReports.value.map((r) => r.id));
  return state.incidentReports.value.filter((r) => isRanked(r) && !mine.has(r.id)).length;
}

/**
 * Run 103 (demo build only): the opening's before and after, for the example the tour's button assesses. Before, in the
 * demo's own count (n ranked reports from the other teams): next in line, behind all of them. After, why it can be
 * reached sooner: the team's laptop reads it even with no signal, and Lantern ranks it by need. Its card then says where
 * (WhyTier: *2nd of 10*). The team's laptop, not this screen: a phone's demo starts with no built-in AI. Nothing here
 * rests on Rick's trapped default. The tour's lead says it on a wide screen; the Field view's hero otherwise.
 */
export function BeforeAfter() {
  const n = useAhead();
  return (
    <>
      <strong>{L('Without Lantern:', 'Sin Lantern:')}</strong>
      {n
        ? L(
            ` Maria (78), on oxygen with the power out, is ${nth(n + 1)} in line, behind ${n} others.`,
            ` Doña Rosa (78), con oxígeno y sin luz, es la ${n + 1}.ª en la fila, detrás de otros ${n}.`,
          )
        : L(' Maria (78), on oxygen with the power out, waits her turn.', ' Doña Rosa (78), con oxígeno y sin luz, espera su turno.')}
      <br />
      <strong>{L('With it:', 'Con Lantern:')}</strong>
      {L(
        ' Gemini Nano reads her note on the team’s laptop via Firebase AI Logic (scripted here), even with no signal, and Lantern ranks it by need.',
        ' Gemini Nano lee su nota en la laptop del equipo con Firebase AI Logic (aquí guionizado), incluso sin señal, y Lantern ordena los informes por necesidad.',
      )}
    </>
  );
}

/**
 * Run 104 (demo build only): the same before and after in two lines, on a phone, where the Field view's hero says it
 * only under the form. CSS shows it only with the phone's no-signal sentence (a phone in hand), 341 to 640 px wide.
 * Run 115: it leads step 1 there, the first screen's focal point, in place of that sentence, the queue's top line and
 * the step's instruction. No rank number for after: a phone that keeps the photo on the device saves and waits.
 */
export function BeforeAfterLine() {
  const n = useAhead();
  return (
    <p class="tour__ba">
      <span>
        <strong>{L('Without Lantern:', 'Sin Lantern:')}</strong>
        {n
          ? L(` Maria (78), on oxygen, is ${nth(n + 1)} in line.`, ` Doña Rosa (78), con oxígeno, la ${n + 1}.ª en la fila.`)
          : L(' Maria (78), on oxygen, waits her turn.', ' Doña Rosa (78), con oxígeno, espera su turno.')}{' '}
        <strong>{L('With it:', 'Con él:')}</strong>
        {L(' ranked by need.', ' por necesidad.')}
      </span>
    </p>
  );
}

let night: Night | undefined;

/**
 * Run 106 (demo build only): the before and after as a pattern, once the first card is in. A night of the demo's own
 * fictional reports, computed by src/demo/night.ts when this first shows (Lantern's ranking code, a seeded order): how far
 * down first come, first served leaves a Critical report, beside Lantern's list. Labelled simulated, with how it is
 * built behind the summary. In the tour's header: its empty middle on a wide screen, a row of its own otherwise (CSS).
 */
export function BadNight() {
  night ??= badNight();
  const { n, pool, critical, fifoLast, fifoTop10, lanternTop10 } = night;
  return (
    <details class="tour__night">
      <summary>
        <Icon name="clock" size={15} />
        <span>
          <strong>{L('One bad night', 'Una mala noche')}</strong>
          {L(
            ', simulated from the demo’s scripted reports: first come, first served leaves a Critical report ',
            ', simulada con los informes guionizados de la demo: por orden de llegada, un informe crítico queda el ',
          )}
          <strong>{L(`${nth(fifoLast)} of ${n}`, `${fifoLast}.º de ${n}`)}</strong>
          {L('. Lantern lists ', '. Lantern pone ')}
          <strong>{L(`all ${critical} Critical first`, `primero los ${critical} críticos`)}</strong>
          .
        </span>
        <Icon name="chevronDown" size={15} />
      </summary>
      <p>
        {L(
          `${n} reports: each of the demo’s ${pool} fictional ones ${n / pool} times, in a seeded random order, ranked by Lantern’s own code as this page loads. In the first 10: ${fifoTop10} Critical in arrival order, ${lanternTop10} on Lantern’s list. Not field data; how it is computed: docs/SOURCES.md.`,
          `${n} informes: cada uno de los ${pool} informes ficticios de la demo ${n / pool} veces, en un orden aleatorio con semilla fija, ordenados por el código de Lantern al cargar esta página. Entre los 10 primeros: ${fifoTop10} críticos por orden de llegada, ${lanternTop10} en la lista de Lantern. No son datos reales; cómo se calcula: docs/SOURCES.md.`,
        )}
      </p>
    </details>
  );
}

let played = false;
let owner: string | undefined;

/**
 * Run 107 (demo build only): on a phone, the same night, open, as a band at the top of the first card a visitor gets
 * (CSS puts it above the card's title at 640 px and under; the tour header's closed BadNight stays everywhere else).
 * `show` is that card being assessed on a phone or tablet; later cards leave it out.
 */
export function NightStrip({ id, show }: { id: string; show: boolean }) {
  return show && (owner ??= id) === id ? <NightBand /> : null;
}

/**
 * Its 80 reports arrive in their seeded order, the scripted triage reads each one (a bar's height is its score, red
 * when Critical), then they move to Lantern's order (`byUrgency`). The report that arrived last of the Critical ones is
 * marked, and the line under the sentence is the ranking's own reason for it (urgencyFactors, worded as the card's why
 * line words them). CSS animations only, once per page load, of fixed height from the first paint; under reduced motion
 * the strip shows Lantern's order at once. The strip is decorative: the text says it.
 */
function NightBand() {
  night ??= badNight();
  const { n, fifoLast, lastPlace, last, arrivals, ranked } = night;
  const [still] = useState(() => {
    const again = played;
    played = true;
    return again;
  });
  const place = new Map(ranked.map((r, i) => [r, i]));
  const why = urgencyFactors(last.triage!)
    .map((k) => (k === 'major' || k === 'minor' ? L(`${label(k)} damage`, label(k)) : label(k)))
    .join(' + ');
  return (
    <div class={`night${still ? ' is-still' : ''}`}>
      <p class="night__title">
        {L('One bad night', 'Una mala noche')} <span>{L('(scripted)', '(guionizada)')}</span>
      </p>
      <div class="night__strip" aria-hidden="true">
        {arrivals.map((r, i) => (
          <span key={r.id} class={`night__bar${isCritical(r) ? ' is-critical' : ''}${r === last ? ' is-it' : ''}`} style={`--i:${i};--d:${place.get(r)! - i};--h:${2 + urgencyScore(r)}`}>
            <i />
          </span>
        ))}
      </div>
      <p class="night__axis" aria-hidden="true">
        <span>{L(nth(1), '1.º')}</span>
        <span>{L(nth(n), `${n}.º`)}</span>
      </p>
      <p class="night__head">
        <span>
          {L('A Critical report arrives ', 'Un informe crítico llega ')}
          <strong>{L(`${nth(fifoLast)} of ${n}`, `${fifoLast}.º de ${n}`)}</strong>.
        </span>{' '}
        <span>
          {L('Lantern ranks it ', 'Lantern lo pone ')}
          <strong>{L(nth(lastPlace), `${lastPlace}.º`)}</strong>:
        </span>
      </p>
      <p class="night__why">{why}</p>
      <p class="night__src">{L('Simulated from the demo’s scripted reports.', 'Simulada con los informes guionizados de la demo.')}</p>
    </div>
  );
}
