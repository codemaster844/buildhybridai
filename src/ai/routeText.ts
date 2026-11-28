import type { DeviceAvailability } from './types';

/**
 * The router's one-line reasons, in English and Spanish. Kept beside the router (which stays a pure
 * function) so a plan's reason is already in the volunteer's interface language. Both languages
 * must define every message; the compiler enforces it.
 */
export type RouteLang = 'en' | 'es';

export interface OfflineThen {
  reconnect: 'runs' | 'asks' | 'blocked';
  photos: number;
  ready: boolean;
  blocked: string;
}

/** Who said yes to photos going to the cloud: the person (per photo or per session), the team's `allow` policy, or no photos. */
export type PhotoYes = 'you' | 'team' | null;

export interface RouteText {
  device: Record<DeviceAvailability, string>;
  cloud: { offline: string; limit: string; available: string };
  /** " — 1 photo stays on this device" (empty without photos). */
  stayLocal: (photos: number) => string;
  consentBlocked: { policy: string; user: string };
  askConsent: (lead: string, photos: number) => string;
  extractOff: string;
  disabled: string;
  forcedDeviceBut: (device: string) => string;
  forcedDevice: (stay: string) => string;
  forcedCloudBut: (why: string) => string;
  forcedCloudLead: string;
  forcedCloud: string;
  extractLive: string;
  policyDevice: (stay: string) => string;
  extractNeeds: (device: string) => string;
  policyDeviceWait: (device: string) => string;
  deviceReadyRetry: (stay: string) => string;
  deviceFailedCloud: string;
  deviceReady: (stay: string) => string;
  /** `allowedBy`: who said yes to the photos going (none without photos). Under the team's `allow` policy it is the team, not the person. */
  usingCloud: (device: string, allowedBy: PhotoYes) => string;
  /** `ready`: Gemini Nano can still get ready here. Where it can't, the card offers Use a team laptop. */
  blockedSaved: (device: string, blocked: string, ready: boolean) => string;
  waitOnline: (cloud: string, device: string) => string;
  /**
   * Offline, with no model ready: saved, and what reconnecting will do. `reconnect` is the online plan for the
   * same request and consent (router.ts): it runs by itself, it needs a yes (a photo with no session OK), or
   * photos may not go (the volunteer's or the policy's choice, in `blocked`). `ready`: Gemini Nano can still
   * get ready here (downloadable or downloading).
   */
  waitOffline: (cloud: string, device: string, then: OfflineThen) => string;
  cloudFirst: string;
  cloudFailedDevice: string;
  largeInput: (items: number, max: number) => string;
  cloudFailedRedraft: (max: number) => string;
  cloudPlain: (device: string) => string;
  draftingOnDevice: (why: string, trimmedTo: number | null, stay: string) => string;
  cloudPreferredLead: string;
  bothDown: (cloud: string, device: string) => string;
  secondOpinion: (photos: number, allowedBy: PhotoYes) => string;
  policyCloud: string;
  secondOpinionLead: string;
  policyCloudLead: string;
  needsCloudBut: (why: string) => string;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const en: RouteText = {
  device: {
    available: 'on-device model ready',
    downloading: 'on-device model still downloading',
    downloadable: 'on-device model not downloaded yet',
    unavailable: "this device can't run the on-device model",
    unsupported: 'this browser has no built-in model',
  },
  cloud: { offline: 'offline', limit: 'session cloud limit reached', available: 'cloud available' },
  stayLocal: (p) => (p > 0 ? ` — ${n(p, 'photo', 'photos')} ${p === 1 ? 'stays' : 'stay'} on this device` : ''),
  consentBlocked: { policy: 'policy keeps photos on device', user: 'you chose to keep photos on this device' },
  askConsent: (lead, p) => `${lead}. Lantern asks before sending ${n(p, 'photo', 'photos')} to Gemini in the cloud.`,
  extractOff: 'Live extraction is turned off by policy.',
  disabled: 'Disabled by policy.',
  forcedDeviceBut: (d) => `Forced on-device, but ${d}.`,
  forcedDevice: (stay) => `Forced on-device (testing override)${stay}.`,
  forcedCloudBut: (why) => `Forced cloud, but ${why}.`,
  forcedCloudLead: 'Forced cloud (testing override)',
  forcedCloud: 'Forced cloud (testing override).',
  extractLive: 'Live extraction runs on every pause in typing — only on-device is instant, free and private.',
  policyDevice: (stay) => `Policy keeps this on-device${stay}.`,
  extractNeeds: (d) => `Live extraction needs the on-device model (${d}). Details are still extracted when you assess.`,
  policyDeviceWait: (d) => `Policy keeps this on-device and ${d}. Saved — runs automatically when the model is ready.`,
  deviceReadyRetry: (stay) => `On-device model ready${stay}. If the device run fails, retries in the cloud.`,
  deviceFailedCloud: 'On-device run failed; retried in the cloud.',
  deviceReady: (stay) => `On-device model ready${stay}.`,
  usingCloud: (d, by) => `Using the cloud because ${d}${by === 'you' ? ' (photo consent given)' : by === 'team' ? " (the team's policy allows photos)" : ''}.`,
  blockedSaved: (d, blocked, ready) => `${cap(d)} and ${blocked}. Saved — ${ready ? 'analyzes on-device when the model is ready' : 'to assess it without the cloud, use a team laptop'}.`,
  waitOnline: (c, d) => `${cap(c)} and ${d}. Saved — AI runs when the on-device model is ready or next session.`,
  waitOffline: (c, d, o) =>
    `${cap(c)} and ${d}. Saved — ${
      o.reconnect === 'runs'
        ? `AI runs automatically when you reconnect${o.ready ? ' or the model is ready' : ''}.`
        : o.reconnect === 'asks'
          ? `once you reconnect, sending ${o.photos === 1 ? 'the photo' : 'the photos'} to the cloud needs your yes: press Try now.${o.ready ? ' Or Lantern assesses it here once Gemini Nano is ready.' : ''}`
          : `${o.blocked}, so ${o.ready ? 'Lantern assesses it here once Gemini Nano is ready' : 'to assess it without the cloud, use a team laptop'}.`
    }`,
  // Run 91: the demo's fallback is scripted, so its plan names the place, not the model.
  cloudFirst:
    import.meta.env.VITE_DEMO === 'true'
      ? 'Cloud first for the strongest synthesis; if the cloud fails or stalls, it is drafted here on the device.'
      : 'Cloud first for the strongest synthesis; if the cloud fails or stalls, Gemini Nano runs it here.',
  cloudFailedDevice: 'Cloud request failed; ran on-device instead.',
  largeInput: (items, max) =>
    `Large input (${n(items, 'report', 'reports')}) goes to the cloud in full; if the cloud call fails, redrafts on-device from the ${max} most urgent.`,
  cloudFailedRedraft: (max) => `Cloud request failed; redrafted on-device from the ${max} most urgent reports.`,
  cloudPlain: (d) => `Cloud (${d}).`,
  draftingOnDevice: (why, max, stay) => `${why} — drafting on-device${max !== null ? ` from the ${max} most urgent reports` : ''}${stay}.`,
  cloudPreferredLead: 'Cloud preferred',
  bothDown: (c, d) => `${cap(c)} and ${d}.`,
  secondOpinion: (p, by) => `Independent second opinion from a larger cloud model (${by === null ? 'the note only' : `${n(p, 'photo', 'photos')}, ${by === 'team' ? "allowed by the team's policy" : 'with your consent'}`}).`,
  policyCloud: 'Policy runs this in the cloud.',
  secondOpinionLead: 'A second opinion runs in the cloud',
  policyCloudLead: 'Policy runs this in the cloud',
  needsCloudBut: (why) => `Needs the cloud, but ${why}.`,
};

const es: RouteText = {
  device: {
    available: 'el modelo del dispositivo está listo',
    downloading: 'el modelo del dispositivo aún se está descargando',
    downloadable: 'el modelo del dispositivo aún no está descargado',
    unavailable: 'este dispositivo no puede ejecutar el modelo local',
    unsupported: 'este navegador no tiene un modelo integrado',
  },
  cloud: { offline: 'sin conexión', limit: 'se alcanzó el límite de nube de la sesión', available: 'nube disponible' },
  stayLocal: (p) => (p > 0 ? ` — ${n(p, 'foto', 'fotos')} ${p === 1 ? 'se queda' : 'se quedan'} en este dispositivo` : ''),
  consentBlocked: { policy: 'la política mantiene las fotos en el dispositivo', user: 'usted eligió mantener las fotos en este dispositivo' },
  askConsent: (lead, p) => `${lead}. Lantern pregunta antes de enviar ${n(p, 'foto', 'fotos')} a Gemini en la nube.`,
  extractOff: 'La extracción en vivo está desactivada por la política.',
  disabled: 'Desactivado por la política.',
  forcedDeviceBut: (d) => `Forzado en el dispositivo, pero ${d}.`,
  forcedDevice: (stay) => `Forzado en el dispositivo (ajuste de prueba)${stay}.`,
  forcedCloudBut: (why) => `Forzado a la nube, pero ${why}.`,
  forcedCloudLead: 'Forzado a la nube (ajuste de prueba)',
  forcedCloud: 'Forzado a la nube (ajuste de prueba).',
  extractLive: 'La extracción en vivo corre en cada pausa al escribir: solo en el dispositivo es instantánea, gratuita y privada.',
  policyDevice: (stay) => `La política mantiene esto en el dispositivo${stay}.`,
  extractNeeds: (d) => `La extracción en vivo necesita el modelo del dispositivo (${d}). Los detalles se extraen igual al evaluar.`,
  policyDeviceWait: (d) => `La política mantiene esto en el dispositivo y ${d}. Guardado: se ejecuta solo cuando el modelo esté listo.`,
  deviceReadyRetry: (stay) => `Modelo del dispositivo listo${stay}. Si falla en el dispositivo, se reintenta en la nube.`,
  deviceFailedCloud: 'Falló en el dispositivo; se reintentó en la nube.',
  deviceReady: (stay) => `Modelo del dispositivo listo${stay}.`,
  usingCloud: (d, by) => `Se usa la nube porque ${d}${by === 'you' ? ' (con permiso para las fotos)' : by === 'team' ? ' (la política del equipo permite las fotos)' : ''}.`,
  blockedSaved: (d, blocked, ready) => `${cap(d)} y ${blocked}. Guardado: ${ready ? 'se analiza en el dispositivo cuando el modelo esté listo' : 'para evaluarlo sin la nube, use una laptop del equipo'}.`,
  waitOnline: (c, d) => `${cap(c)} y ${d}. Guardado: la IA se ejecuta cuando el modelo esté listo o en la próxima sesión.`,
  waitOffline: (c, d, o) =>
    `${cap(c)} y ${d}. Guardado: ${
      o.reconnect === 'runs'
        ? `la IA se ejecuta sola al reconectar${o.ready ? ' o cuando el modelo esté listo' : ''}.`
        : o.reconnect === 'asks'
          ? `al reconectar, enviar ${o.photos === 1 ? 'la foto' : 'las fotos'} a la nube requiere su sí: pulse Intentar ahora.${o.ready ? ' O Lantern lo evalúa aquí cuando Gemini Nano esté listo.' : ''}`
          : `${o.blocked}, así que ${o.ready ? 'Lantern lo evalúa aquí cuando Gemini Nano esté listo' : 'para evaluarlo sin la nube, use una laptop del equipo'}.`
    }`,
  cloudFirst:
    import.meta.env.VITE_DEMO === 'true'
      ? 'Primero la nube, para la mejor síntesis; si la nube falla o se atasca, se redacta aquí en el dispositivo.'
      : 'Primero la nube, para la mejor síntesis; si la nube falla o se atasca, Gemini Nano lo hace aquí.',
  cloudFailedDevice: 'Falló la nube; se hizo en el dispositivo.',
  largeInput: (items, max) =>
    `Entrada grande (${n(items, 'informe', 'informes')}): va completa a la nube; si la nube falla, se redacta en el dispositivo con los ${max} más urgentes.`,
  cloudFailedRedraft: (max) => `Falló la nube; se redactó en el dispositivo con los ${max} informes más urgentes.`,
  cloudPlain: (d) => `Nube (${d}).`,
  draftingOnDevice: (why, max, stay) => `${why} — se redacta en el dispositivo${max !== null ? ` con los ${max} informes más urgentes` : ''}${stay}.`,
  cloudPreferredLead: 'Se prefiere la nube',
  bothDown: (c, d) => `${cap(c)} y ${d}.`,
  secondOpinion: (p, by) => `Segunda opinión independiente de un modelo más grande en la nube (${by === null ? 'solo la nota' : `${n(p, 'foto', 'fotos')}, ${by === 'team' ? 'permitida por la política del equipo' : 'con su permiso'}`}).`,
  policyCloud: 'La política ejecuta esto en la nube.',
  secondOpinionLead: 'Una segunda opinión se ejecuta en la nube',
  policyCloudLead: 'La política ejecuta esto en la nube',
  needsCloudBut: (why) => `Necesita la nube, pero ${why}.`,
};

export const ROUTE_TEXT: Record<RouteLang, RouteText> = { en, es };
