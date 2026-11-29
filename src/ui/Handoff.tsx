import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { HandoffImport } from '../app/controller';
import { located } from '../data/stats';
import { HANDOFF_MAX_BYTES, handoffFileName } from '../data/handoff';
import { exportFiles, loadExportFiles, withExportFiles } from './exportLoad';
import { SAMPLE_HANDOFF_COUNT } from '../data/sampleTeam';
import type { ReportView } from '../data/repoCore';
import { L, count, uiLang } from '../i18n';
import { useController } from './context';
import { canShareFile, clipboardWritable, download, isEmbedded, shareFile } from './frame';
import { Icon } from './icons';
import { ownPhotos } from './ownPhotos';
import { Card, Segmented } from './parts';
import { Sheet } from './Sheet';
import { notLoaded } from './notLoaded';
import { kitChunk } from './mapLoad';
import { loadTeamLaptop, teamLaptopLoaded } from './teamLoad';
import type { TeamBatch, TeamRequest } from '../data/teamAssess';

/** TEAM_BATCH_MAX_BYTES (src/data/teamAssess.ts, a chunk of its own this one never imports statically). */
const TEAM_BATCH_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Hand off: what a team leader does once the assessments are in.
 *  1. Report to the EOC: an ICS 213 General Message (radio, Winlink, phone, e-mail) or one text.
 *  2. Files for the county: CSV (spreadsheets; FEMA takes CSV/Excel), KML (Google Earth, ArcGIS,
 *     what Survey123 exports), GeoJSON (ArcGIS Online, QGIS).
 *  3. No network at all: pass reports phone to phone in a hand-off file (Quick Share, Bluetooth, USB).
 * Everything here is built on the device from the reports on screen, with no AI and no network.
 */

const FORM_KEY = 'lantern.ics213.v1';

interface Shown {
  title: string;
  name: string;
  text: string;
}

const canShareText = () => !isEmbedded() && typeof navigator.share === 'function';

export function HandoffCard({ reports, demo = false, onOpenIncident }: { reports: ReportView[]; demo?: boolean; onOpenIncident?: (id: string, name: string) => void }) {
  const c = useController();
  const { state, actions } = c;
  void uiLang.value;
  const incident = state.incident.value;
  const practice = state.practiceActive.value;
  const [shown, setShown] = useState<Shown | null>(null);
  const [other, setOther] = useState<Extract<HandoffImport, { ok: true }> | null>(null);
  const otherCount = other ? other.added + other.updated + other.unchanged : 0;
  const fileRef = useRef<HTMLInputElement>(null);
  const name = incident?.name ?? 'incident';

  /** Save a file: a download, or inside an embedded page (downloads blocked) the text on screen. */
  const save = (text: string, file: string, type: string, title: string) => {
    if (isEmbedded()) setShown({ title, name: file, text });
    else download(text, file, type);
  };

  const located_ = located(reports).length;
  const warn = (text: string) => actions.toast('warn', text, 8000);
  const real = reports.filter((r) => !r.sample).length;

  const [team, setTeam] = useState<{ Sheet: (typeof import('./TeamLaptop'))['TeamAssessSheet']; request: TeamRequest; sample: boolean } | null>(null);
  const [batch, setBatch] = useState<{ Sheet: (typeof import('./TeamLaptop'))['TeamBatchAssessSheet']; batch: TeamBatch; skipped: number } | null>(null);
  // A watched folder (desktop Chrome and Edge): its status shows once the team-laptop code has loaded.
  const [, rerender] = useState(0);
  const tl = teamLaptopLoaded();
  const watching = tl?.inbox.value;
  const canWatch = typeof window !== 'undefined' && 'showDirectoryPicker' in window && !isEmbedded();
  const watch = async () => {
    try {
      const m = await loadTeamLaptop();
      const r = await m.watchFolder(actions);
      // Its status lives in the team-laptop code, loaded just now: render again to read (and follow) it.
      rerender((n) => n + 1);
      if (r === 'failed') actions.toast('warn', L("This browser didn't let Lantern use that folder.", 'Este navegador no dejó que Lantern use esa carpeta.'), 6500);
    } catch (e) {
      actions.toast('warn', notLoaded(e, L("Couldn't start: part of Lantern didn't load. Try again once online.", 'No se pudo empezar: una parte de Lantern no se cargó. Vuelva a intentarlo con conexión.')), 8000);
    }
  };
  /** A team-laptop file: a teammate's report to assess on this device, or the result for one of mine. */
  const openTeam = async (text: string, sample = false) => {
    let m: Awaited<ReturnType<typeof loadTeamLaptop>>;
    try {
      m = await loadTeamLaptop();
    } catch (e) {
      // The team-laptop code (the files' format with it) comes on first use; the next try fetches it
      // again (src/app/lazyChunk.ts).
      actions.toast('warn', notLoaded(e, L("Couldn't open that file: part of Lantern didn't load. Try again once online.", 'No se pudo abrir ese archivo: una parte de Lantern no se cargó. Vuelva a intentarlo con conexión.')), 8000);
      return;
    }
    const res = await actions.openTeamFile(text);
    if (res.ok && res.kind === 'request') return setTeam({ Sheet: m.TeamAssessSheet, request: res.request, sample });
    if (res.ok && res.kind === 'batch') return setBatch({ Sheet: m.TeamBatchAssessSheet, batch: res.batch, skipped: res.skipped });
    const msg = m.teamOpenMessage(res);
    // A laptop's results may bring its saved street maps along (src/map/pack.ts).
    const maps = await m.mapsFromResult(res);
    actions.toast(msg.kind, maps ? `${msg.text} ${maps}` : msg.text, maps ? 10000 : 6500);
  };
  /** A teammate's saved street maps (src/map/pack.ts): kept here, no signal needed. */
  const openMaps = async (text: string) => {
    try {
      const r = await (await kitChunk.load()).openMapText(text);
      actions.toast(r.ok ? 'success' : 'warn', r.text, 8000);
    } catch (e) {
      actions.toast('warn', notLoaded(e, L("Couldn't open that file: part of Lantern didn't load. Try again once online.", 'No se pudo abrir ese archivo: una parte de Lantern no se cargó. Vuelva a intentarlo con conexión.')), 8000);
    }
  };
  /** A sample request, opened exactly as a file would be: the laptop's side, one click away. */
  const trySampleRequest = async () => {
    let text: string;
    try {
      text = await (await loadTeamLaptop()).sampleRequestText();
    } catch (e) {
      actions.toast('warn', notLoaded(e, L("Couldn't load the sample request. Try again once online.", 'No se pudo cargar la solicitud de ejemplo. Vuelva a intentarlo con conexión.')), 8000);
      return;
    }
    await openTeam(text, true);
  };
  // A device that can never run Gemini Nano would only refuse a sample: no dead-end link there.
  const nanoHere = state.device.value !== 'unsupported' && state.device.value !== 'unavailable';

  const importText = async (text: string) => {
    if (/"lantern-assess-(request|result|batch|batch-result)"/.test(text.slice(0, 200))) return openTeam(text);
    if (/"lantern-map-pack"/.test(text.slice(0, 200))) return openMaps(text);
    const res = await actions.importHandoff(text);
    if (!res.ok) {
      actions.toast(
        'warn',
        res.error === 'newer_version'
          ? L('This hand-off file is from a newer Lantern. Update this one, then import it again.', 'Este archivo es de una versión más reciente de Lantern. Actualice esta y vuelva a importarlo.')
          : L("That isn't a Lantern hand-off file.", 'Ese no es un archivo de entrega de Lantern.'),
      );
      return;
    }
    if (res.otherIncident) {
      setOther(res);
      return;
    }
    const parts = [
      res.added || res.updated
        ? count(res.added + res.updated, ['report imported', 'reports imported'], ['informe importado', 'informes importados'])
        : L('Nothing new in that file', 'Nada nuevo en ese archivo'),
      res.unchanged ? L(`${res.unchanged} already here`, `${res.unchanged} ya estaban aquí`) : '',
      res.skipped ? L(`${res.skipped} left out (not valid)`, `${res.skipped} omitidos (no válidos)`) : '',
    ].filter(Boolean);
    actions.toast(
      res.added || res.updated ? 'success' : 'info',
      `${parts.join(' · ')}. ${res.sample ? L('Marked Sample: practice only.', 'Marcados como Muestra: solo práctica.') : L('Each still syncs from its own phone.', 'Cada uno se sincroniza igualmente desde su teléfono.')}`,
      6500,
    );
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    // A team laptop's batch (a shift's photos and saved maps) or a map file may be up to 100 MB
    // (src/data/teamAssess.ts, src/map/pack.ts); a hand-off file, 10.
    const text = f.size > TEAM_BATCH_MAX_BYTES ? null : await f.text();
    if (!text || (f.size > HANDOFF_MAX_BYTES && !/"lantern-(assess-batch|assess-batch-result|map-pack)"/.test(text.slice(0, 200)))) {
      actions.toast('warn', L('That file is too large to be a hand-off file.', 'Ese archivo es demasiado grande para ser de entrega.'));
      return;
    }
    await importText(text);
  };

  const handoffName = handoffFileName(name, new Date());
  const shareHandoff = async () => {
    const file = actions.handoffFile();
    if (!file) return;
    const text = JSON.stringify(file);
    if (canShareFile(handoffName, 'application/json')) {
      const r = await shareFile(text, handoffName, 'application/json');
      if (r !== 'failed') return;
    }
    save(text, handoffName, 'application/json', L('Hand-off file', 'Archivo de entrega'));
  };

  return (
    <Card title={L('Hand off', 'Entregar')} icon="share" id="handoff" class="handoff">
      <p class="muted handoff__lead">
        {L(
          'Totals for the EOC, files for the county, and reports passed phone to phone when there is no network. Made on this device, without AI, photos or names.',
          'Totales para el EOC, archivos para el condado e informes de teléfono a teléfono cuando no hay red. Hecho en este dispositivo, sin IA, fotos ni nombres.',
        )}
      </p>
      <div class="handoff__grid">
        <EocMessage reports={reports} incidentName={name} practice={practice} onShow={setShown} />

        <div class="handoff__side">
          <section class="handoff__part" aria-labelledby="handoff-files">
            <h3 id="handoff-files">
              <Icon name="layers" size={16} /> {L('Files for the county', 'Archivos para el condado')}
            </h3>
            <p class="muted">
              {reports.length === 1
                ? L(
                    `Spreadsheets and GIS. ${located_ ? 'The report has a GPS fix and appears on maps.' : 'The report has no GPS fix yet, so maps leave it out.'}`,
                    `Hojas de cálculo y SIG. ${located_ ? 'El informe tiene GPS y sale en los mapas.' : 'El informe aún no tiene GPS, así que los mapas no lo muestran.'}`,
                  )
                : L(
                    `Spreadsheets and GIS, ranked by urgency. ${located_} of ${reports.length} reports have a GPS fix and appear on maps.`,
                    `Hojas de cálculo y SIG, por urgencia. ${located_} de ${reports.length} informes tienen GPS y salen en los mapas.`,
                  )}
            </p>
            <div class="btn-row">
              <button type="button" class="btn btn--sm" disabled={!reports.length} onClick={() => withExportFiles(warn, (m) => save(m.reportsToCsv(reports), m.exportFileName(name, 'csv'), 'text/csv;charset=utf-8', 'CSV'))}>
                <Icon name="download" size={15} /> CSV
              </button>
              <button type="button" class="btn btn--sm" disabled={!located_} onClick={() => withExportFiles(warn, (m) => save(m.reportsToKml(reports, name), m.exportFileName(name, 'kml'), 'application/vnd.google-earth.kml+xml', 'KML'))}>
                <Icon name="pin" size={15} /> KML
              </button>
              <button type="button" class="btn btn--sm" disabled={!located_} onClick={() => withExportFiles(warn, (m) => save(m.reportsToGeoJson(reports, name), m.exportFileName(name, 'geojson'), 'application/geo+json', 'GeoJSON'))}>
                <Icon name="globe" size={15} /> GeoJSON
              </button>
            </div>
            {/* Product names stay English (lang="en" also tells a screen reader how to say them). */}
            {uiLang.value === 'es' ? (
              <p class="muted handoff__fine">
                CSV para Excel (FEMA acepta CSV); KML para <span lang="en">Google Earth, My Maps</span> y ArcGIS; GeoJSON para <span lang="en">ArcGIS Online</span> y QGIS.
              </p>
            ) : (
              <p class="muted handoff__fine">CSV for Excel (FEMA takes CSV); KML for Google Earth, My Maps and ArcGIS; GeoJSON for ArcGIS Online and QGIS.</p>
            )}
          </section>

          <section class="handoff__part" aria-labelledby="handoff-p2p">
            <h3 id="handoff-p2p">
              <Icon name="sync" size={16} /> {L('No network? Phone to phone', '¿Sin red? De teléfono a teléfono')}
            </h3>
            <p class="muted">
              {L(
                'Send a hand-off file with Quick Share, Bluetooth or a USB stick; the team leader imports it here. It holds what a sync would: no photos, no names.',
                'Envíe un archivo de entrega por Quick Share, Bluetooth o una memoria USB; quien coordina lo importa aquí. Contiene lo mismo que una sincronización: sin fotos ni nombres.',
              )}
            </p>
            <div class="btn-row">
              <button type="button" class="btn btn--sm" disabled={!real} onClick={() => void shareHandoff()}>
                <Icon name="share" size={15} /> {L(`Send ${real} report${real === 1 ? '' : 's'}`, `Enviar ${real} informe${real === 1 ? '' : 's'}`)}
              </button>
              <button type="button" class="btn btn--sm btn--ghost" onClick={() => fileRef.current?.click()}>
                <Icon name="upload" size={15} /> {L('Import a file', 'Importar un archivo')}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                class="sr-only"
                tabIndex={-1}
                aria-label={L('Hand-off or team-laptop file to import', 'Archivo de entrega o de laptop del equipo para importar')}
                onChange={(e) => {
                  const input = e.target as HTMLInputElement;
                  void onFile(input.files?.[0]).finally(() => (input.value = ''));
                }}
              />
            </div>
            <p class="muted handoff__fine">
              {L(
                "It also opens a team-laptop file: a teammate's photos to assess on this device's Gemini Nano (one report or a whole shift), or the results for your own reports.",
                'También abre un archivo de laptop del equipo: fotos de alguien del equipo para evaluar con el Gemini Nano de este dispositivo (un informe o un turno entero), o los resultados de sus propios informes.',
              )}
              {nanoHere && !ownPhotos.value && (
                <>
                  {' '}
                  <button type="button" class="link-btn" onClick={() => void trySampleRequest()}>
                    {L('Try a sample request', 'Probar una solicitud de ejemplo')}
                  </button>
                  .
                </>
              )}
            </p>
            {nanoHere && canWatch && (
              <div class="handoff__inbox">
                {watching && tl ? (
                  <>
                    <tl.InboxStatus />
                    <button type="button" class="link-btn" onClick={() => tl.stopWatching()}>
                      {L('Stop watching', 'Dejar de vigilar')}
                    </button>
                  </>
                ) : (
                  <p class="muted handoff__fine">
                    <button type="button" class="link-btn" onClick={() => void watch()}>
                      {L('Watch a folder', 'Vigilar una carpeta')}
                    </button>
                    {L(
                      ': team-laptop files that phones send here (AirDrop and Quick Share save to Downloads) are assessed on this device by themselves, offline, and each results file is written beside its request.',
                      ': los archivos de laptop del equipo que los teléfonos envían aquí (AirDrop y Quick Share guardan en Descargas) se evalúan solos en este dispositivo, sin conexión, y cada archivo de resultados se escribe junto a su solicitud.',
                    )}
                  </p>
                )}
              </div>
            )}
            {state.handoffCount.value > 0 ? (
              <p class="handoff__status" role="status">
                <Icon name="users" size={15} />{' '}
                {handoffStatus(state.handoffCount.value, practice && reports.some((r) => r.handoff && r.sample))}{' '}
                <button type="button" class="link-btn" onClick={() => void actions.removeHandoffs()}>
                  {L('Remove them', 'Quitarlos')}
                </button>
              </p>
            ) : (
              !ownPhotos.value && (
                <p class="muted handoff__fine">
                  <button type="button" class="link-btn" onClick={() => void importText(actions.sampleHandoffText() ?? '')}>
                    {L(`Try a sample file`, 'Probar un archivo de ejemplo')}
                  </button>
                  {L(
                    `: ${SAMPLE_HANDOFF_COUNT} reports from a fictional team cut off on the north side (practice; never uploaded).`,
                    `: ${SAMPLE_HANDOFF_COUNT} informes de un equipo ficticio aislado en el lado norte (práctica; nunca se suben).`,
                  )}
                </p>
              )
            )}
          </section>
        </div>
      </div>

      {team && <team.Sheet request={team.request} sample={team.sample} demo={demo} onClose={() => setTeam(null)} />}
      {batch && <batch.Sheet batch={batch.batch} skipped={batch.skipped} onClose={() => setBatch(null)} />}
      {shown && (
        <Sheet
          id="handoff-sheet"
          title={shown.title}
          onClose={() => setShown(null)}
          actions={
            <>
              <button type="button" class="btn" onClick={() => download(shown.text, shown.name, 'text/plain;charset=utf-8')}>
                <Icon name="download" size={15} /> {L('Try download', 'Intentar descargar')}
              </button>
              <button type="button" class="btn btn--primary" onClick={() => setShown(null)}>
                {L('Done', 'Listo')}
              </button>
            </>
          }
        >
          <p class="sheet__lead">
            {L('This page is running inside another page, which usually blocks downloads. Here is the file Lantern saves as ', 'Esta página corre dentro de otra, que suele bloquear las descargas. Este es el archivo que Lantern guarda como ')}
            <code>{shown.name}</code>
            {L('. Select the text to copy it, or open Lantern in its own tab to download it.', '. Seleccione el texto para copiarlo, o abra Lantern en su propia pestaña para descargarlo.')}
          </p>
          <textarea class="csv-preview mono" readOnly rows={12} wrap="off" aria-label={shown.title} value={shown.text.replace(/^﻿/, '')} />
        </Sheet>
      )}

      {other && (
        <Sheet
          id="handoff-other"
          title={L('A file from another incident', 'Un archivo de otro incidente')}
          onClose={() => setOther(null)}
          actions={
            <>
              <button type="button" class="btn" onClick={() => setOther(null)}>
                {L('Stay here', 'Quedarse aquí')}
              </button>
              {onOpenIncident && (
                <button
                  type="button"
                  class="btn btn--primary"
                  onClick={() => {
                    onOpenIncident(other.incident.id, other.incident.name);
                    setOther(null);
                  }}
                >
                  {L(`Open “${other.incident.name}”`, `Abrir «${other.incident.name}»`)}
                </button>
              )}
            </>
          }
        >
          <p class="sheet__lead">
            {otherCount === 1
              ? L(
                  `This file is from “${other.incident.name}”, not “${name}”. Its one report was kept on this device for that incident.`,
                  `Este archivo es de «${other.incident.name}», no de «${name}». Su único informe se guardó en este dispositivo para ese incidente.`,
                )
              : L(
                  `This file is from “${other.incident.name}”, not “${name}”. Its ${otherCount} reports were kept on this device for that incident.`,
                  `Este archivo es de «${other.incident.name}», no de «${name}». Sus ${otherCount} informes se guardaron en este dispositivo para ese incidente.`,
                )}{' '}
            {onOpenIncident
              ? otherCount === 1
                ? L('Open it to see the report.', 'Ábralo para ver el informe.')
                : L('Open it to see them.', 'Ábralo para verlos.')
              : otherCount === 1
                ? L('This demo has one incident, so it is not shown.', 'Esta demo tiene un solo incidente, así que no se muestra.')
                : L('This demo has one incident, so they are not shown.', 'Esta demo tiene un solo incidente, así que no se muestran.')}
          </p>
        </Sheet>
      )}
    </Card>
  );
}

function handoffStatus(n: number, sample: boolean): string {
  return sample
    ? L(
        `${n} sample report${n === 1 ? ' is' : 's are'} in the totals and the queue, marked Sample: practice only, never uploaded.`,
        `${n} informe${n === 1 ? ' de muestra está' : 's de muestra están'} en los totales y la cola, marcados como Muestra: solo práctica, nunca se suben.`,
      )
    : L(
        `${n} handed-off report${n === 1 ? ' is' : 's are'} in the totals and the queue, marked Handed off. Read-only here; each syncs from its own phone.`,
        `${n} informe${n === 1 ? ' entregado está' : 's entregados están'} en los totales y la cola, marcados como Entregado. Solo lectura aquí; cada uno se sincroniza desde su teléfono.`,
      );
}

/** The ICS 213 General Message (or one text) for the EOC, built from the reports on screen. */
function EocMessage({ reports, incidentName, practice, onShow }: { reports: ReportView[]; incidentName: string; practice: boolean; onShow: (s: Shown) => void }) {
  const { deps } = useController();
  const [kind, setKind] = useState<'ics213' | 'sms'>('ics213');
  const [form, setForm] = useState<{ to: string; from: string }>(() => {
    try {
      const v = JSON.parse(deps.storage?.getItem(FORM_KEY) ?? 'null') as { to?: unknown; from?: unknown } | null;
      return { to: typeof v?.to === 'string' ? v.to : 'EOC', from: typeof v?.from === 'string' ? v.from : '' };
    } catch {
      return { to: 'EOC', from: '' };
    }
  });
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const update = (patch: Partial<typeof form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    setCopied(null);
    try {
      deps.storage?.setItem(FORM_KEY, JSON.stringify(next));
    } catch {
      /* remembered for this visit only */
    }
  };
  // Minute resolution: the message's date and time change only once a minute.
  const minute = Math.floor(Date.now() / 60_000);
  // The message's code comes after the first screen (./exportLoad); App fetched it on load, so this is a fallback.
  const ex = exportFiles.value;
  useEffect(() => void (ex || loadExportFiles().catch(() => {})), []);
  const text = useMemo(
    () => (!ex ? '' : kind === 'ics213' ? ex.ics213Text({ incidentName, reports, to: form.to, from: form.from, practice }) : ex.smsSummary({ incidentName, reports, practice })),
    [ex, kind, incidentName, reports, form.to, form.from, practice, minute],
  );

  const copy = async () => {
    try {
      if (!clipboardWritable()) throw new Error('clipboard blocked');
      await navigator.clipboard.writeText(text);
      setCopied('ok');
    } catch {
      textRef.current?.focus();
      textRef.current?.select();
      setCopied('failed');
    }
  };
  const share = async () => {
    try {
      await navigator.share({ title: kind === 'ics213' ? 'ICS 213' : incidentName, text });
    } catch {
      /* cancelled */
    }
  };
  const fileName = ex?.exportFileName(incidentName, 'ics213.txt') ?? '';
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

  return (
    <section class="handoff__part handoff__eoc" aria-labelledby="handoff-eoc">
      <h3 id="handoff-eoc">
        <Icon name="radio" size={16} /> {L('Report to the EOC', 'Informe al EOC')}
      </h3>
      <p class="muted">
        {L(
          'An ICS 213 General Message to read over the radio, paste into Winlink or e-mail. Exact counts, no AI.',
          'Un Mensaje General ICS 213 para leer por radio, pegar en Winlink o enviar por correo. Cifras exactas, sin IA. En inglés, como todo informe oficial.',
        )}
      </p>
      <Segmented
        label={L('Message format', 'Formato del mensaje')}
        value={kind}
        onChange={(v) => {
          setKind(v);
          setCopied(null);
        }}
        options={[
          { value: 'ics213', label: 'ICS 213' },
          { value: 'sms', label: L('One text (SMS)', 'Un SMS') },
        ]}
      />
      {kind === 'ics213' ? (
        <div class="handoff__form">
          <label class="field">
            <span class="field__label">{L('To (name and position)', 'Para (nombre y cargo)')}</span>
            <input type="text" value={form.to} maxLength={80} onInput={(e) => update({ to: (e.target as HTMLInputElement).value })} />
          </label>
          <label class="field">
            <span class="field__label">{L('From (name and position)', 'De (nombre y cargo)')}</span>
            <input
              type="text"
              value={form.from}
              maxLength={80}
              placeholder={L('e.g. CERT Team 2 leader', 'p. ej., líder del equipo CERT 2')}
              onInput={(e) => update({ from: (e.target as HTMLInputElement).value })}
            />
          </label>
        </div>
      ) : (
        <p class="muted handoff__fine">
          {L(
            `${text.length} of 160 characters. A text often gets through when calls and data don't.`,
            `${text.length} de 160 caracteres. Un SMS suele pasar cuando las llamadas y los datos no.`,
          )}
        </p>
      )}
      <textarea
        ref={textRef}
        class="handoff__text mono"
        readOnly
        rows={kind === 'ics213' ? 12 : 3}
        aria-label={kind === 'ics213' ? L('ICS 213 message', 'Mensaje ICS 213') : L('Text message', 'Mensaje de texto')}
        value={text}
      />
      <div class="btn-row">
        <button type="button" class="btn btn--sm" disabled={!reports.length || !ex} onClick={() => void copy()}>
          <Icon name="doc" size={15} /> {L('Copy', 'Copiar')}
        </button>
        {canShareText() && (
          <button type="button" class="btn btn--sm btn--ghost" disabled={!reports.length || !ex} onClick={() => void share()}>
            <Icon name="share" size={15} /> {L('Share', 'Compartir')}
          </button>
        )}
        {kind === 'sms' && coarse && !isEmbedded() && (
          <a class="btn btn--sm btn--ghost" href={`sms:?&body=${encodeURIComponent(text)}`}>
            <Icon name="radio" size={15} /> {L('Text it', 'Enviar SMS')}
          </a>
        )}
        {kind === 'ics213' && (
          <button
            type="button"
            class="btn btn--sm btn--ghost"
            disabled={!reports.length || !ex}
            onClick={() => (isEmbedded() ? onShow({ title: 'ICS 213', name: fileName, text }) : download(text, fileName, 'text/plain;charset=utf-8'))}
          >
            <Icon name="download" size={15} /> {L('Save .txt', 'Guardar .txt')}
          </button>
        )}
      </div>
      {copied === 'ok' && (
        <p class="muted" role="status">
          {L('Copied.', 'Copiado.')}
        </p>
      )}
      {copied === 'failed' && (
        <p class="muted" role="status">
          {L('Copying is blocked here; the text is selected, so copy it by hand.', 'Aquí no se puede copiar automáticamente; el texto está seleccionado para copiarlo a mano.')}
        </p>
      )}
    </section>
  );
}
