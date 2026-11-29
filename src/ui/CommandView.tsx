import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { formatBytes, formatMs } from '../ai/ledger';
import { DAMAGE_LEVELS, LABELS, type DamageLevel } from '../data/model';
import { L, label, nth, uiLang } from '../i18n';
import { REPORT_WINDOW, type ReportView } from '../data/repoCore';
import { byUrgency, calledOnly, computeStats, firstCome, isRanked, latestArrival, payloadOpensAt, payloadPieces, rankedTriage, reportsSince, urgencyScore, urgencyTier } from '../data/stats';
import { useController } from './context';
import { handoffLoaded, loadHandoff } from './handoffLoad';
import { isGone, UpdatedLine } from './notLoaded';
import { isEmbedded } from './frame';
import { Icon } from './icons';
import { exportFiles, withExportFiles } from './exportLoad';
import { ownPhotos } from './ownPhotos';
import { OpenReport } from './reportDetailLoad';
import { Sheet } from './Sheet';
import { revealResult, scrollToSettled, stickyHeaderBottom } from './spotlight';
import { Card, Empty, Markdown, onDeviceWords, PlanHint, ReceiptView, RouteBadge, SeverityChip, Spinner, TagList, TierChip, timeAgo } from './parts';
import type { SitrepDraft } from '../app/controller';
import type { InferenceSource } from '../ai/types';
import type { Sitrep } from '../data/model';
import { mapChunk, useChunk } from './mapLoad';

/** laptop: the demo on a phone, whose on-device writer is its simulated laptop (run 91). */
export function CommandView({ demo = false, laptop = false, onOpenIncident }: { demo?: boolean; laptop?: boolean; onOpenIncident?: (id: string, name: string) => void } = {}) {
  const { state } = useController();
  // The incident's latest REPORT_WINDOW reports, counted the same on every device.
  const reports = state.incidentReports.value;
  // With the volunteers' own calls on reports still waiting for AI (run 39): someone called trapped is critical now.
  const stats = useMemo(() => computeStats(reports, true), [reports]);
  const synced = reports.filter((r) => r.sync === 'synced').length;
  const ranked = stats.assessed + stats.called;

  return (
    <div class="command">
      <PrintBrief reports={reports} />
      <Practice />
      {state.reportWindowFull.value && (
        <p class="muted" id="report-window">
          {L(
            `These totals count the incident's latest ${REPORT_WINDOW} reports; older ones aren't counted here.`,
            `Estos totales cuentan los ${REPORT_WINDOW} informes más recientes del incidente; los anteriores no se cuentan aquí.`,
          )}
        </p>
      )}
      <SitrepJump />
      <div class="kpis" role="list" aria-label={L('Incident totals', 'Totales del incidente')}>
        <Kpi
          label={L('Structures assessed', 'Estructuras evaluadas')}
          value={stats.assessed}
          sub={
            stats.called
              ? L(`${stats.awaitingAi} awaiting AI (${stats.called}\u00a0called on site)`, `${stats.awaitingAi}\u00a0esperando IA (${stats.called}\u00a0con nivel del voluntario)`)
              : stats.awaitingAi
                ? L(`${stats.awaitingAi} awaiting AI`, `${stats.awaitingAi} esperando IA`)
                : stats.assessed
                  ? L('all AI-assessed', 'todas evaluadas por IA')
                  : L('none yet', 'ninguna aún')
          }
        />
        <Kpi label={L('Critical', 'Críticas')} value={stats.critical} tone={stats.critical ? 'danger' : undefined} sub={L('top tier in the queue', 'nivel más alto de la cola')} />
        <Kpi
          label={L('Destroyed + major', 'Destruidas + daño mayor')}
          value={stats.byLevel.destroyed + stats.byLevel.major}
          tone={stats.byLevel.destroyed + stats.byLevel.major ? 'warn' : undefined}
          sub={L(`${stats.byLevel.minor} minor · ${stats.byLevel.affected} affected`, `${stats.byLevel.minor} daño menor · ${stats.byLevel.affected} afectadas`)}
        />
        <Kpi
          label={L('People reported', 'Personas reportadas')}
          value={stats.peopleReported}
          sub={L(
            `medical at ${stats.withMedical} ${stats.withMedical === 1 ? 'site' : 'sites'}`,
            `necesidades médicas en ${stats.withMedical} ${stats.withMedical === 1 ? 'sitio' : 'sitios'}`,
          )}
        />
        <Kpi
          label={L('Synced', 'Sincronizado')}
          value={reports.length ? `${Math.round((synced / reports.length) * 100)}%` : '—'}
          sub={L(`${reports.length - synced} waiting on devices`, `${reports.length - synced} esperando en dispositivos`)}
        />
        {/* Run 44: how many ranked homes got their level with no cloud AI, Gemini Nano on a device (a team
            laptop's too) or the volunteer's own call; the rest were assessed or second-guessed in the cloud.
            Homes, not requests: the SITREP below may run in the cloud, and its badge says so. */}
        <Kpi
          label={L('Ranked, no cloud\u00a0AI', 'Priorizadas sin IA en la\u00a0nube')}
          value={
            ranked ? (
              <>
                {stats.rankedNoCloud}
                <span class="kpi__of">{L(` of ${ranked}`, ` de ${ranked}`)}</span>
              </>
            ) : (
              '—'
            )
          }
          tone={ranked ? 'device' : undefined}
          sub={L(`${ranked - stats.rankedNoCloud} in the\u00a0cloud`, `${ranked - stats.rankedNoCloud} en la\u00a0nube`)}
        />
      </div>

      {/* Run 61: who to reach first comes first. One column reads queue, situation report, map, hand off
          (on a phone the queue also sits above the totals, CSS); on wide screens the queue takes the left
          column, the SITREP and map the right, and hand off a full-width row under them (CSS). Until run 61
          a phone put the SITREP and the 1,355 px Hand off card first (c47ea22), and the queue the app is
          about sat about 2,400 px down. The totals and levels above hold nothing focusable, so the
          keyboard order still follows what a phone shows. */}
      <div class="command-grid">
        <Card title={L('Priority queue', 'Cola de prioridad')} icon="alert" id="priority" class="priority" actions={<ExportCsv reports={reports} />}>
          <PriorityList reports={reports} />
        </Card>
        <SitrepPanel laptop={laptop} />
        <Card title={L('Map', 'Mapa')} icon="pin" id="map" class="map-card">
          <ReportMap reports={reports} demo={demo} />
        </Card>
        {/* Run 109: the levels sit under the map, so the queue starts the wide screen, beside the SITREP. */}
        <Card title={L('Damage by level', 'Daños por nivel')} icon="layers" id="levels" class="levels-card">
          <SeverityBar byLevel={stats.byLevel} total={stats.assessed + stats.called} />
        </Card>
        <LazyHandoff reports={reports} demo={demo} onOpenIncident={onOpenIncident} />
      </div>
    </div>
  );
}

/** Run 108: Hand off's code loads after the first screen; until it is here its card says so, or offers another try. */
function LazyHandoff(props: { reports: ReportView[]; demo: boolean; onOpenIncident?: (id: string, name: string) => void }) {
  const [mod, setMod] = useState(handoffLoaded);
  const [failed, setFailed] = useState<false | 'offline' | 'gone'>(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (mod || failed === 'gone') return;
    let live = true;
    const load = () => {
      setFailed(false);
      loadHandoff().then(
        (m) => live && setMod(m),
        (e: unknown) => live && setFailed(isGone(e) ? 'gone' : 'offline'),
      );
    };
    load();
    window.addEventListener('online', load);
    return () => {
      live = false;
      window.removeEventListener('online', load);
    };
  }, [mod, tries, failed === 'gone']);
  if (mod) return <mod.HandoffCard {...props} />;
  return (
    <Card title={L('Hand off', 'Entregar')} icon="share" id="handoff" class="handoff">
      {failed === 'gone' ? (
        <UpdatedLine />
      ) : failed ? (
        <p role="alert">
          {L("Hand off couldn't load (no connection?). ", 'La entrega no se pudo cargar (¿sin conexión?). ')}
          <button type="button" class="link-btn" onClick={() => setTries((n) => n + 1)}>
            {L('Try again', 'Reintentar')}
          </button>
        </p>
      ) : (
        <p class="muted" role="status">
          {L('Opening Hand off…', 'Abriendo la entrega…')}
        </p>
      )}
    </Card>
  );
}

/**
 * A new incident used by one person (a judge, a trainee) has no other team in it: offer the
 * sample teams' reports as practice, so the coordinator's view and a situation report can be
 * tried for real. Once added, say plainly that they are mixed in and how to remove them.
 */
function Practice() {
  const { state, derived, actions } = useController();
  const count = state.practiceCount.value;
  if (count) {
    return (
      <div class="practice is-on" role="note" aria-label={L('Practice reports', 'Informes de práctica')}>
        <Icon name="users" size={18} />
        <p>
          <strong>{L('Practice reports are mixed in.', 'Hay informes de práctica mezclados.')}</strong>{' '}
          {L(
            `${count} reports from two fictional teams, marked Sample. They stay in this browser, and a situation report written with them isn't saved.`,
            `${count} informes de dos equipos ficticios, marcados como Muestra. Se quedan en este navegador, y un informe de situación redactado con ellos no se guarda.`,
          )}
        </p>
        <button type="button" class="btn btn--sm btn--ghost" onClick={() => actions.removePracticeReports()}>
          {L('Remove them', 'Quitarlos')}
        </button>
      </div>
    );
  }
  if (derived.teamReports.value > 0 || ownPhotos.value) return null;
  return (
    <div class="practice" role="note" aria-label={L('Practice reports', 'Informes de práctica')}>
      <Icon name="users" size={18} />
      <p>
        <strong>{L('No other team has reported yet.', 'Ningún otro equipo ha informado todavía.')}</strong>{' '}
        {L(
          'To try the coordinator’s view of a busy incident, add 9 practice reports from two fictional teams. They stay in this browser and are never uploaded.',
          'Para probar la vista de coordinación de un incidente con más actividad, agregue 9 informes de práctica de dos equipos ficticios. Se quedan en este navegador y nunca se suben.',
        )}
      </p>
      <button type="button" class="btn btn--sm" onClick={() => actions.addPracticeReports()}>
        <Icon name="users" size={15} /> {L('Add practice reports', 'Agregar informes de práctica')}
      </button>
    </div>
  );
}

function Kpi({ label, value, sub, tone }: { label: ComponentChildren; value: ComponentChildren; sub?: string; tone?: 'danger' | 'warn' | 'device' }) {
  return (
    <div class={`kpi ${tone ? `kpi--${tone}` : ''}${value === 0 || value === '—' ? ' kpi--zero' : ''}`} role="listitem">
      <span class="kpi__value">{value}</span>
      <span class="kpi__label">{label}</span>
      {sub && <span class="kpi__sub">{sub}</span>}
    </div>
  );
}

function SeverityBar({ byLevel, total }: { byLevel: Record<DamageLevel, number>; total: number }) {
  if (!total)
    return (
      <Empty icon="layers">
        {L(
          'No assessed structures yet. Reports from every volunteer device appear here as they sync.',
          'Aún no hay estructuras evaluadas. Los informes de cada voluntario aparecen aquí al sincronizarse.',
        )}
      </Empty>
    );
  return (
    <div>
      <div class="sevbar" role="img" aria-label={DAMAGE_LEVELS.map((l) => `${label(l)} ${byLevel[l]}`).join(', ')}>
        {DAMAGE_LEVELS.filter((l) => byLevel[l] > 0).map((l) => (
          <span key={l} class={`sevbar__seg sev-bg--${l}`} style={{ flexGrow: byLevel[l] }} title={`${label(l)}: ${byLevel[l]}`}>
            {byLevel[l] / total >= 0.08 ? byLevel[l] : ''}
          </span>
        ))}
      </div>
      <ul class="legend">
        {DAMAGE_LEVELS.map((l) => (
          <li key={l} class={byLevel[l] ? '' : 'is-zero'}>
            <span class={`legend__dot sev-bg--${l}`} />
            {label(l)} <strong>{byLevel[l]}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

function saveFile(csv: string, name: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * Download every report as CSV (redacted, no photos), ranked like the queue. Works offline.
 * Inside an embedded preview (where downloads are usually blocked) it shows the file instead.
 */
function ExportCsv({ reports }: { reports: ReportView[] }) {
  const { state, actions } = useController();
  const [shown, setShown] = useState<string | null>(null);
  // The file's code comes after the first screen (./exportLoad); the sheet opens only once it has.
  const ex = exportFiles.value;
  const incident = state.incident.value?.name ?? 'incident';
  const name = ex?.csvFileName(incident) ?? '';
  const exportCsv = () =>
    withExportFiles(
      (text) => actions.toast('warn', text, 8000),
      (m) => {
        const csv = m.reportsToCsv(reports);
        if (isEmbedded()) setShown(csv.replace(/^\uFEFF/, '')); // the BOM is for Excel; don't put it in copied text
        else saveFile(csv, m.csvFileName(incident));
      },
    );
  return (
    <>
      <ui-button disabled={!reports.length}>
        <button
          type="button"
          class="btn btn--sm btn--ghost"
          disabled={!reports.length}
          onClick={exportCsv}
          title={L('Redacted fields only — no photos, no names', 'Solo campos sin datos personales: sin fotos ni nombres')}
        >
          {/* Run 63: under 375 px the verb is read, not shown (the queue's header put the button on a line of
              its own: Spanish to 360, English at 320); the button's name stays *Export CSV*. */}
          <Icon name="download" size={15} />{' '}
          <span>
            {/* The space is its own text node: inside the verb, the accessible name read *ExportCSV*. */}
            <span class="csv-verb">{L('Export', 'Exportar')}</span>{' '}CSV
          </span>
        </button>
      </ui-button>
      {shown !== null && (
        <Sheet
          id="csv-sheet"
          title={L('Export CSV', 'Exportar CSV')}
          onClose={() => setShown(null)}
          actions={
            <>
              <button type="button" class="btn" onClick={() => ex && saveFile(ex.reportsToCsv(reports), name)}>
                <Icon name="download" size={15} /> {L('Try download', 'Intentar descargar')}
              </button>
              <button type="button" class="btn btn--primary" onClick={() => setShown(null)}>
                {L('Done', 'Listo')}
              </button>
            </>
          }
        >
          <p class="sheet__lead">
            {L(
              'This page is running inside another page, which usually blocks downloads. Here is the file Lantern saves as ',
              'Esta página corre dentro de otra, que suele bloquear las descargas. Este es el archivo que Lantern guarda como ',
            )}
            <code>{name}</code>
            {L(
              ': redacted fields only, ranked by urgency, ready for a spreadsheet or GIS. Select the text to copy it, or open Lantern in its own tab to download it.',
              ': solo campos sin datos personales, ordenados por urgencia, listos para una hoja de cálculo o un SIG. Seleccione el texto para copiarlo, o abra Lantern en su propia pestaña para descargarlo.',
            )}
          </p>
          <textarea class="csv-preview mono" readOnly rows={12} wrap="off" aria-label={L('CSV export', 'Exportación CSV')} value={shown} />
        </Sheet>
      )}
    </>
  );
}

export function PriorityList({ reports }: { reports: ReportView[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = openId ? reports.find((r) => r.id === openId) : undefined;
  const ranked = byUrgency(reports.filter(isRanked)).slice(0, 25);
  // Run 54: on the latest report to reach the team, from its own record: made with no signal, and how many
  // reached the team before it. Its rank says the rest (R01, above all of them).
  const arrival = latestArrival(reports);
  const fc = firstCome(reports);
  if (!ranked.length)
    return (
      <Empty icon="arrowUp">
        {/* RICK'S DEFAULT (Nov 20): "is always critical" / "siempre crítica" states urgencyScore's rule in stats.ts. */}
        {L(
          'The most urgent structures rise to the top here. Each is scored on its needs, hazards and damage added together; someone trapped weighs most and is always critical.',
          'Aquí suben al principio las estructuras más urgentes. Cada una suma puntos por necesidades, peligros y daños; lo que más pesa es una persona atrapada, siempre crítica.',
        )}
      </Empty>
    );
  return (
    <>
      {fc && (
        <div class="fifo">
          <p class="prio__fifo">
            {L(
              `First come, first served would put R${String(fc[2]).padStart(2, '0')}, a Critical report, ${nth(fc[1])}. Lantern puts it ${nth(fc[2])}.`,
              `Por orden de llegada, R${String(fc[2]).padStart(2, '0')}, un informe crítico, iría ${fc[1]}.º. Lantern lo pone ${fc[2]}.º.`,
            )}
          </p>
          <Shift key={fc[0].id} from={fc[1]} to={fc[2]} n={reports.filter(isRanked).length} />
          <p class="fifo__how">
            {import.meta.env.VITE_DEMO === 'true'
              ? L(
                  'First come: the order the demo’s fictional reports reached the team. Lantern: needs, hazards and damage added up in code, not by an AI.',
                  'Por orden de llegada: el orden en que los informes ficticios de la demo llegaron al equipo. Lantern: necesidades, peligros y daños sumados en código, no por una IA.',
                )
              : L(
                  'First come: the order these reports reached the team. Lantern: needs, hazards and damage added up in code, not by an AI.',
                  'Por orden de llegada: el orden en que estos informes llegaron al equipo. Lantern: necesidades, peligros y daños sumados en código, no por una IA.',
                )}
          </p>
        </div>
      )}
      <ol class="prio">
        {ranked.map((r, i) => {
          const score = urgencyScore(r);
          const tier = urgencyTier(score);
          const t = rankedTriage(r)!;
          return (
            <li key={r.id} class={`prio__item prio--${tier}`}>
              <span class="prio__rank mono">R{String(i + 1).padStart(2, '0')}</span>
              <div class="prio__main">
                <div class="prio__line">
                  <TierChip tier={tier} />
                  <SeverityChip level={t.damageLevel} />
                  {/* The whole row opens the report (CSS stretches this button over it). */}
                  <button type="button" class="prio__open" onClick={() => setOpenId(r.id)}>
                    <span class="sr-only">{L('Open report:', 'Abrir informe:')}</span>{' '}
                    <span class="prio__area">{r.area || L('Unspecified area', 'Zona sin indicar')}</span>
                  </button>
                  {r.sample && (
                    <span class="sample-tag" title={L('Practice report from a fictional team: only in this browser', 'Informe de práctica de un equipo ficticio: solo en este navegador')}>
                      {L('Sample', 'Muestra')}
                    </span>
                  )}
                  {r.handoff && !r.sample && (
                    <span class="sample-tag handoff-tag" title={L('Imported from a hand-off file: read-only here; it syncs from its own phone', 'Importado de un archivo de entrega: solo lectura aquí; se sincroniza desde su teléfono')}>
                      {L('Handed off', 'Entregado')}
                    </span>
                  )}
                </div>
                {calledOnly(r) ? (
                  // No AI summary yet: say whose call this is, so nobody reads it as the model's.
                  <p class="prio__summary prio__call">
                    <Icon name="users" size={14} /> {L("The volunteer's call at the door · awaiting AI", 'Evaluación del voluntario en la puerta · esperando IA')}
                  </p>
                ) : (
                  <p class="prio__summary" lang="en">
                    {t.summary}
                  </p>
                )}
                {r.noteLang === 'es' && <SpanishNote r={r} />}
                <TagList needs={t.needs} hazards={t.hazards} />
              </div>
              <div class="prio__meta muted">
                <span>{timeAgo(r.createdAt)}</span>
                {r.ai.status === 'done' && <RouteBadge source={r.ai.source} via={r.ai.via} compact />}
                {arrival?.id === r.id && (
                  <>
                    {arrival.noSignal && (
                      <span class="prio__arrival">
                        <Icon name="wifiOff" size={14} /> {L('No signal', 'Sin señal')}
                      </span>
                    )}
                    <span class="prio__arrival">
                      <Icon name="arrowUp" size={14} />{' '}
                      {arrival.before === 1
                        ? L('Arrived after 1 other', 'Llegó después de otro')
                        : L(`Arrived after ${arrival.before} others`, `Llegó después de otros ${arrival.before}`)}
                    </span>
                  </>
                )}
                {r.verified && (
                  <span class="verified-mini" title={L('Verified by a volunteer', 'Verificado por un voluntario')}>
                    <Icon name="checkCircle" size={14} /> {L('Verified', 'Verificado')}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {opened && <OpenReport report={opened} onClose={() => setOpenId(null)} />}
    </>
  );
}

const shown = new Set<string>();
const place = (k: number) => L(nth(k), `${k}.º`);
/**
 * Run 112: a note written in Spanish beside its English from the cloud, or why there is none. The queue never reads either.
 * Run 113: the label says the yes, which every English here had (controller.ts's `translateNote`).
 */
function SpanishNote({ r }: { r: ReportView }) {
  const { state } = useController();
  if (!r.noteRedacted)
    return <p class="prio__es-why">{L('Note in Spanish, still on the volunteer’s device until it is read: no English yet.', 'Nota en español, aún en el dispositivo del voluntario hasta que se lea: todavía sin inglés.')}</p>;
  return (
    <div class="prio__es">
      <p>
        <span class="prio__es-label">{L('Volunteer’s note, in Spanish', 'Nota del voluntario, en español')}</span>
        <span lang="es">{r.noteRedacted}</span>
      </p>
      {r.noteEnglish ? (
        <p>
          <span class="prio__es-label">
            {import.meta.env.VITE_DEMO === 'true'
              ? L('English, machine translated in the cloud after the volunteer’s yes (scripted, in place of Gemini)', 'Inglés, traducción automática en la nube tras el sí del voluntario (guionizada, en lugar de Gemini)')
              : L('English, machine translated by Gemini in the cloud after the volunteer’s yes', 'Inglés, traducción automática de Gemini en la nube tras el sí del voluntario')}
          </span>
          <span lang="en">{r.noteEnglish}</span>
        </p>
      ) : (
        <p class="prio__es-why">
          {r.ai.status === 'done' && r.ai.source === 'on_device' && !r.secondOpinion
            ? L('Not translated: read on the device. Only the cloud translates, after the volunteer’s yes.', 'Sin traducir: leída en el dispositivo. Solo la nube traduce, tras el sí del voluntario.')
            : r.photoCount === 0 || state.policy.value.policy.cloudPhotoPolicy === 'allow'
              ? L('Not translated: read in the cloud with no yes asked, and only a yes brings English.', 'Sin traducir: leída en la nube sin pedir un sí, y solo un sí trae el inglés.')
              : import.meta.env.VITE_DEMO === 'true'
                ? L('Not translated: the demo’s scripted cloud has English for its sample notes only.', 'Sin traducir: la nube guionizada de la demo solo tiene inglés para sus notas de ejemplo.')
                : L('Not translated: the cloud sent none back.', 'Sin traducir: la nube no devolvió ninguna.')}
        </p>
      )}
    </div>
  );
}

/**
 * Run 109: the line above, drawn. On a track of the ranked reports, the named report moves once from its
 * first-come place to Lantern's, when it comes into view; at rest (and with motion reduced) both places show.
 */
function Shift({ from, to, n }: { from: number; to: number; n: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = `${from}/${to}`;
  const [st, set] = useState(shown.has(id) ? ' is-rest' : '');
  useEffect(() => {
    if (st) return;
    if (typeof IntersectionObserver === 'undefined') return set(' is-rest');
    const io = new IntersectionObserver(([e]) => e.isIntersecting && (shown.add(id), set(' is-on'), io.disconnect()), { threshold: 0.9 });
    io.observe(ref.current!);
    return () => io.disconnect();
  }, []);
  const x = (k: number) => (k - 1) / (n - 1);
  return (
    <div ref={ref} class={`shift${st}${n > 40 ? '' : ' has-ticks'}`} style={`--f:${x(from)};--t:${x(to)};--n:${n}`} aria-hidden="true">
      <span class="shift__ghost">{place(from)}</span>
      <span class="shift__trail" />
      <span class="shift__dot">
        <b class="mono">R{String(to).padStart(2, '0')}</b>
        <span>{place(to)}</span>
      </span>
    </div>
  );
}

/**
 * The quick tour's step 3 (*Show me*) asks for the payload preview open, so the visitor reads their own
 * de-identified line before pressing Generate. The panel picks the request up when it renders.
 */
const payloadRequest = signal<number | null>(null);
let payloadSeq = 0;
export function requestPayloadPreview() {
  payloadRequest.value = ++payloadSeq;
}

/**
 * Run 62: on a phone the situation report sits under the queue, about 2,800 px down. This one line,
 * just above the queue (CSS; hidden on wide screens, where the report is beside it), says where the
 * report stands, read from what its card shows, and one tap goes there. It names no route: the card
 * does, from the report's own source.
 */
function SitrepJump() {
  const { state } = useController();
  const d = state.sitrep.value;
  const saved = state.sitreps.value[0];
  const at = d ? (d.running || d.error || d.practice || !d.text ? undefined : d.receipt?.at) : saved?.createdAt;
  // A failed or refused run (offline on a phone: no route) is still *not written yet*; the card says why.
  const status = d?.running
    ? L('writing…', 'redactando…')
    : d?.practice && d.text
      ? L('practice', 'práctica')
      : at
        ? timeAgo(at)
        : L('not written yet', 'pendiente');
  return (
    <button
      type="button"
      class="sitrep-jump"
      onClick={() => {
        const card = document.getElementById('sitrep');
        if (!card) return;
        scrollToSettled(card, stickyHeaderBottom() + 8);
        document.getElementById('sitrep-title')?.focus({ preventScroll: true });
      }}
    >
      <Icon name="doc" size={16} />
      <span>
        {L('Situation report', 'Informe de situación')} <span class="muted">· {status}</span>
      </span>
      <Icon name="chevronDown" size={16} />
    </button>
  );
}

function SitrepPanel({ laptop }: { laptop: boolean }) {
  const c = useController();
  const { state, actions } = c;
  const [showPayload, setShowPayload] = useState(false);
  const asked = payloadRequest.value;
  useEffect(() => {
    if (asked === null) return;
    payloadRequest.value = null;
    setShowPayload(true);
  }, [asked]);
  const draft = state.sitrep.value;
  // On a phone the report streams in below the payload preview, under the fold: once Generate is
  // pressed here, bring it up as it starts (as Assess does with its result).
  const outRef = useRef<HTMLDivElement>(null);
  const reveal = useRef(false);
  const running = !!draft?.running;
  useEffect(() => {
    if (!reveal.current) return;
    if (running) {
      reveal.current = false;
      if (outRef.current) revealResult(outRef.current, { belowFold: true });
    } else if (draft?.error) reveal.current = false; // it never started (e.g. no route): nothing to bring up
  }, [running, draft?.error]);
  // Recompute the preview whenever routing inputs change.
  void state.online.value;
  void state.device.value;
  void state.policy.value;
  void state.override.value;
  const preview = actions.sitrepPreview();
  const assessed = state.incidentReports.value.filter(isRanked).length;
  // The proof sits in the payload's detail lines, not its counts: mark the viewer's own reports there
  // (the text is unchanged) and open the box at the newest one whose note lost a name (else the newest),
  // so the de-identified line shows first: the need without the name (run 38).
  const mine = c.derived.myReports.value;
  const mineIds = new Set(mine.map((r) => r.id));
  const pieces = preview ? payloadPieces(preview.request.text, preview.payload.ids, (id) => mineIds.has(id)) : [];
  const openAt = payloadOpensAt(mine, preview?.payload.ids ?? []);
  const markedCount = openAt && pieces.some((x) => x.id === openAt) ? pieces.filter((x) => x.id !== undefined).length : 0;
  const preRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const pre = preRef.current;
    if (!showPayload || !pre || !openAt) return;
    const at = [...pre.querySelectorAll('mark')].find((m) => m.dataset.report === openAt);
    if (!at) return;
    const pad = parseFloat(getComputedStyle(pre).paddingTop) || 0;
    pre.scrollTop += at.getBoundingClientRect().top - pre.getBoundingClientRect().top - pad;
    // Only when the box opens: a later change to the reports must not move it under the reader.
  }, [showPayload]);
  const latestSaved = state.sitreps.value[0];
  const printable = !!printableSitrep(draft, latestSaved);
  // Next 17 (run 58): a report written before the latest reports came in says how many it leaves out.
  const shown = draft && !draft.running && draft.text ? draft : null;
  const behind = reportsSince(
    state.incidentReports.value,
    shown ? shown.payload?.total : !draft ? latestSaved?.reportCount : undefined,
    !!shown?.practice,
  );
  // The drill (run 49): offered only where it can end well, a cloud-first report that Gemini Nano on
  // this device may take over, so it is never a dead end.
  // Run 64: the line stays while a report writes (its button disabled), so the card under it doesn't
  // jump up as the drill starts and back down as the redraft lands.
  const drillable =
    !!preview &&
    assessed > 0 &&
    preview.plan.decision === 'run' &&
    preview.plan.mode === 'only_in_cloud' &&
    preview.plan.fallback?.mode === 'only_on_device' &&
    state.policy.value.policy.runtimeFallback;
  // Embedded previews usually block window.print(), so show the briefing on screen instead.
  const [briefOpen, setBriefOpen] = useState(false);

  return (
    <Card
      title={L('Situation report', 'Informe de situación')}
      icon="doc"
      id="sitrep"
      class="sitrep"
      focusableTitle
      actions={
        <div class="sitrep__actions">
          {printable && (
            <ui-button>
              <button
                type="button"
                class="btn btn--ghost"
                onClick={() => (isEmbedded() ? setBriefOpen(true) : printBriefing())}
                title={L('One-page briefing: totals, SITREP and priority list (de-identified)', 'Resumen de una página: totales, informe y lista de prioridad (sin datos personales)')}
              >
                {/* Run 65: on a phone the verb is read, not shown, so *PDF* and Generate share the actions' row. */}
                <Icon name="download" size={15} />{' '}
                <span>
                  <span class="pdf-verb">{L('Print /', 'Imprimir /')}</span>{' '}PDF
                </span>
              </button>
            </ui-button>
          )}
          {/* Sends only redacted, photo-free report fields (as when a person presses it), so an agent may press it. */}
          {/* Writing: aria-disabled, not disabled, which Chrome blurs (a keyboard user would land on the page). */}
          <ui-button disabled={!assessed}>
            <button
              type="button"
              id="sitrep-generate"
              class="btn btn--primary"
              disabled={!assessed}
              aria-disabled={running ? 'true' : undefined}
              aria-busy={running ? 'true' : undefined}
              aria-label={running ? undefined : L('Generate situation report', 'Generar informe de situación')}
              onClick={() => {
                if (running) return;
                reveal.current = true;
                void actions.generateSitrep();
              }}
            >
              {running ? <Spinner /> : <Icon name="sparkle" size={16} />}
              {running ? L('Writing…', 'Redactando…') : L('Generate', 'Generar')}
            </button>
          </ui-button>
        </div>
      }
    >
      {preview && <PlanHint plan={preview.plan} />}
      {preview && (
        <div class="payload">
          <button type="button" class="link-btn" aria-expanded={showPayload} onClick={() => setShowPayload(!showPayload)}>
            <Icon name="eye" size={14} />{' '}
            {L(
              `${showPayload ? 'Hide' : 'Preview'} exactly what the model receives (${formatBytes(preview.bytes)}, ${preview.payload.included} of ${preview.payload.total} report${preview.payload.total === 1 ? '' : 's'} in detail)`,
              `${showPayload ? 'Ocultar' : 'Ver'} exactamente lo que recibe el modelo (${formatBytes(preview.bytes)}, ${preview.payload.included} de ${preview.payload.total} informe${preview.payload.total === 1 ? '' : 's'} en detalle)`,
            )}
          </button>
          <p class="payload__promise">
            <Icon name="shield" size={14} /> {L('No photos. No names. No house numbers. No coordinates.', 'Sin fotos. Sin nombres. Sin números de casa. Sin coordenadas.')}
            {showPayload &&
              markedCount > 0 &&
              (markedCount === 1 ? L(' Your report is highlighted.', ' Su informe está resaltado.') : L(' Your reports are highlighted.', ' Sus informes están resaltados.'))}
          </p>
          {showPayload && (
            <>
              <pre class="payload__text" ref={preRef}>
                {pieces.map((x) =>
                  x.id === undefined ? (
                    x.text
                  ) : (
                    <mark key={x.id} class="payload__mine" data-report={x.id}>
                      {x.text}
                    </mark>
                  ),
                )}
              </pre>
              {/* The data comes first (it is what the promise above is about); the fixed instructions
                  that go with it are one click further, so "exactly" holds and the size adds up. */}
              <details class="payload__instructions">
                <summary>
                  {L(
                    `The model also gets Lantern’s instructions, the same every time (${formatBytes(new TextEncoder().encode(preview.request.system).length)})`,
                    `El modelo también recibe las instrucciones de Lantern, siempre las mismas (${formatBytes(new TextEncoder().encode(preview.request.system).length)})`,
                  )}
                </summary>
                <pre lang="en">{preview.request.system}</pre>
                <p class="muted">
                  {L(
                    'The size above is Lantern’s estimate of the whole request: the data, these instructions and the wrapper the request puts around them. It leaves this device only if the SITREP is written in the cloud.',
                    'El tamaño de arriba es la estimación de Lantern de toda la solicitud: los datos, estas instrucciones y el envoltorio que les pone la solicitud. Solo sale de este dispositivo si el SITREP se redacta en la nube.',
                  )}
                </p>
              </details>
            </>
          )}
        </div>
      )}
      {drillable && (
        <p class="sitrep__drill">
          <button
            type="button"
            class="link-btn"
            aria-disabled={running ? 'true' : undefined}
            title={
              import.meta.env.VITE_DEMO === 'true'
                ? L(
                    `Writes the report in the cloud, then cuts its connection partway, as a lost signal would (the app stays online). Scripted AI ${onDeviceWords(laptop)} takes over, in place of Gemini Nano.`,
                    `Redacta el informe en la nube y corta su conexión a mitad, como una señal perdida (la app sigue en línea). La IA guionizada ${laptop ? 'de la laptop' : 'de este dispositivo'} toma el relevo, en lugar de Gemini Nano.`,
                  )
                : L(
                    'Writes the report in the cloud, then cuts its connection partway, as a lost signal would (the app stays online). Gemini Nano on this device takes over.',
                    'Redacta el informe en la nube y corta su conexión a mitad, como una señal perdida (la app sigue en línea). Gemini Nano en este dispositivo toma el relevo.',
                  )
            }
            onClick={() => {
              if (running) return;
              reveal.current = true;
              void actions.generateSitrep({ drill: true });
            }}
          >
            <Icon name="wifiOff" size={14} /> {L('Drill: lose the signal while it writes', 'Simulacro: perder la señal mientras redacta')}
          </button>
          <span class="muted">
            {import.meta.env.VITE_DEMO === 'true'
              ? L(`Scripted AI ${onDeviceWords(laptop)} takes over, in place of Gemini Nano.`, `La IA guionizada ${laptop ? 'de la laptop' : 'de este dispositivo'} toma el relevo, en lugar de Gemini Nano.`)
              : L('Gemini Nano on this device takes over.', 'Gemini Nano en este dispositivo toma el relevo.')}
          </span>
        </p>
      )}
      {draft && (draft.text || draft.running) && (
        <div class="sitrep__out" ref={outRef} aria-live="polite" aria-busy={draft.running}>
          <div class="sitrep__meta">
            {draft.source && <RouteBadge source={draft.source} ms={draft.receipt?.totalMs} sdk />}
            {/* Run 64: while it writes, where (the badge's shape, *writing…* for the time); a take-over turns it. */}
            {draft.running && (draft.live ? <RouteBadge source={draft.live} sdk live /> : <span class="muted">{L('Streaming…', 'Recibiendo…')}</span>)}
          </div>
          {behind > 0 && <Since count={behind} />}
          {draft.takeover && <Takeover takeover={draft.takeover} running={draft.running} laptop={laptop} />}
          {draft.drill && !draft.running && !draft.takeover && draft.source === 'in_cloud' && (
            <p class="muted sitrep__practice sitrep__missed">
              <Icon name="wifiOff" size={14} />{' '}
              {L('The cloud finished before the drill could cut it. Try the drill again.', 'La nube terminó antes de que el simulacro la cortara. Pruebe el simulacro de nuevo.')}
            </p>
          )}
          <Markdown text={draft.text} />
          {draft.practice && !draft.running && (
            <p class="muted sitrep__practice">
              <Icon name="users" size={14} />{' '}
              {L(
                'Practice: written with the sample teams’ reports, so it was not saved to the incident.',
                'Práctica: redactado con los informes de los equipos de muestra, así que no se guardó en el incidente.',
              )}
            </p>
          )}
          {draft.receipt && <ReceiptView receipt={draft.receipt} />}
        </div>
      )}
      {draft?.error && (
        <p class="error" role="alert">
          {draft.error}
        </p>
      )}
      {!draft && latestSaved && (
        <div class="sitrep__out">
          <div class="sitrep__meta">
            <RouteBadge source={latestSaved.source} ms={latestSaved.ms} sdk />
            <span class="muted">
              {L(
                `Last report · ${timeAgo(latestSaved.createdAt)} · ${latestSaved.includedCount} of ${latestSaved.reportCount} in detail`,
                `Último informe · ${timeAgo(latestSaved.createdAt)} · ${latestSaved.includedCount} de ${latestSaved.reportCount} en detalle`,
              )}
            </span>
          </div>
          {behind > 0 && <Since count={behind} />}
          <Markdown text={latestSaved.markdown} />
        </div>
      )}
      {!assessed && <p class="muted">{L('Generate a coordinator-ready SITREP once reports come in.', 'Genere un informe de situación para la coordinación cuando lleguen informes.')}</p>}
      {assessed > 0 && uiLang.value === 'es' && <p class="muted sitrep__lang">El informe de situación se redacta en inglés, para los informes oficiales.</p>}
      {briefOpen && printable && (
        <Sheet
          id="brief-sheet"
          title={L('Briefing to print', 'Resumen para imprimir')}
          onClose={() => setBriefOpen(false)}
          actions={
            <>
              <button type="button" class="btn" onClick={printBriefing}>
                <Icon name="download" size={15} /> {L('Try printing', 'Intentar imprimir')}
              </button>
              <button type="button" class="btn btn--primary" onClick={() => setBriefOpen(false)}>
                {L('Done', 'Listo')}
              </button>
            </>
          }
        >
          <p class="sheet__lead">
            {L(
              'This page is running inside another page, which usually blocks printing. This is the one-page briefing ',
              'Esta página corre dentro de otra, que suele bloquear la impresión. Este es el resumen de una página que ',
            )}
            <strong>{L('Print / PDF', 'Imprimir / PDF')}</strong>
            {L(
              ' makes for an EOC wall or a shift handover. Open Lantern in its own tab to print it or save a PDF.',
              ' prepara para la pared del centro de operaciones o el cambio de turno. Abra Lantern en su propia pestaña para imprimirlo o guardarlo como PDF.',
            )}
          </p>
          <div class="paper">
            <PrintBrief reports={state.incidentReports.value} screen />
          </div>
        </Sheet>
      )}
    </Card>
  );
}

/**
 * The geotagged ranked reports: on a street map (OpenFreeMap, saved on the device or fetched, src/map), or,
 * while it loads and without WebGL, as a relative plot that needs no tiles at all.
 */
function ReportMap({ reports, demo }: { reports: ReportView[]; demo: boolean }) {
  const pts = reports.filter((r) => r.location && isRanked(r));
  // The demo promises a static site that talks to no server: its street map waits for a tap (or a saved area).
  const [street, setStreet] = useState(() => !demo || savedMap());
  const lib = useChunk(mapChunk, street && pts.length > 0);
  if (pts.length === 0)
    return (
      <Empty icon="pin">
        {L(
          'Reports with GPS appear here as a relative plot — no map tiles needed, so it works offline.',
          'Los informes con GPS aparecen aquí en un plano relativo: no necesita mapas descargados, así que funciona sin conexión.',
        )}
      </Empty>
    );
  // Equirectangular projection in meters around the centre, same scale on both axes, so the plot
  // keeps the real shape of the area. At least MIN_SPAN_M across, so one or two close reports sit
  // in the middle instead of being stretched to the edges.
  const W = 320;
  const H = 200;
  const pad = 18;
  const MIN_SPAN_M = 60;
  const lats = pts.map((r) => r.location!.lat);
  const lngs = pts.map((r) => r.location!.lng);
  const cLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const cLng = (Math.min(...lngs) + Math.max(...lngs)) / 2;
  const mLat = 111_320;
  const mLng = 111_320 * Math.cos((cLat * Math.PI) / 180);
  const spanX = Math.max((Math.max(...lngs) - Math.min(...lngs)) * mLng, MIN_SPAN_M);
  const spanY = Math.max((Math.max(...lats) - Math.min(...lats)) * mLat, MIN_SPAN_M);
  const scale = Math.min((W - 2 * pad) / spanX, (H - 2 * pad) / spanY); // px per meter
  const x = (lng: number) => W / 2 + (lng - cLng) * mLng * scale;
  const y = (lat: number) => H / 2 - (lat - cLat) * mLat * scale;
  const metersAcross = Math.round(W / scale);
  // Run 94: each point carries its rank in the queue (R01 first), so the map and the queue read as one list.
  const ranks = byUrgency(reports.filter(isRanked)).map((r) => r.id);
  const marks = byUrgency(pts)
    .reverse()
    .map((r) => ({ r, tier: urgencyTier(urgencyScore(r)), cx: x(r.location!.lng), cy: y(r.location!.lat), rank: `R${String(ranks.indexOf(r.id) + 1).padStart(2, '0')}` }));
  const title = (r: ReportView, rank: string) => `${rank} · ${label(rankedTriage(r)!.damageLevel)} — ${r.area || L('unspecified', 'sin indicar')}`;
  if (lib && street)
    return (
      <figure class="map map--street">
        <lib.ReportsMap
          marks={marks.map(({ r, tier, rank }) => ({ id: r.id, lat: r.location!.lat, lng: r.location!.lng, rank, tier, level: rankedTriage(r)!.damageLevel, title: title(r, rank) }))}
          label={L(`Street map of ${pts.length} geotagged reports`, `Mapa de calles con ${pts.length} informes con GPS`)}
          onFail={() => setStreet(false)}
        />
        <figcaption class="muted">
          {L(`${pts.length} geotagged, numbered as in the queue · critical sites pulse`, `${pts.length} con GPS, numerados como en la cola · los sitios críticos laten`)}
        </figcaption>
      </figure>
    );
  return (
    <figure class="map">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={L(`${pts.length} geotagged reports`, `${pts.length} informes con GPS`)}>
        <rect x="0" y="0" width={W} height={H} rx="10" class="map__bg" />
        {[0.25, 0.5, 0.75].map((f) => (
          <g key={f} class="map__grid">
            <line x1={W * f} y1="0" x2={W * f} y2={H} />
            <line x1="0" y1={H * f} x2={W} y2={H * f} />
          </g>
        ))}
        {marks.map(({ r, tier, cx, cy, rank }) => (
          <g key={r.id}>
            {tier === 'critical' && <circle cx={cx} cy={cy} r="11" class="map__pulse" />}
            <circle cx={cx} cy={cy} r={tier === 'critical' ? 7 : 5.5} class={`map__pt sev-fill--${rankedTriage(r)!.damageLevel}`}>
              <title>{title(r, rank)}</title>
            </circle>
          </g>
        ))}
      </svg>
      {marks.map(({ r, tier, cx, cy, rank }) => (
        <span key={r.id} class={`map__rank is-${tier}${cx > W * 0.85 ? ' is-left' : ''}`} style={{ left: `${(cx / W) * 100}%`, top: `${(cy / H) * 100}%` }} aria-hidden="true">
          {rank}
        </span>
      ))}
      <figcaption class="muted">
        {L(
          `${pts.length} geotagged, ranked as in the queue · about ${metersAcross > 1500 ? `${(metersAcross / 1000).toFixed(1)} km` : `${metersAcross} m`} across · critical sites pulse`,
          `${pts.length} con GPS, numerados como en la cola · unos ${metersAcross > 1500 ? `${(metersAcross / 1000).toFixed(1)} km` : `${metersAcross} m`} de ancho · los sitios críticos laten`,
        )}
      </figcaption>
      {demo && !street && (
        <button type="button" class="btn btn--ghost btn--sm map__street" onClick={() => setStreet(true)}>
          <Icon name="globe" size={15} />
          {L('Show the street map (OpenFreeMap)', 'Ver el mapa de calles (OpenFreeMap)')}
        </button>
      )}
    </figure>
  );
}

/** Whether a street map area is saved on this device (src/map/store.ts keeps the list). */
function savedMap(): boolean {
  try {
    return (localStorage.getItem('lantern.mapAreas.v1') ?? '[]').length > 2;
  } catch {
    return false;
  }
}

/** The SITREP to print: the finished draft on screen, else the latest saved one. */
function printableSitrep(draft: SitrepDraft | null, saved: Sitrep | undefined): { markdown: string; source?: InferenceSource; at: number; included?: number; total?: number } | null {
  if (draft && draft.text && !draft.running && !draft.error) return { markdown: draft.text, source: draft.source, at: Date.now(), included: draft.payload?.included, total: draft.payload?.total };
  if (!draft && saved) return { markdown: saved.markdown, source: saved.source, at: saved.createdAt, included: saved.includedCount, total: saved.reportCount };
  return null;
}

/** Print only the briefing sheet (the rest of the app is hidden by print CSS while this runs). */
function printBriefing() {
  const root = document.documentElement;
  root.classList.add('printing-brief');
  const done = () => {
    root.classList.remove('printing-brief');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
}

const SOURCE_TEXT: Record<InferenceSource, string> = { on_device: 'Gemini Nano on this device', in_cloud: 'Gemini in the cloud' };

/**
 * One-page briefing for an EOC wall or a shift handover: totals, the SITREP and the ranked list.
 * Hidden on screen; shown only when printing via "Print / PDF". De-identified like everything the
 * Command view shows (no photos, names, house numbers or coordinates).
 */
function PrintBrief({ reports, screen }: { reports: ReportView[]; screen?: boolean }) {
  const { state } = useController();
  const sitrep = printableSitrep(state.sitrep.value, state.sitreps.value[0]);
  if (!sitrep) return null;
  // The same reports, ranked the same, as the SITREP's payload: its R numbers are this table's.
  const stats = computeStats(reports, true);
  const ranked = byUrgency(reports.filter(isRanked)).slice(0, 20);
  const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <section class={`print-brief${screen ? ' is-screen' : ''}`} lang="en" aria-hidden={screen ? undefined : 'true'} aria-label={screen ? 'Briefing preview' : undefined}>
      <header class="pb__head">
        <div>
          <p class="pb__kicker">Lantern · Situation report</p>
          <h1>{state.incident.value?.name ?? 'Incident'}</h1>
          {state.practiceCount.value > 0 && <p class="pb__practice">Practice: includes {state.practiceCount.value} reports from fictional sample teams.</p>}
          {state.reportWindowFull.value && <p class="pb__practice">Counts the incident's latest {REPORT_WINDOW} reports; older ones are not included.</p>}
        </div>
        <p class="pb__when">
          Generated {when(sitrep.at)}
          <br />
          Printed {when(Date.now())}
        </p>
      </header>
      <ul class="pb__kpis">
        <li>
          <strong>{stats.assessed}</strong> structures assessed
          {stats.called > 0 && <> + {stats.called} called on site</>}
        </li>
        <li>
          <strong>{stats.critical}</strong> critical
        </li>
        <li>
          <strong>{stats.byLevel.destroyed + stats.byLevel.major}</strong> destroyed or major
        </li>
        <li>
          <strong>{stats.peopleReported}</strong> people reported
        </li>
      </ul>
      <p class="pb__levels">{DAMAGE_LEVELS.filter((l) => stats.byLevel[l]).map((l) => `${LABELS[l]} ${stats.byLevel[l]}`).join(' · ')}</p>
      <div class="pb__sitrep">
        <Markdown text={sitrep.markdown} />
      </div>
      <h2>Priority list</h2>
      <div class="pb__tablewrap">
        <table class="pb__table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Urgency</th>
              <th>Damage</th>
              <th>Area</th>
              <th>Needs and hazards</th>
              <th>Checked</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map((r, i) => (
              <tr key={r.id}>
                <td class="mono">R{String(i + 1).padStart(2, '0')}</td>
                <td>{urgencyTier(urgencyScore(r))}</td>
                <td>{LABELS[rankedTriage(r)!.damageLevel]}</td>
                <td>{r.area || 'Unspecified'}</td>
                <td>{[...rankedTriage(r)!.needs, ...rankedTriage(r)!.hazards].map((k) => LABELS[k]).join(', ') || '—'}</td>
                <td>{calledOnly(r) ? "Volunteer's call, awaiting AI" : r.verified ? 'Verified' : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p class="pb__demo">Demo mode: fictional incident and scripted AI.</p>
      <footer class="pb__foot">
        {/* Run 90: the demo's report is scripted, and its byline says so. */}
        SITREP written by {sitrep.source ? (import.meta.env.VITE_DEMO === 'true' ? 'scripted AI, standing in for ' : '') + SOURCE_TEXT[sitrep.source] : 'AI'}, from {sitrep.included ?? stats.assessed} of {sitrep.total ?? stats.assessed} de-identified reports
        (no photos, names, house numbers or coordinates). AI-assisted: verify on site and follow FEMA and local procedures.
      </footer>
    </section>
  );
}

/**
 * The take-over, said as it happens (run 49): the cloud's leg stopped (a drill's cut, a lost signal, a
 * stall or an error), its half-written draft is dropped, and Gemini Nano on this device redrafts the
 * report from the same de-identified lines. In the route colours, so it reads without the receipt.
 */
function Since({ count }: { count: number }) {
  return (
    <p class="muted sitrep__practice sitrep__since">
      <Icon name="refresh" size={14} />{' '}
      {count === 1
        ? L('1 report came in after this was written. Generate again to include it.', '1 informe llegó después de redactar este. Genere de nuevo para incluirlo.')
        : L(
            `${count} reports came in after this was written. Generate again to include them.`,
            `${count} informes llegaron después de redactar este. Genere de nuevo para incluirlos.`,
          )}
    </p>
  );
}

function Takeover({ takeover, running, laptop }: { takeover: NonNullable<SitrepDraft['takeover']>; running: boolean; laptop: boolean }) {
  // A staged drill's time says *scripted* once, with the drill: "664 ms (scripted drill)".
  const demo = import.meta.env.VITE_DEMO === 'true';
  const at = formatMs(takeover.afterMs, !takeover.staged);
  const lost = takeover.staged || takeover.cause === 'offline';
  const what = lost
    ? L(`signal lost after ${at}`, `señal perdida a los ${at}`)
    : takeover.cause === 'cloud_timeout'
      ? L(`no answer after ${at}`, `sin respuesta a los ${at}`)
      : L(`failed after ${at}`, `falló a los ${at}`);
  return (
    <div class="takeover" role="status">
      <span class="takeover__leg is-cloud">
        <Icon name={lost ? 'wifiOff' : 'cloud'} size={15} />
        <span>
          {L('Cloud', 'Nube')}: {what}
          {takeover.staged ? (demo ? L(' (scripted drill)', ' (simulacro guionizado)') : L(' (drill)', ' (simulacro)')) : ''}
        </span>
      </span>
      {/* The arrow wraps with the device's leg, so on a narrow card the second line starts with it. */}
      <span class="takeover__to">
        <Icon name="arrowUp" size={16} class="takeover__arrow icon--to" />
        <span class="takeover__leg is-device">
          <Icon name="chip" size={15} />
          {/* Run 91: in the demo the redraft is scripted, and the strip says so where the model's name was. */}
          <span>
            {import.meta.env.VITE_DEMO === 'true'
              ? running
                ? L(`Scripted AI ${onDeviceWords(laptop)} is redrafting it, in place of Gemini Nano`, `La IA guionizada ${laptop ? 'de la laptop' : 'de este dispositivo'} lo está redactando de nuevo, en lugar de Gemini Nano`)
                : L(`Redrafted ${onDeviceWords(laptop)} by scripted AI, in place of Gemini Nano`, `Redactado de nuevo ${onDeviceWords(laptop)} por IA guionizada, en lugar de Gemini Nano`)
              : running
                ? L('Gemini Nano on this device is redrafting it', 'Gemini Nano en este dispositivo lo está redactando de nuevo')
                : L('Redrafted by Gemini Nano on this device', 'Redactado de nuevo por Gemini Nano en este dispositivo')}
          </span>
        </span>
      </span>
      <span class="takeover__note">{L('The cloud’s half-written draft was dropped; nothing else left this device.', 'Se descartó el borrador a medias de la nube; nada más salió de este dispositivo.')}</span>
    </div>
  );
}
