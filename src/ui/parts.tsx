import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { formatBytes, formatMs } from '../ai/ledger';
import type { DeviceAvailability, HybridMode, InferenceSource, Receipt, RouteNotTaken, RoutePlan, RoutingPolicy } from '../ai/types';
import type { DamageLevel, Hazard, Need } from '../data/model';
import type { UrgencyTier } from '../data/stats';
import { damageHint, L, label } from '../i18n';
import { Icon, type IconName } from './icons';
import { isDefined } from './sdk/load';

/** The current time, re-rendering every `ms` while `active`. */
export function useNow(active: boolean, ms = 1000): number {
  const [t, setT] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setT(Date.now());
    const id = setInterval(() => setT(Date.now()), ms);
    return () => clearInterval(id);
  }, [active, ms]);
  return t;
}

/** "45 s" / "2 min" for a wait that is still ahead. */
export function inTime(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 90 ? L(`${s} s`, `${s} s`) : L(`${Math.round(s / 60)} min`, `${Math.round(s / 60)} min`);
}

/** Sentences for a model download that is finishing or seems paused (Hybrid AI card and tour). */
export function downloadNote(progress: number | null, stalled: boolean): { kind: 'finishing' | 'stalled'; text: string } | null {
  if (progress !== null && progress >= 0.999)
    return {
      kind: 'finishing',
      text: L(
        'Download complete. Chrome is unpacking Gemini Nano and loading it, which can take a minute.',
        'Descarga completa. Chrome está desempaquetando Gemini Nano y cargándolo; puede tardar un minuto.',
      ),
    };
  if (stalled)
    return {
      kind: 'stalled',
      text: L(
        'No progress for a while. Chrome downloads in the background and pauses when the disk is nearly full or the connection drops; chrome://on-device-internals shows its state. Lantern keeps working meanwhile.',
        'Sin avance desde hace un rato. Chrome descarga en segundo plano y se detiene si el disco está casi lleno o se cae la conexión; chrome://on-device-internals muestra su estado. Lantern sigue funcionando mientras tanto.',
      ),
    };
  return null;
}

export function modeLabel(m: HybridMode): string {
  return {
    prefer_on_device: L('Prefer on-device', 'Preferir dispositivo'),
    only_on_device: L('On-device only', 'Solo dispositivo'),
    prefer_in_cloud: L('Prefer cloud', 'Preferir nube'),
    only_in_cloud: L('Cloud only', 'Solo nube'),
  }[m];
}

export type TaskName = 'triage' | 'extract' | 'sitrep' | 'secondOpinion';
export function taskLabel(k: TaskName): string {
  return {
    triage: L('Photo triage', 'Evaluación de fotos'),
    extract: L('Live extraction', 'Extracción en vivo'),
    sitrep: L('Situation report', 'Informe de situación'),
    secondOpinion: L('Second opinion', 'Segunda opinión'),
  }[k];
}

/** Where a request ran, in words: "on-device" / "cloud". */
export const sourceWord = (source: InferenceSource) => (source === 'on_device' ? L('on-device', 'dispositivo') : L('cloud', 'nube'));

/** Run 91: where an on-device read runs, in words: on a demo phone, its simulated laptop (the card's words), else this device. */
export const onDeviceWords = (laptop?: boolean) => (laptop ? L('on the laptop', 'en la laptop') : L('on this device', 'en este dispositivo'));

/**
 * Run 89: where a read ran, in words (the result card's band and the tour's line, so the two agree). A yes is
 * claimed only when a photo went and the team asks first (`allow` sends without asking). `laptop`: the demo on
 * a phone showing its simulated laptop, which is not the device in the hand.
 */
export function whereRan(source: InferenceSource, via: 'team_laptop' | undefined, photosOut: number, policy: RoutingPolicy['cloudPhotoPolicy'], laptop?: boolean): string {
  if (via === 'team_laptop') return L('on a team laptop', 'en una laptop del equipo');
  if (source === 'on_device') return onDeviceWords(laptop);
  if (!photosOut) return L('in the cloud', 'en la nube');
  return policy === 'allow' ? L('in the cloud, with the photo', 'en la nube, con la foto') : L('in the cloud, with your OK', 'en la nube, con su permiso');
}

/** `sent`: bytes that left the device for this request (from its receipt), shown after the time. */
export function RouteBadge({
  source,
  ms,
  compact,
  sent,
  via,
  sdk,
  live,
  where,
  how,
}: {
  source: InferenceSource;
  ms?: number;
  compact?: boolean;
  sent?: number;
  via?: 'team_laptop';
  /** Run 60: name the SDK too (the result card and the situation report), right-aligned where there's room. */
  sdk?: boolean;
  /** Run 64: running now (the situation report as it streams): *writing…* where the time goes, and its own class, so a wait for a finished badge doesn't match it. */
  live?: boolean;
  /** Run 89 (the result card): where it ran in words, in place of the short word (a team laptop keeps its own). */
  where?: string;
  /** Run 89 (the result card): what ran it, at the right end, in place of the model: the model and the SDK, or in the
   *  demo its scripted label. Run 92: the time stays in the line (the demo's says it's scripted). */
  how?: ComponentChildren;
}) {
  const device = source === 'on_device';
  // A team laptop's Gemini Nano: on a device, but not this one (a phone never claims its own).
  const team = device && via === 'team_laptop';
  return (
    <span
      class={`${live ? 'route-live' : 'route-badge'} ${device ? 'is-device' : 'is-cloud'}`}
      title={
        // Run 89: the card's line says it all in words, so no tooltip naming a model; run 90: nor in the demo, whose AI is scripted.
        how || import.meta.env.VITE_DEMO === 'true'
          ? undefined
          : live
          ? device
            ? L('Running on this device (Gemini Nano)', 'Se ejecuta en este dispositivo (Gemini Nano)')
            : L('Running in the cloud (Gemini via Firebase AI Logic)', 'Se ejecuta en la nube (Gemini con Firebase AI Logic)')
          : team
          ? L("Ran on a team laptop's Gemini Nano; the photos went there by file, not to the cloud", 'Se ejecutó con Gemini Nano en una laptop del equipo; las fotos llegaron por archivo, no a la nube')
          : device
            ? L('Ran on this device (Gemini Nano)', 'Se ejecutó en este dispositivo (Gemini Nano)')
            : L('Ran in the cloud (Gemini via Firebase AI Logic)', 'Se ejecutó en la nube (Gemini con Firebase AI Logic)')
      }
    >
      {/* Run 60: which model ran, on screen and not only in the tooltip (the demo's is simulated; its banner
          says so). Each part after the first starts with its dot in a box pulled back over the part before
          (CSS, as the route not taken does): mid-line it sits between them, and where a part starts a line
          the dot is clipped, so no line starts with one (*· 78.9 KB enviados* at 320 px did). */}
      <span class="route-badge__in">
        <span class="route-badge__where">
          <Icon name={team ? 'laptop' : device ? 'chip' : 'cloud'} size={14} />
          {team ? L('Team laptop', 'Laptop del equipo') : where ?? (device ? L('On-device', 'Dispositivo') : L('Cloud', 'Nube'))}
        </span>
        {/* Run 90: in the demo, what stood in for the model (the request log, the situation report). */}
        {!compact && !how && <Part>{import.meta.env.VITE_DEMO === 'true' ? L('Scripted AI', 'IA guionizada') : device ? 'Gemini Nano' : 'Gemini'}</Part>}
        {!compact && ms !== undefined && <Part ms>{formatMs(ms)}</Part>}
        {live && <Part ms>{L('writing…', 'redactando…')}</Part>}
        {!compact && team ? (
          <Part ms>{L('0 B to the cloud', '0 B a la nube')}</Part>
        ) : (
          !compact &&
          sent !== undefined && (
            <Part ms>
              {formatBytes(sent)} {L('sent', 'enviados')}
            </Part>
          )
        )}
      </span>
      {how ? <span class="route-badge__sdk">{how}</span> : sdk && !compact && import.meta.env.VITE_DEMO !== 'true' && <span class="route-badge__sdk">Firebase AI Logic</span>}
    </span>
  );
}

function Part({ ms, children }: { ms?: boolean; children: ComponentChildren }) {
  return (
    <span class={`route-badge__part${ms ? ' route-badge__ms' : ''}`}>
      <span class="route-badge__sep">{'\u00a0· '}</span>
      {children}
    </span>
  );
}

/**
 * Run 55: under where a photo assessment ran, the route it didn't take and what that would have
 * cost, in the route strip's own shape (place · why not · bytes), so *0 B sent* sits against
 * *would send 72 KB*. Dashed: it didn't run, so it never has a time. One run of text that wraps
 * like a sentence, and the size stays with *would send*. The dot before the cost goes with it and
 * never ends a line (run 58: *Cloud · only after your yes ·* did, at 390 px); where the cost starts a
 * line, its dot is clipped there (CSS), so it never starts one either. The text is the same.
 */
export function RouteNotTakenLine({ notTaken, offline, askFirst }: { notTaken: RouteNotTaken; offline: boolean; askFirst: boolean }) {
  const nb = (t: string) => t.replace(/ /g, '\u00a0');
  const dot = '\u00a0· ';
  if (notTaken.route === 'in_cloud') {
    // Run 92: the signal and the yes as they are now, not as they were at the read (the signal back, it said
    // *no signal* still; after *Allow for this session*, *only after your yes*).
    const { bytes, photos } = notTaken;
    const why = offline ? L('no signal', 'sin señal') : askFirst ? L('only after your yes', 'solo con su sí') : '';
    const what = photos === 0 ? L('the note only', 'solo la nota') : photos === 1 ? L('with the photo', 'con la foto') : L(`with ${photos} photos`, `con ${photos} fotos`);
    return (
      <span class="route-alt is-cloud" title={L("The route Lantern didn't take: what this assessment would have sent to the cloud", 'La ruta que Lantern no tomó: lo que esta evaluación habría enviado a la nube')}>
        <span class="route-alt__in">
          <span class="route-alt__head">
            <Icon name="cloud" size={14} />
            <span class="route-alt__where">{L('Cloud', 'Nube')}</span>
            {why && `${dot}${why}`}
          </span>
          <span class="route-alt__cost">
            <span class="route-alt__sep">{dot}</span>
            {`${nb(`${L('would send', 'enviaría')} ${formatBytes(bytes)}`)}${photos === 0 ? ',' : ''}`}
          </span>
          {` ${nb(what)}`}
        </span>
      </span>
    );
  }
  const why: Record<Exclude<DeviceAvailability, 'available'>, string> = {
    unsupported: L('no built-in model in this browser', 'este navegador no tiene modelo integrado'),
    unavailable: L("this device can't run it", 'este dispositivo no puede ejecutarlo'),
    downloadable: L('model not downloaded', 'modelo sin descargar'),
    downloading: L('model still downloading', 'el modelo aún se descarga'),
  };
  return (
    <span class="route-alt is-device" title={L("The route Lantern didn't take: Gemini Nano on this device", 'La ruta que Lantern no tomó: Gemini Nano en este dispositivo')}>
      <span class="route-alt__in">
        <span class="route-alt__head">
          <Icon name="chip" size={14} />
          <span class="route-alt__where">{L('On-device', 'Dispositivo')}</span>
          {notTaken.device !== 'available' && `${dot}${why[notTaken.device]}`}
        </span>
        <span class="route-alt__cost">
          <span class="route-alt__sep">{dot}</span>
          {nb(L('would send 0 B', 'enviaría 0 B'))}
        </span>
      </span>
    </span>
  );
}

/** Where the next request would go, before it runs. */
export function PlanHint({ plan }: { plan: RoutePlan }) {
  let icon: IconName = 'route';
  let cls = 'plan-hint';
  if (plan.decision === 'run' && plan.expected === 'on_device') {
    icon = 'chip';
    cls += ' is-device';
  } else if (plan.decision === 'run' && plan.expected === 'in_cloud') {
    icon = 'cloud';
    cls += ' is-cloud';
  } else if (plan.decision === 'needs_consent') {
    icon = 'lock';
    cls += ' is-ask';
  } else {
    icon = 'clock';
    cls += ' is-wait';
  }
  return (
    <p class={cls} role="status">
      <Icon name={icon} size={15} />
      <span>{plan.reason}</span>
    </p>
  );
}

/**
 * The team's priority for a report (its urgency score's tier, stats.ts): the queue row's one chip, and
 * since run 60 the result card's, so a volunteer sees at the door what the team's list will say. A score
 * ranks, not the model.
 */
export function TierChip({ tier, large }: { tier: UrgencyTier; large?: boolean }) {
  return (
    <span class={`tier tier--${tier}${large ? ' tier--lg' : ''}`} title={L("The team's priority: a score of the level, needs and hazards", 'Prioridad del equipo: un puntaje del nivel, las necesidades y los peligros')}>
      {L(tier, { critical: 'crítico', high: 'alto', medium: 'medio', low: 'bajo' }[tier])}
    </span>
  );
}

export function SeverityChip({ level, large }: { level: DamageLevel; large?: boolean }) {
  return (
    <span class={`sev sev--${level} ${large ? 'sev--lg' : ''}`} title={damageHint(level)}>
      <span class="sev__dot" aria-hidden="true" />
      {label(level)}
    </span>
  );
}

export const NEED_ICON: Partial<Record<Need, IconName>> = {
  trapped: 'alert',
  medical: 'medical',
  power_dependent_medical: 'bolt',
  mobility_assistance: 'users',
  shelter: 'home',
  water: 'drop',
};
export const HAZARD_ICON: Partial<Record<Hazard, IconName>> = {
  fire_or_smoke: 'flame',
  gas_leak: 'alert',
  downed_power_lines: 'bolt',
  standing_water: 'drop',
  structural_collapse: 'home',
};

/** Every tag has a glyph (run 43): a hazard without one of its own shows the hazard sign, a need the people sign. */
export function TagList({ needs = [], hazards = [] }: { needs?: Need[]; hazards?: Hazard[] }) {
  if (!needs.length && !hazards.length) return null;
  return (
    <ul class="tags" aria-label={L('Needs and hazards', 'Necesidades y peligros')}>
      {needs.map((n) => (
        <li key={n} class={`tag tag--need${n === 'trapped' ? ' tag--trapped' : ''}`}>
          <Icon name={NEED_ICON[n] ?? 'users'} size={13} />
          {label(n)}
        </li>
      ))}
      {hazards.map((h) => (
        <li key={h} class="tag tag--hazard">
          <Icon name={HAZARD_ICON[h] ?? 'alert'} size={13} />
          {label(h)}
        </li>
      ))}
    </ul>
  );
}

/**
 * Run 68: a fallback's bytes said by where they went. When an answer came after a cloud try that failed
 * having sent its request (the drill's cut, or a real one), the summary gives the answer's own bytes
 * (*0 B sent* for Gemini Nano's) and then the failed try's, so a redraft never reads *on-device · … ·
 * 3.5 KB sent*. Every other receipt reads as before.
 */
function triedText(receipt: Receipt): { answerBytes: number; tried: string } | null {
  const answer = receipt.source ? receipt.attempts.filter((a) => a.ok).at(-1) : undefined;
  const failed = answer ? receipt.attempts.filter((a) => !a.ok && a.cloudBytes > 0) : [];
  if (!answer || !failed.length) return null;
  // A non-breaking space keeps "3.0 KB" whole at 320 px (Spanish split it as "3.0 / KB").
  const b = formatBytes(failed.reduce((n, a) => n + a.cloudBytes, 0)).replace(' ', ' ');
  // Cut: the drill's staged loss, or a connection that dropped. A refusal or a timeout failed; it wasn't cut.
  const cut = failed.every((a) => a.staged || a.cause === 'offline');
  const n = failed.length;
  return {
    answerBytes: answer.cloudBytes,
    tried:
      n === 1
        ? L(`${b} went on the cloud try that ${cut ? 'was cut' : 'failed'}`, `${b} salieron en el intento en la nube que ${cut ? 'se cortó' : 'falló'}`)
        : L(`${b} went on ${n} cloud tries that ${cut ? 'were cut' : 'failed'}`, `${b} salieron en ${n} intentos en la nube que ${cut ? 'se cortaron' : 'fallaron'}`),
  };
}

/** Run 90: what a card shows before it has anything, its icon in a soft disc beside the sentence. */
export function Empty({ icon, children }: { icon: IconName; children: ComponentChildren }) {
  return (
    <p class="empty">
      <Icon name={icon} size={20} />
      <span>{children}</span>
    </p>
  );
}

export function ReceiptView({ receipt, open: initiallyOpen = false, title }: { receipt: Receipt; open?: boolean; title?: string }) {
  const [open, setOpen] = useState(initiallyOpen);
  const sent = receipt.attempts.reduce((a, b) => a + b.cloudBytes, 0);
  const photosOut = receipt.attempts.reduce((a, b) => a + b.photosSentToCloud, 0);
  const split = triedText(receipt);
  return (
    <div class="receipt">
      <button class="receipt__toggle" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="route" size={14} />
        <span>{title ?? L('Route receipt', 'Recibo de ruta')}</span>
        <span class="receipt__summary">
          {receipt.source ? sourceWord(receipt.source) : L('not run', 'sin ejecutar')} · {formatMs(receipt.totalMs)} · {formatBytes(split ? split.answerBytes : sent)} {L('sent', 'enviados')}
          {split ? ` · ${split.tried}` : ''}
          {photosOut ? L(` · ${photosOut} photo${photosOut === 1 ? '' : 's'} out`, ` · ${photosOut} foto${photosOut === 1 ? '' : 's'} enviada${photosOut === 1 ? '' : 's'}`) : ''}
        </span>
      </button>
      {open && (
        <div class="receipt__body">
          <p class="receipt__reason">
            <strong>{L('Why:', 'Por qué:')}</strong> {receipt.plan.reason}
          </p>
          <ol class="receipt__attempts">
            {receipt.attempts.map((a, i) => (
              <li key={i} class={a.ok ? 'ok' : 'fail'}>
                <span class="mono">{modeLabel(a.mode)}</span>
                <span class="receipt__to">
                  <Icon name="arrowUp" size={14} class="icon--to" />
                  {a.source ? sourceWord(a.source) : '—'}
                </span>
                {/* Time, bytes and status wrap together, so a narrow phone never leaves "ok" alone on a line. */}
                <span class="receipt__stats">
                  <span>{formatMs(a.ms)}</span>
                  <span>
                    {formatBytes(a.cloudBytes)} {L('out', 'enviados')}
                  </span>
                  {a.ok && <span class="receipt__ok">ok</span>}
                </span>
                {/* Run 68: a lost connection's raw line (*TypeError: network error*) reads like a bug: the drill's
                    cut gets plain words for what happened, and a real drop has its sentence already. The raw text
                    stays in the tooltip, for whoever deployed Lantern. Other causes keep their technical line. */}
                {!a.ok && <span title={a.cause === 'offline' && !a.staged ? a.detail : undefined}>{a.error}</span>}
                {!a.ok && a.staged && (
                  <span class="receipt__note" title={a.detail}>
                    {L("No signal: the cloud's answer stopped partway, and Lantern dropped its draft.", 'Sin señal: la respuesta de la nube se cortó a medias, y Lantern descartó su borrador.')}
                  </span>
                )}
                {!a.ok && !a.staged && a.cause !== 'offline' && a.detail && a.detail !== a.error && <code class="receipt__detail">{a.detail}</code>}
              </li>
            ))}
          </ol>
          {receipt.trappedCheck && (
            <p class="receipt__note">
              {receipt.trappedCheck.kept
                ? L(
                    `“Person trapped” was asked about again on this device, and kept (${formatMs(receipt.trappedCheck.ms)}).`,
                    `Se volvió a preguntar por «Persona atrapada» en este dispositivo, y se mantuvo (${formatMs(receipt.trappedCheck.ms)}).`,
                  )
                : L(
                    `“Person trapped” was asked about again on this device, twice: neither answer found anyone trapped, so it was dropped (${formatMs(receipt.trappedCheck.ms)}).`,
                    `Se volvió a preguntar por «Persona atrapada» en este dispositivo, dos veces: ninguna respuesta encontró a nadie atrapado, así que se quitó (${formatMs(receipt.trappedCheck.ms)}).`,
                  )}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** `focusableTitle`: the title can take focus from script (tabindex -1), to move a visitor to new content. */
export function Card({
  title,
  icon,
  children,
  actions,
  class: cls,
  id,
  focusableTitle,
}: {
  title?: string;
  icon?: IconName;
  children: ComponentChildren;
  actions?: ComponentChildren;
  class?: string;
  id?: string;
  focusableTitle?: boolean;
}) {
  return (
    <section class={`card ${cls ?? ''}`} aria-labelledby={id ? `${id}-title` : undefined} id={id}>
      {(title || actions) && (
        <header class="card__head">
          {title && (
            <h2 class="card__title" id={id ? `${id}-title` : undefined} tabIndex={focusableTitle ? -1 : undefined}>
              {icon && <Icon name={icon} size={17} />}
              {title}
            </h2>
          )}
          {actions && <div class="card__actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  confirm,
  describedBy,
}: {
  value: T;
  options: { value: T; label: string; icon?: IconName }[];
  onChange: (v: T) => void;
  label: string;
  /** What a change does, for a person to approve: an AI agent may not change this control alone. */
  confirm?: string;
  /** The id of a note read with the control (e.g. a team policy that overrides it). */
  describedBy?: string;
}) {
  // The prop drives the checked item: ui-sdk's own change is cancelled and comes back as the prop.
  // Before the elements upgrade (they load after first paint), the native buttons inside still work.
  return (
    <ui-segmented-control
      class="segmented"
      aria-label={label}
      aria-describedby={describedBy}
      data-agent-confirm={confirm}
      value={value}
      onvaluechange={(e) => {
        e.preventDefault();
        const v = e.detail.value as T | null;
        if (v !== null && v !== value) onChange(v);
      }}
    >
      {options.map((o) => (
        <ui-segmented-control-item key={o.value} value={o.value} as-child>
          <button type="button" class={o.value === value ? 'is-on' : ''} onClick={() => !isDefined('ui-segmented-control') && onChange(o.value)}>
            {o.icon && <Icon name={o.icon} size={14} />}
            {o.label}
          </button>
        </ui-segmented-control-item>
      ))}
    </ui-segmented-control>
  );
}

export function SwitchField({ checked, onChange, label, description }: { checked: boolean; onChange: (on: boolean) => void; label: string; description?: ComponentChildren }) {
  return (
    <ui-field
      class="toggle"
      onClick={(e) => {
        if (!isDefined('ui-switch') && (e.target as Element).closest('ui-switch, ui-field-label')) onChange(!checked);
      }}
    >
      <ui-switch
        class="switch"
        checked={checked}
        oncheckedchange={(e) => {
          e.preventDefault();
          if (e.detail.value !== checked) onChange(e.detail.value);
        }}
      >
        <ui-switch-thumb class="switch__thumb" />
      </ui-switch>
      <span>
        <ui-field-label class="toggle__label">{label}</ui-field-label>
        {description && <ui-field-description class="muted">{description}</ui-field-description>}
      </span>
    </ui-field>
  );
}

export function Spinner({ label }: { label?: string }) {
  return <span class="spinner" role="progressbar" aria-label={label ?? L('Working', 'Procesando')} />;
}

export function timeAgo(t: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return L('just now', 'ahora');
  const m = Math.round(s / 60);
  if (m < 60) return L(`${m} min ago`, `hace ${m} min`);
  const h = Math.round(m / 60);
  if (h < 24) return L(`${h} h ago`, `hace ${h} h`);
  return new Date(t).toLocaleDateString();
}

/**
 * Minimal, safe Markdown renderer for situation reports (headings, lists, bold, paragraphs).
 * Builds VNodes — never innerHTML — so model output cannot inject markup.
 */
export function Markdown({ text }: { text: string }): JSX.Element {
  const blocks: JSX.Element[] = [];
  const lines = text.replace(/\r/g, '').split('\n');
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join(' '))}</p>);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, i) => <li key={i}>{inline(it)}</li>);
    blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    if (h) {
      flushPara();
      flushList();
      const level = Math.min(4, h[1].length + 1);
      const Tag = `h${level}` as 'h2' | 'h3' | 'h4';
      blocks.push(<Tag key={blocks.length}>{inline(h[2])}</Tag>);
    } else if (ol || ul) {
      flushPara();
      const ordered = !!ol;
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push((ol ?? ul)![1]);
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  // Model output is always English (one language for the coordinator): a screen reader reads it with an English voice.
  return (
    <div class="md" lang="en">
      {blocks}
    </div>
  );
}

function inline(s: string): (string | JSX.Element)[] {
  const out: (string | JSX.Element)[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\b(R\d{2,3})\b/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[1]) out.push(<strong key={m.index}>{m[1]}</strong>);
    else if (m[2]) out.push(<code key={m.index}>{m[2]}</code>);
    else if (m[3]) out.push(<span key={m.index} class="ref">{m[3]}</span>);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
