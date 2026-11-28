import { signal } from '@preact/signals';
import { useRef, useState } from 'preact/hooks';
import { deviceHelp, hasPromptApi } from '../ai/device';
import { browserFrom, buildDiagnostics, probeCapabilities } from '../ai/diagnostics';
import { formatBytes, formatMs, median } from '../ai/ledger';
import { POLICY_KEYS } from '../ai/policy';
import { planRoute } from '../ai/router';
import type { Consent, DeviceAvailability, RouteContext, RouteOverride, RoutingPolicy, TaskMeta } from '../ai/types';
import { count, L, uiLang } from '../i18n';
import { lazyChunk } from '../app/lazyChunk';
import { isRanked } from '../data/stats';
import { useController } from './context';
import { isGone, UpdatedLine } from './notLoaded';
import type { DemoControls } from './Demo';
import { clipboardWritable } from './frame';
import { Icon } from './icons';
import { useKeepFocus } from './keepFocus';
import { photoClause, photoRule } from './photoRule';
import { Card, downloadNote, Empty, modeLabel, PlanHint, ReceiptView, RouteBadge, Segmented, Spinner, SwitchField, taskLabel, timeAgo } from './parts';

/** The on-device check's code loads when it is opened; a failed load can be tried again. */
const selfCheck = lazyChunk('SelfCheck', () => import('./SelfCheck'));

export function HybridView({ appCheck, projectId, demo }: { appCheck: string; projectId: string; demo?: DemoControls }) {
  return (
    <div class="hybrid-grid">
      <DeviceCard demo={!!demo} />
      <LedgerCard />
      <RouteMatrix />
      <PolicyCard demo={!!demo} />
      <ControlsCard appCheck={appCheck} projectId={projectId} demo={demo} />
      <RequestLog />
      <DiagnosticsCard appCheck={appCheck} demo={!!demo} />
    </div>
  );
}

/**
 * A copyable plain-text report for testing on real hardware: Gemini Nano availability per
 * capability, download state, cloud status and the last routes. No notes, names or photos.
 */
/** The on-device check's report lines (formatted when the report is built), kept for the session. */
const selfCheckFormat = signal<((now: number) => string[]) | null>(null);

function DiagnosticsCard({ appCheck, demo }: { appCheck: string; demo: boolean }) {
  const { state } = useController();
  const [report, setReport] = useState<string | null>(null);
  const [copied, setCopied] = useState<'idle' | 'ok' | 'failed'>('idle');
  const [Check, setCheck] = useState<(typeof import('./SelfCheck'))['OnDeviceCheck'] | null>(null);
  const [checkLoad, setCheckLoad] = useState<'idle' | 'loading' | 'failed' | 'gone'>('idle');
  const preRef = useRef<HTMLPreElement>(null);
  const nanoReady = state.device.value === 'available';

  const openCheck = async () => {
    if (checkLoad === 'loading') return;
    setCheckLoad('loading');
    try {
      const m = await selfCheck.load();
      setCheck(() => m.OnDeviceCheck);
      setCheckLoad('idle');
    } catch (e) {
      setCheckLoad(isGone(e) ? 'gone' : 'failed');
    }
  };

  const build = async () => {
    setCopied('idle');
    const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
    let full: string | undefined;
    try {
      const uad = (navigator as Navigator & { userAgentData?: { getHighEntropyValues(h: string[]): Promise<{ fullVersionList?: { brand: string; version: string }[] }> } }).userAgentData;
      const v = await uad?.getHighEntropyValues(['fullVersionList']);
      full = v?.fullVersionList?.find((b) => b.brand === 'Google Chrome')?.version;
    } catch {
      /* not available: the UA string is enough */
    }
    const capabilities = await probeCapabilities(globalThis);
    const { policy, sources } = state.policy.value;
    setReport(
      buildDiagnostics({
        version: __APP_VERSION__,
        build: demo ? 'demo' : 'production',
        browser: browserFrom(ua, full),
        platform: (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || 'unknown',
        online: state.online.value,
        promptApi: hasPromptApi(globalThis),
        device: demo ? `${state.device.value} (simulated by the demo; the lines below are this browser's real Prompt API)` : state.device.value,
        capabilities,
        download: { progress: state.downloadProgress.value, stalled: state.downloadStalled.value, error: state.downloadErrorDetail.value ?? state.downloadError.value },
        appCheck,
        cloudProblem: state.cloudProblem.value,
        cloudCalls: { used: state.cloudCallsUsed.value, cap: policy.cloudCallsPerSession },
        policy,
        policySources: sources,
        receipts: state.receipts.value,
        ...(selfCheckFormat.value ? { selfCheck: selfCheckFormat.value(Date.now()) } : {}),
        now: Date.now(),
      }),
    );
  };

  const copy = async () => {
    if (!report) return;
    try {
      if (!clipboardWritable()) throw new Error('clipboard blocked');
      await navigator.clipboard.writeText(report);
      setCopied('ok');
    } catch {
      // Clipboard blocked (e.g. inside a sandboxed frame): select the text for a manual copy.
      const sel = window.getSelection();
      if (preRef.current && sel) {
        const range = document.createRange();
        range.selectNodeContents(preRef.current);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      setCopied('failed');
    }
  };

  return (
    <Card title={L('Diagnostics', 'Diagnóstico')} icon="chip" id="diagnostics" class="diagnostics">
      <p class="muted">
        {L(
          'For testing on real hardware: a check of Gemini Nano on this device, then a report to copy. Neither includes notes, names, photos or places.',
          'Para probar en equipos reales: una comprobación de Gemini Nano en este dispositivo y luego un informe para copiar. Ninguno incluye notas, nombres, fotos ni lugares.',
        )}
      </p>
      <h3 class="diagnostics__sub">{L('On-device check', 'Comprobación en el dispositivo')}</h3>
      <p class="muted">
        {L(
          "Lantern's bundled samples (fictional notes and drawings) through the real assessment prompt, on this device's Gemini Nano only: usable JSON, time, the level beside the reference, names found. Nothing is kept.",
          'Los ejemplos incluidos de Lantern (notas ficticias y dibujos) con el mismo pedido de evaluación, solo en el Gemini Nano de este dispositivo: JSON utilizable, tiempo, nivel junto a la referencia, nombres hallados. No se guarda nada.',
        )}
      </p>
      {Check ? (
        <Check
          demo={demo}
          onLines={(format) => {
            selfCheckFormat.value = format;
            void build();
          }}
        />
      ) : nanoReady ? (
        <div class="btn-row">
          {/* Loading: aria-disabled, not disabled (which Chrome blurs); once loaded, the check takes focus from it. */}
          <button
            type="button"
            class="btn btn--sm"
            aria-disabled={checkLoad === 'loading' ? 'true' : undefined}
            aria-busy={checkLoad === 'loading' ? 'true' : undefined}
            data-focus-group="selfcheck"
            onClick={() => void openCheck()}
          >
            <Icon name="chip" size={15} /> {L('Run the on-device check', 'Hacer la comprobación en el dispositivo')}
          </button>
        </div>
      ) : (
        <p class="muted">
          {L(
            'It runs once Gemini Nano is ready on this device. If Chrome has it for text but not for photos, the report below says so (text+image).',
            'Se puede hacer cuando Gemini Nano esté listo en este dispositivo. Si Chrome lo tiene para texto pero no para fotos, el informe de abajo lo dice (text+image).',
          )}
        </p>
      )}
      {checkLoad === 'gone' && <UpdatedLine />}
      {checkLoad === 'failed' && (
        <p class="error" role="alert">
          {L("Couldn't load the check. Try again once online.", 'No se pudo cargar la comprobación. Vuelva a intentarlo con conexión.')}
        </p>
      )}
      <h3 class="diagnostics__sub">{L('Report', 'Informe')}</h3>
      <p class="muted">
        {L(
          'What this browser can run on-device (text, Spanish, photos), the download, the cloud, the last routes and the check.',
          'Lo que puede ejecutar este navegador en el dispositivo (texto, español, fotos), la descarga, la nube, las últimas rutas y la comprobación.',
        )}
      </p>
      <div class="btn-row">
        <button type="button" class="btn btn--sm" onClick={() => void build()}>
          <Icon name="refresh" size={15} /> {report ? L('Refresh report', 'Actualizar el informe') : L('Create report', 'Crear el informe')}
        </button>
        {report && (
          <button type="button" class="btn btn--sm btn--ghost" onClick={() => void copy()}>
            {L('Copy', 'Copiar')}
          </button>
        )}
      </div>
      {copied === 'ok' && <p class="muted" role="status">{L('Copied.', 'Copiado.')}</p>}
      {copied === 'failed' && (
        <p class="muted" role="status">
          {L('Copying is blocked here; the text is selected, so copy it by hand.', 'Aquí no se puede copiar automáticamente; el texto está seleccionado para copiarlo a mano.')}
        </p>
      )}
      {report && (
        <pre class="diagnostics__report" ref={preRef} tabIndex={0} aria-label={L('Diagnostics report', 'Informe de diagnóstico')}>
          {report}
        </pre>
      )}
    </Card>
  );
}

function deviceTitle(d: DeviceAvailability): string {
  return {
    available: L('Gemini Nano ready', 'Gemini Nano listo'),
    downloading: L('Downloading Gemini Nano', 'Descargando Gemini Nano'),
    downloadable: L('Gemini Nano available to download', 'Gemini Nano disponible para descargar'),
    unavailable: L('On-device model unavailable here', 'El modelo local no está disponible aquí'),
    unsupported: L('No built-in model in this browser', 'Este navegador no tiene un modelo integrado'),
  }[d];
}

const DEVICE_HELP_ES: Record<DeviceAvailability, string> = {
  available: 'Gemini Nano está listo. La evaluación y la extracción en vivo corren en este dispositivo, incluso sin conexión.',
  downloading: 'Chrome está descargando Gemini Nano. Mientras tanto, Lantern usa la nube (con su permiso para las fotos) o guarda el trabajo para después.',
  downloadable: 'Gemini Nano puede correr en este dispositivo. Descárguelo una vez (unos GB) para trabajar sin conexión y mantener las fotos aquí.',
  unavailable: 'Este dispositivo o perfil de Chrome no puede ejecutar Gemini Nano (hardware, espacio o ajustes). Lantern usa la nube en su lugar.',
  unsupported: 'Use Chrome 148 o posterior en una computadora para la IA en el dispositivo; todo lo demás funciona con la nube.',
};

function DeviceCard({ demo }: { demo: boolean }) {
  const { state, actions, plan } = useController();
  const d = state.device.value;
  const progress = state.downloadProgress.value;
  const [checking, setChecking] = useState(false);
  const rule = photoClause(state.policy.value.policy.cloudPhotoPolicy, state.sessionConsent.value, state.override.value);
  // The help lines describe Auto; under the override (or a cloud-only policy) say what holds instead.
  const triage = plan({ kind: 'triage', photos: 1 });
  const kept = state.override.value === 'device' && (d === 'downloading' || d === 'unavailable' || d === 'unsupported');
  // The enable button goes once Gemini Nano is ready: focus moves to the new state's title.
  useKeepFocus('device-enable', () => [document.getElementById('device-state')]);
  return (
    <Card title={L('On-device model', 'Modelo en el dispositivo')} icon="chip" id="device" class={`device device--${d}`}>
      <div class="device__status">
        <span class={`device__orb is-${d}`} aria-hidden="true" />
        <div>
          <p class="device__title" id="device-state" tabIndex={-1}>
            {deviceTitle(d)}
          </p>
          <p class="muted">
            {kept
              ? L(
                  'The route override keeps AI on this device, so nothing runs until Gemini Nano is ready here; reports are saved.',
                  'Forzar ruta mantiene la IA en este dispositivo, así que nada corre hasta que Gemini Nano esté listo aquí; los informes se guardan.',
                )
              : d === 'available' && !(triage.decision === 'run' && triage.expected === 'on_device')
                ? L(
                    'Gemini Nano is ready. Live extraction runs on this device, even offline; photo triage takes the route shown in Routing right now.',
                    'Gemini Nano está listo. La extracción en vivo corre en este dispositivo, incluso sin conexión; la evaluación de fotos toma la ruta que indica Ruta en este momento.',
                  )
                : d === 'downloading' && rule
                  ? L(
                      `Chrome is downloading Gemini Nano. Until it finishes, Lantern uses the cloud (${rule.en}) or saves work for later.`,
                      `Chrome está descargando Gemini Nano. Mientras tanto, Lantern usa la nube (${rule.es}) o guarda el trabajo para después.`,
                    )
                  : L(deviceHelp(d), DEVICE_HELP_ES[d])}
          </p>
          {d !== 'unsupported' && (
            <p class="device__langs">
              <Icon name="globe" size={13} />{' '}
              {state.noteLanguage.value === 'es'
                ? L('Checked for English + Spanish notes (photos and text in, English out)', 'Revisado para notas en inglés y español (entran fotos y texto, sale inglés)')
                : L('Checked for English notes (photos and text in, English out)', 'Revisado para notas en inglés (entran fotos y texto, sale inglés)')}
            </p>
          )}
          {/* Which devices run Gemini Nano at all, whatever this one's state: true in both builds. It
              names the computer, not "desktop Chrome": the no-built-in-AI line above already says that. */}
          <p class="device__where">
            <Icon name="chip" size={13} />
            <span>
              {L(
                'Gemini Nano needs a computer with Windows, macOS or Linux, or a Chromebook Plus, with 16 GB of RAM or a GPU with more than 4 GB. Chrome on Android and iOS has none yet.',
                'Gemini Nano necesita una computadora con Windows, macOS o Linux, o una Chromebook Plus, con 16 GB de RAM o una GPU de más de 4 GB. Chrome en Android e iOS aún no lo tiene.',
              )}
              {/* Run 58: with a simulated browser that has none, "simulates it" read as if it ran here. */}
              {demo &&
                (d === 'unsupported' || d === 'unavailable'
                  ? L(' Here the demo simulates a device without it.', ' Aquí la demo simula un dispositivo sin él.')
                  : L(' This demo simulates it.', ' Esta demo lo simula.'))}
            </span>
          </p>
        </div>
      </div>
      {progress !== null && (
        <div class="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label={L('Model download', 'Descarga del modelo')}>
          <span style={{ width: `${Math.max(3, progress * 100)}%` }} />
          <em>{Math.round(progress * 100)}%</em>
        </div>
      )}
      {(() => {
        const note = downloadNote(progress, state.downloadStalled.value);
        return note && <p class={note.kind === 'stalled' ? 'warn' : 'muted'}>{note.text}</p>;
      })()}
      {state.downloadError.value && (
        <p class="error" role="alert">
          {state.downloadError.value}
          {state.downloadErrorDetail.value && <code class="receipt__detail">{state.downloadErrorDetail.value}</code>}
        </p>
      )}
      <div class="btn-row">
        {(d === 'downloadable' || d === 'downloading') && (
          // aria-disabled, not disabled, while it prepares: Chrome blurs a disabled button, and a
          // keyboard user would be dropped to the top of the page.
          <button
            type="button"
            class="btn btn--primary"
            aria-disabled={progress !== null ? 'true' : undefined}
            data-focus-group="device-enable"
            onClick={() => {
              if (progress === null) void actions.enableOnDevice();
            }}
          >
            {progress !== null ? <Spinner /> : <Icon name="download" size={16} />}
            {progress !== null
              ? L('Preparing…', 'Preparando…')
              : d === 'downloading'
                ? L('Continue setup', 'Continuar la instalación')
                : L('Enable on-device AI', 'Activar la IA en el dispositivo')}
          </button>
        )}
        <button
          type="button"
          class="btn btn--ghost"
          onClick={async () => {
            setChecking(true);
            await actions.refreshDevice();
            setChecking(false);
          }}
        >
          {checking ? <Spinner /> : <Icon name="refresh" size={16} />} {L('Re-check', 'Revisar de nuevo')}
        </button>
      </div>
      {(d === 'unsupported' || d === 'unavailable') && (
        <details class="help">
          <summary>{L('How to enable Gemini Nano in Chrome', 'Cómo activar Gemini Nano en Chrome')}</summary>
          <ol>
            <li>
              {L(
                'Use Chrome 148 or later on a desktop (Windows, macOS, Linux, or ChromeOS on a Chromebook Plus). The Prompt API with image input is on by default there: no flags.',
                'Use Chrome 148 o posterior en una computadora (Windows, macOS, Linux, o ChromeOS en una Chromebook Plus). Ahí la Prompt API con imágenes viene activada: sin flags.',
              )}
            </li>
            <li>
              {L(
                'The model needs about 20 GB of free disk, and a GPU with more than 4 GB of memory or 16 GB of RAM. Check ',
                'El modelo necesita unos 20 GB libres en disco y una GPU con más de 4 GB de memoria o 16 GB de RAM. Revise ',
              )}
              <code>chrome://on-device-internals</code>
              {L(' for its status, then come back and press Re-check.', ' para ver su estado; luego vuelva y pulse Revisar de nuevo.')}
            </li>
            <li>
              {L('On an older Chrome, open ', 'En un Chrome anterior, abra ')}
              <code>chrome://flags/#prompt-api-for-gemini-nano-multimodal-input</code>
              {L(', set it to Enabled, and relaunch.', ', elija Enabled y reinicie Chrome.')}
            </li>
          </ol>
        </details>
      )}
    </Card>
  );
}

function LedgerCard() {
  const { state, actions } = useController();
  const l = state.ledger.value;
  const policy = state.policy.value.policy.cloudPhotoPolicy;
  const total = l.onDeviceRuns + l.cloudRuns;
  const devicePct = total ? Math.round((l.onDeviceRuns / total) * 100) : 0;
  return (
    <Card
      title={L('Privacy ledger', 'Registro de privacidad')}
      icon="shield"
      id="ledger"
      class="ledger"
      focusableTitle
      actions={
        <button type="button" class="link-btn" onClick={() => actions.resetLedger()}>
          {L('Reset', 'Reiniciar')}
        </button>
      }
    >
      <div class="ledger__big">
        <div>
          <span class="ledger__num is-device">{l.photosOnDevice}</span>
          <span class="ledger__label">
            {l.photosOnDevice === 1
              ? L('photo analyzed on this device', 'foto analizada en este dispositivo')
              : L('photos analyzed on this device', 'fotos analizadas en este dispositivo')}
          </span>
        </div>
        <div>
          <span class={`ledger__num ${l.photosToCloud ? 'is-cloud' : 'is-zero'}`}>{l.photosToCloud}</span>
          <span class="ledger__label">
            {l.photosToCloud === 1 ? L('photo sent to the cloud', 'foto enviada a la nube') : L('photos sent to the cloud', 'fotos enviadas a la nube')}
            {/* Under the team's allow policy nobody was asked: no "with consent" to claim. */}
            {policy !== 'allow' && L(' (with consent)', ' (con permiso)')}
          </span>
        </div>
        <div>
          <span class="ledger__num">{formatBytes(l.bytesToCloud)}</span>
          <span class="ledger__label">{L('total data sent to cloud AI', 'datos enviados a la IA en la nube')}</span>
        </div>
      </div>
      <span class="field__label split__label">{L('AI requests, by where they ran', 'Solicitudes de IA, según dónde corrieron')}</span>
      <div
        class="split"
        aria-label={total ? L(`${devicePct}% of AI runs on-device`, `${devicePct}% de la IA corrió en el dispositivo`) : L('No AI requests yet', 'Aún no hay solicitudes de IA')}
      >
        {/* Only non-empty segments render, so a 0 never leaves a sliver of border behind. Before
            the first request the track is neutral: an all-green bar would read as "all on-device". */}
        {!total && <span class="split__empty">{L('No AI requests yet', 'Aún no hay solicitudes de IA')}</span>}
        {l.onDeviceRuns > 0 && (
          <span class="split__device" style={{ flexGrow: l.onDeviceRuns }}>
            {`${l.onDeviceRuns} ${L('on-device', 'en el dispositivo')}`}
          </span>
        )}
        {l.cloudRuns > 0 && (
          <span class="split__cloud" style={{ flexGrow: l.cloudRuns }}>
            {`${l.cloudRuns} ${L('cloud', 'en la nube')}`}
          </span>
        )}
      </div>
      <dl class="facts facts--3">
        <div>
          <dt>{L('Median on-device', 'Mediana en dispositivo')}</dt>
          <dd>{formatMs(median(l.deviceMs))}</dd>
        </div>
        <div>
          <dt>{L('Median cloud', 'Mediana en la nube')}</dt>
          <dd>{formatMs(median(l.cloudMs))}</dd>
        </div>
        <div>
          <dt>{L('Automatic fallbacks', 'Respaldos automáticos')}</dt>
          <dd>{l.fallbacks}</dd>
        </div>
      </dl>
    </Card>
  );
}

/** Live: where each task would run right now, and why. */
function RouteMatrix() {
  const { state } = useController();
  const ctx: RouteContext = {
    online: state.online.value,
    device: state.device.value,
    policy: state.policy.value.policy,
    photoConsent: state.sessionConsent.value,
    override: state.override.value,
    cloudCallsUsed: state.cloudCallsUsed.value,
    lang: uiLang.value,
  };
  const assessed = state.incidentReports.value.filter(isRanked).length;
  const rows: { meta: TaskMeta; note: string }[] = [
    { meta: { kind: 'extract', photos: 0 }, note: L('while you type', 'mientras escribe') },
    { meta: { kind: 'triage', photos: 1 }, note: L('photo + note', 'foto + nota') },
    { meta: { kind: 'secondOpinion', photos: 1 }, note: L('same photo, bigger model', 'misma foto, modelo más grande') },
    { meta: { kind: 'sitrep', photos: 0, items: assessed }, note: `${count(assessed, ['report', 'reports'], ['informe', 'informes'])}${L(', de-identified', ', sin datos personales')}` },
  ];
  return (
    <Card title={L('Routing right now', 'Ruta en este momento')} icon="route" id="matrix" class="matrix">
      <p class="muted">
        {L(
          'Each task has its own policy. This updates live as connectivity, the model and Remote Config change.',
          'Cada tarea tiene su propia política. Se actualiza en vivo según la conexión, el modelo y Remote Config.',
        )}
      </p>
      <ul class="matrix__rows">
        {rows.map(({ meta, note }) => {
          const plan = planRoute(meta, ctx);
          return (
            <li key={meta.kind}>
              <div class="matrix__task">
                <strong>{taskLabel(meta.kind)}</strong>
                <span class="muted">{note}</span>
              </div>
              <div class="matrix__plan">
                <span class={`mode-pill ${plan.decision !== 'run' ? `is-${plan.decision}` : ''}`}>
                  {/* Cloud first with Lantern's own device fallback is the policy's prefer_in_cloud, not "Cloud only". */}
                  {plan.decision === 'run'
                    ? modeLabel(plan.fallback && plan.mode === 'only_in_cloud' ? 'prefer_in_cloud' : plan.mode!)
                    : plan.decision === 'needs_consent'
                      ? L('Ask first', 'Preguntar antes')
                      : plan.decision === 'defer'
                        ? L('Save & wait', 'Guardar y esperar')
                        : L('Unavailable', 'No disponible')}
                </span>
                <PlanHint plan={plan} />
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function policyDesc(k: keyof RoutingPolicy): string {
  return {
    triageMode: L('Photo triage route', 'Ruta de evaluación de fotos'),
    sitrepMode: L('Situation report route', 'Ruta del informe de situación'),
    cloudPhotoPolicy: L('Photos to cloud', 'Fotos a la nube'),
    liveExtract: L('Live extraction', 'Extracción en vivo'),
    runtimeFallback: L('Runtime fallback', 'Respaldo en ejecución'),
    secondOpinionAt: L('Suggest second opinion at', 'Sugerir segunda opinión con'),
    cloudModel: L('Cloud model', 'Modelo en la nube'),
    sitrepCloudModel: L('Sitrep cloud model', 'Modelo en la nube del informe'),
    maxDeviceSitrepItems: L('On-device sitrep lines', 'Líneas del informe en dispositivo'),
    maxCloudSitrepItems: L('Cloud sitrep lines', 'Líneas del informe en la nube'),
    cloudCallsPerSession: L('Cloud calls / session', 'Llamadas a la nube / sesión'),
    extractDebounceMs: L('Extraction debounce (ms)', 'Pausa de extracción (ms)'),
    deviceTimeoutS: L('On-device time limit (s)', 'Límite en el dispositivo (s)'),
  }[k];
}

function PolicyCard({ demo }: { demo: boolean }) {
  const { state } = useController();
  const { policy, sources, rejected } = state.policy.value;
  // Phones show the three routing rows first; the other ten are one tap away (desktop shows all).
  const [all, setAll] = useState(false);
  const keys = Object.keys(POLICY_KEYS) as (keyof RoutingPolicy)[];
  return (
    <Card title={L('Routing policy', 'Política de ruta')} icon="layers" id="policy" class={`policy ${all ? 'is-all' : ''}`}>
      <p class="muted">
        {L(
          "Tuned live from Firebase Remote Config — no redeploy. The device's AI capability is sent as a custom signal so policy can target device classes.",
          'Se ajusta en vivo desde Firebase Remote Config, sin volver a publicar. La capacidad de IA del dispositivo se envía como señal personalizada para dirigir la política por tipo de dispositivo.',
        )}
        {demo && L(' In this demo Remote Config is not connected, so these are the built-in defaults.', ' En esta demo Remote Config no está conectado: estos son los valores predeterminados.')}
      </p>
      <table class="kv">
        <tbody>
          {keys.map((k, i) => (
            <tr key={k} class={i >= 3 ? 'kv__extra' : undefined}>
              <th scope="row">
                {policyDesc(k)}
                <code>{POLICY_KEYS[k]}</code>
              </th>
              <td class="mono">{String(policy[k])}</td>
              <td>
                <span class={`src src--${sources[k]}`}>{{ remote: L('remote', 'remoto'), default: L('default', 'predeterminado'), static: L('static', 'fijo') }[sources[k]]}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" class="link-btn policy__more" aria-expanded={all} onClick={() => setAll(!all)}>
        <Icon name="chevronDown" size={14} class={all ? 'is-flipped' : ''} />
        {all ? L('Show fewer', 'Mostrar menos') : L(`Show all ${keys.length} parameters`, `Mostrar los ${keys.length} parámetros`)}
      </button>
      {rejected.length > 0 && (
        <p class="warn">
          {L('Ignored invalid remote values: ', 'Valores remotos no válidos, ignorados: ')}
          {rejected.map((k) => POLICY_KEYS[k]).join(', ')}
        </p>
      )}
    </Card>
  );
}

/** The boot code passes these status labels in English; show them in the interface language. */
const STATUS_ES: Record<string, string> = {
  'Simulated (demo mode)': 'Simulado (modo demo)',
  'none (demo, no backend)': 'ninguno (demo, sin servidor)',
  'Debug token (local)': 'Token de depuración (local)',
  'Not configured — AI calls will be rejected': 'Sin configurar: se rechazarán las llamadas de IA',
};
const status = (text: string) => L(text, STATUS_ES[text] ?? text);

function ControlsCard({ appCheck, projectId, demo }: { appCheck: string; projectId: string; demo?: DemoControls }) {
  const { state, actions } = useController();
  // A team's allow or never (Remote Config) wins over this session's choice: say so under it.
  const rule = photoRule(state.policy.value.policy.cloudPhotoPolicy);
  return (
    <Card title={L('Test controls', 'Controles de prueba')} icon="bolt" id="controls" class="controls">
      {demo && (
        <div class="control">
          <span class="field__label">{L('Simulated device (demo)', 'Dispositivo simulado (demo)')}</span>
          <demo.ui.DevicePicker demo={demo} />
        </div>
      )}
      {demo && (
        <div class="control">
          <span class="field__label">{L('Simulate trouble (demo)', 'Simular problemas (demo)')}</span>
          <div class="btn-row">
            <button type="button" class="btn btn--sm btn--ghost" onClick={() => demo.stage('busy-cloud')}>
              <Icon name="cloud" size={15} /> {L('Busy cloud (429) next', 'Nube ocupada (429) en la próxima')}
            </button>
            <button type="button" class="btn btn--sm btn--ghost" onClick={() => demo.stage('slow-device')}>
              <Icon name="clock" size={15} /> {L('Slow first run next', 'Primera ejecución lenta en la próxima')}
            </button>
          </div>
          <small class="muted">
            {L(
              'What real hardware does: a busy free tier answers 429, and the first Gemini Nano run after Chrome starts can take a while. Then assess a home and watch Lantern handle it.',
              'Lo que pasa en equipos reales: una cuota gratuita ocupada responde 429, y la primera ejecución de Gemini Nano tras abrir Chrome puede tardar. Luego evalúe una casa y vea cómo lo maneja Lantern.',
            )}
          </small>
        </div>
      )}
      <div class="control">
        <span class="field__label">{L('Route override', 'Forzar ruta')}</span>
        <Segmented<RouteOverride>
          label={L('Route override', 'Forzar ruta')}
          value={state.override.value}
          onChange={(v) => actions.setOverride(v)}
          options={[
            { value: 'auto', label: L('Auto', 'Automática'), icon: 'route' },
            { value: 'device', label: L('On-device', 'Dispositivo'), icon: 'chip' },
            { value: 'cloud', label: L('Cloud', 'Nube'), icon: 'cloud' },
          ]}
        />
      </div>
      <div class="control">
        <span class="field__label">{L('Photo consent this session', 'Permiso para fotos en esta sesión')}</span>
        <Segmented<Consent>
          label={L('Photo consent', 'Permiso para fotos')}
          // "Allowed" lets photos go to the cloud without asking: a person's choice, never an agent's.
          confirm={L('Changes whether photos may go to Gemini in the cloud without asking', 'Cambia si las fotos pueden ir a Gemini en la nube sin preguntar')}
          value={state.sessionConsent.value}
          onChange={(v) => actions.setSessionConsent(v)}
          describedBy={rule ? 'consent-rule' : undefined}
          options={[
            { value: 'unknown', label: L('Ask', 'Preguntar') },
            { value: 'granted', label: L('Allowed', 'Permitido') },
            { value: 'denied', label: L('Never', 'Nunca') },
          ]}
        />
        {rule && (
          <small class="muted" id="consent-rule">
            {L(`For now ${rule.en}, so this choice doesn't apply.`, `Por ahora ${rule.es}, así que esta elección no se aplica.`)}
          </small>
        )}
      </div>
      <SwitchField
        label={L('Simulate offline', 'Simular sin conexión')}
        checked={state.simulatedOffline.value}
        onChange={(on) => void actions.setSimulatedOffline(on)}
        description={L(
          'No cloud AI; Firestore queues writes locally. For a real test, turn on airplane mode.',
          'Sin IA en la nube; Firestore guarda los cambios aquí. Para una prueba real, active el modo avión.',
        )}
      />
      <dl class="facts facts--2">
        <div>
          <dt>App Check</dt>
          <dd>{status(appCheck)}</dd>
        </div>
        <div>
          <dt>{L('Project', 'Proyecto')}</dt>
          <dd class="mono">{status(projectId)}</dd>
        </div>
        <div>
          <dt>{L('Cloud calls this session', 'Llamadas a la nube en esta sesión')}</dt>
          <dd>
            {state.cloudCallsUsed.value} / {state.policy.value.policy.cloudCallsPerSession}
          </dd>
        </div>
        <div>
          <dt>{L('Version', 'Versión')}</dt>
          <dd class="mono">{__APP_VERSION__}</dd>
        </div>
      </dl>
      <CloudStatus />
    </Card>
  );
}

/** The last cloud failure in plain words, with what to change (cleared by the next cloud success). */
function CloudStatus() {
  const { state } = useController();
  const p = state.cloudProblem.value;
  if (!p) return null;
  return (
    <div class="cloud-status" role="status">
      <p>
        <Icon name="cloud" size={15} /> <strong>{L('Last cloud problem', 'Último problema en la nube')}</strong> <span class="muted">· {timeAgo(p.at)}</span>
      </p>
      <p>{p.text}</p>
      {p.fix && <p class="muted">{p.fix}</p>}
      {p.detail && <code class="receipt__detail">{p.detail}</code>}
    </div>
  );
}

function RequestLog() {
  const { state } = useController();
  const receipts = state.receipts.value;
  const l = state.ledger.value;
  const [all, setAll] = useState(false);
  const SHOWN = 6;
  const visible = receipts.slice(0, all ? 30 : SHOWN);
  return (
    <Card title={L('Request log', 'Registro de solicitudes')} icon="clock" id="log" class="log">
      {receipts.length === 0 ? (
        <Empty icon="route">
          {L(
            'Every AI request appears here with where it ran, why, how long it took and what left the device.',
            'Cada solicitud de IA aparece aquí: dónde corrió, por qué, cuánto tardó y qué salió del dispositivo.',
          )}
          {/* Receipts are kept in memory; the ledger is saved. After a reload the two disagree, so say why. */}
          {l.onDeviceRuns + l.cloudRuns + l.failedRuns > 0 &&
            ' ' +
              L(
                'Receipts are kept until this page is reloaded or closed; the privacy ledger keeps the totals.',
                'Los recibos se guardan hasta que se recargue o se cierre esta página; el registro de privacidad conserva los totales.',
              )}
        </Empty>
      ) : (
        <ul class="log__list">
          {visible.map((r) => (
            <li key={r.id}>
              <div class="log__head">
                <strong>{taskLabel(r.task)}</strong>
                {r.source ? <RouteBadge source={r.source} ms={r.totalMs} /> : <span class="sev sev--pending">{L('failed', 'falló')}</span>}
                {r.attempts.length > 1 && <span class="tag">{L('fallback', 'respaldo')}</span>}
                <span class="muted">{timeAgo(r.at)}</span>
              </div>
              <ReceiptView receipt={r} />
            </li>
          ))}
        </ul>
      )}
      {receipts.length > SHOWN && (
        <button type="button" class="btn btn--sm btn--ghost log__more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? L('Show latest only', 'Mostrar solo las últimas') : L(`Show all (${Math.min(receipts.length, 30)})`, `Mostrar todas (${Math.min(receipts.length, 30)})`)}
        </button>
      )}
    </Card>
  );
}
