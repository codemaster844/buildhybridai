import { useEffect, useState } from 'preact/hooks';
import type { LocalEvidence } from '../data/photos';
import type { ReportView } from '../data/repoCore';
import { rankedTriage, urgencyScore, urgencyTier } from '../data/stats';
import { confidenceLabel, count, L, label, uiLang } from '../i18n';
import { useController } from './context';
import { RouteBadge, SeverityChip, TagList, TierChip, timeAgo } from './parts';
import { Sheet } from './Sheet';

/**
 * One report, opened from My reports or Command's queue: its photos and the note as typed (when this device
 * has them; they never sync), what the team gets, the assessment, and where and when.
 */
export function ReportDetail({ report, onClose }: { report: ReportView; onClose: () => void }) {
  const c = useController();
  void uiLang.value;
  // undefined while it loads, null when this device has no photos or note for it (another volunteer's report).
  const [ev, setEv] = useState<LocalEvidence | null | undefined>(undefined);
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    let made: string[] = [];
    void c.deps.evidence
      .load(report.id)
      .catch(() => undefined)
      .then((e) => {
        if (!alive) return;
        made = (e?.photos ?? []).map((p) => URL.createObjectURL(p.blob));
        setEv(e ?? null);
        setUrls(made);
      });
    return () => {
      alive = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [report.id]);

  const t = rankedTriage(report);
  const ai = report.triage;
  const typed = ev?.note.trim() ?? '';
  const when = new Date(report.createdAt).toLocaleString(uiLang.value === 'es' ? 'es-US' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' });
  const synced = report.sync === 'synced' ? L('Synced', 'Sincronizado') : report.sync === 'error' ? L('Sync rejected', 'Sincronización rechazada') : L('Waiting to sync', 'Por sincronizar');
  const area = report.area || L('No street given', 'Sin calle');
  const loc = report.location;

  return (
    <Sheet
      id="report-detail"
      title={area}
      onClose={onClose}
      actions={
        <button type="button" class="btn btn--primary" onClick={onClose}>
          {L('Done', 'Listo')}
        </button>
      }
    >
      <div class="detail">
        <div class="detail__top">
          {t ? (
            <>
              <TierChip tier={urgencyTier(urgencyScore(report))} />
              <SeverityChip level={t.damageLevel} />
              {ai && <span class="muted">{label(ai.structureType)}</span>}
            </>
          ) : (
            <span class="sev sev--pending">{L('Awaiting AI', 'Esperando IA')}</span>
          )}
          {report.ai.status === 'done' && <RouteBadge source={report.ai.source} via={report.ai.via} ms={report.ai.ms} compact />}
        </div>
        <p class="detail__meta muted">
          {when} · {timeAgo(report.createdAt)} · {synced}
        </p>

        <h3 class="sheet__h3">{L('Photos', 'Fotos')}</h3>
        {ev === undefined ? (
          <p class="muted">{L('Loading…', 'Cargando…')}</p>
        ) : urls.length ? (
          <ul class="detail__photos">
            {urls.map((u, i) => (
              <li key={u}>
                <img src={u} width={ev?.photos[i]?.width} height={ev?.photos[i]?.height} alt={L(`Photo ${i + 1} of ${urls.length}`, `Foto ${i + 1} de ${urls.length}`)} />
              </li>
            ))}
          </ul>
        ) : (
          <p class="muted">
            {report.photoCount
              ? L(
                  `${count(report.photoCount, ['photo', 'photos'], ['foto', 'fotos'])}, kept on the device that took ${report.photoCount === 1 ? 'it' : 'them'}: photos never sync to the team.`,
                  `${count(report.photoCount, ['photo', 'photos'], ['foto', 'fotos'])}, en el dispositivo que ${report.photoCount === 1 ? 'la tomó' : 'las tomó'}: las fotos nunca se sincronizan con el equipo.`,
                )
              : L('No photos.', 'Sin fotos.')}
          </p>
        )}

        <h3 class="sheet__h3">{L('Note', 'Nota')}</h3>
        {typed ? (
          <>
            <p class="detail__label">{L('As typed, on this device only', 'Tal como se escribió, solo en este dispositivo')}</p>
            {/* Names and numbers before redaction: an agent may not read it back (src/ui/sdk/ui-sdk-agent.ts). */}
            <p class="detail__note" data-agent-secret lang={ev?.lang ?? 'en'}>
              {typed}
            </p>
            {report.noteRedacted && (
              <>
                <p class="detail__label">{L('What the team gets', 'Lo que recibe el equipo')}</p>
                <p class="detail__note is-redacted" lang={report.noteLang ?? 'en'}>
                  {report.noteRedacted}
                </p>
              </>
            )}
          </>
        ) : report.noteRedacted ? (
          <>
            <p class="detail__note is-redacted" lang={report.noteLang ?? 'en'}>
              {report.noteRedacted}
            </p>
            {ev !== undefined && (
              <p class="detail__label">
                {L('Names and numbers hidden. The note as typed stays on the volunteer’s device.', 'Nombres y números ocultos. La nota tal como se escribió queda en el dispositivo del voluntario.')}
              </p>
            )}
          </>
        ) : (
          <p class="muted">{ev === undefined ? L('Loading…', 'Cargando…') : L('No note.', 'Sin nota.')}</p>
        )}
        {report.noteEnglish && (
          <>
            <p class="detail__label">{L('In English, translated by Gemini in the cloud', 'En inglés, traducido por Gemini en la nube')}</p>
            <p class="detail__note is-redacted" lang="en">
              {report.noteEnglish}
            </p>
          </>
        )}

        {ai && t && (
          <>
            <h3 class="sheet__h3">{L('Assessment', 'Evaluación')}</h3>
            <p lang="en">{ai.summary}</p>
            <TagList needs={t.needs} hazards={t.hazards} />
            <dl class="facts">
              {ai.waterLineInches > 0 && (
                <div>
                  <dt>{L('Water line', 'Nivel del agua')}</dt>
                  <dd>
                    ~{ai.waterLineInches} {L('in', 'pulg')}
                  </dd>
                </div>
              )}
              {ai.occupants > 0 && (
                <div>
                  <dt>{L('People on site', 'Ocupantes')}</dt>
                  <dd>{ai.occupants}</dd>
                </div>
              )}
              <div>
                <dt>{L('AI confidence', 'Confianza de la IA')}</dt>
                <dd class={`conf conf--${ai.confidence}`}>{confidenceLabel(ai.confidence)}</dd>
              </div>
            </dl>
            {report.secondOpinion && (
              <p>
                {L('Second opinion, Gemini in the cloud: ', 'Segunda opinión, Gemini en la nube: ')}
                {report.secondOpinion.agrees ? L('agrees, ', 'coincide, ') : L('differs, ', 'no coincide, ')}
                <SeverityChip level={report.secondOpinion.triage.damageLevel} />
              </p>
            )}
          </>
        )}
        {report.call && (
          <>
            <h3 class="sheet__h3">{L('Your call at the door', 'Su evaluación en la puerta')}</h3>
            <p>
              <SeverityChip level={report.call.level} />
            </p>
            <TagList needs={report.call.needs} />
          </>
        )}
        {report.verified && (
          <p class="detail__label">
            {L('Verified by a volunteer', 'Verificado por un voluntario')}
            {report.verified.aiLevel && ai && report.verified.aiLevel !== ai.damageLevel ? L(` (AI said ${label(report.verified.aiLevel)})`, ` (la IA dijo ${label(report.verified.aiLevel)})`) : ''}
          </p>
        )}

        <h3 class="sheet__h3">{L('Where', 'Dónde')}</h3>
        <p>{area}</p>
        {loc && (
          <p class="detail__label mono">
            {loc.lat.toFixed(5)}, {loc.lng.toFixed(5)}
            {loc.accuracyM ? ` · ±${Math.round(loc.accuracyM)} m` : ''}
          </p>
        )}
      </div>
    </Sheet>
  );
}
