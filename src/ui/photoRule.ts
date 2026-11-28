import type { Consent, RouteOverride, RoutingPolicy } from '../ai/types';

/**
 * What happens to a photo the cloud path would take, under the team's Remote Config policy, as a clause in
 * both languages. `null` under `ask` (the default): each sentence keeps its own words for "Lantern asks
 * first". Under `allow` nobody is asked and under `never` no yes sends a photo, so "Lantern asks" would be false.
 */
export function photoRule(policy: RoutingPolicy['cloudPhotoPolicy']): { en: string; es: string } | null {
  if (policy === 'allow')
    return { en: "your team's policy sends photos to the cloud without asking", es: 'la política de su equipo envía las fotos a la nube sin preguntar' };
  if (policy === 'never') return { en: "your team's policy keeps photos on this device", es: 'la política de su equipo mantiene las fotos en este dispositivo' };
  return null;
}

/**
 * The same clause for this session: Hybrid AI's On-device override first (nothing leaves while it is set,
 * whatever the policy), then the team's policy, then the session's own Allowed or Never. `null`: Lantern asks.
 */
export function photoClause(policy: RoutingPolicy['cloudPhotoPolicy'], consent: Consent, override: RouteOverride): { en: string; es: string } | null {
  if (override === 'device') return { en: 'the route override keeps reports on this device', es: 'Forzar ruta mantiene los informes en este dispositivo' };
  if (policy !== 'ask') return photoRule(policy);
  if (consent === 'granted') return { en: 'photos go to the cloud without asking this session, as you chose', es: 'las fotos van a la nube sin preguntar en esta sesión, como usted eligió' };
  if (consent === 'denied') return { en: 'photos stay on this device this session, as you chose', es: 'las fotos se quedan en este dispositivo en esta sesión, como usted eligió' };
  return null;
}
