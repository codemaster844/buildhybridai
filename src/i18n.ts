import { signal } from '@preact/signals';
import { DAMAGE_HINT, LABELS, type Confidence, type DamageLevel } from './data/model';

type LabelKey = keyof typeof LABELS;

/**
 * Interface language: English (the default, and what the contest requires) or Spanish, for
 * Spanish-speaking volunteers. Only what people read on screen changes. Reports, the CSV export,
 * the printed briefing and everything sent to a model stay in English for official reporting.
 *
 * Components call L('English', 'Español') while rendering. Reading the signal subscribes them,
 * so switching the language re-renders exactly what needs it.
 */
export type Lang = 'en' | 'es';

const KEY = 'lantern.uiLang.v1';

function load(): Lang {
  try {
    return globalThis.localStorage?.getItem(KEY) === 'es' ? 'es' : 'en';
  } catch {
    return 'en'; // storage can throw in sandboxed frames
  }
}

export const uiLang = signal<Lang>(load());

export function setUiLang(lang: Lang) {
  uiLang.value = lang;
  try {
    globalThis.localStorage?.setItem(KEY, lang);
  } catch {
    /* per-session only */
  }
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
}

if (typeof document !== 'undefined') document.documentElement.lang = uiLang.value;

/** The English or Spanish version, for the current interface language. */
export function L<T>(en: T, es: T): T {
  return uiLang.value === 'es' ? es : en;
}

/** "1 photo" / "2 photos", "1 foto" / "2 fotos". */
export function count(n: number, en: [string, string], es: [string, string]): string {
  const [one, many] = L(en, es);
  return `${n} ${n === 1 ? one : many}`;
}

/** "1st", "2nd", "3rd", "11th": an English ordinal (run 103, the demo's queue place). Spanish writes "2.ª". */
export function nth(n: number): string {
  const t = n % 100;
  return `${n}${t > 10 && t < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
}

// ---- Spanish names for the report vocabulary (FEMA damage levels, structures, hazards, needs) ----

const LABELS_ES: Record<LabelKey, string> = {
  destroyed: 'Destruido',
  major: 'Daño mayor',
  minor: 'Daño menor',
  affected: 'Afectado',
  inaccessible: 'Inaccesible',
  no_damage: 'Sin daño visible',
  single_family: 'Casa unifamiliar',
  multi_family: 'Multifamiliar',
  mobile_home: 'Casa móvil',
  commercial: 'Comercial',
  public_building: 'Edificio público',
  road_or_bridge: 'Calle / puente',
  vehicle: 'Vehículo',
  utility: 'Servicio público',
  other: 'Otro',
  downed_power_lines: 'Cables eléctricos caídos',
  gas_leak: 'Fuga de gas',
  standing_water: 'Agua estancada',
  structural_collapse: 'Colapso estructural',
  fire_or_smoke: 'Fuego / humo',
  debris: 'Escombros',
  sewage: 'Aguas negras',
  mold: 'Moho',
  chemical: 'Químicos',
  blocked_access: 'Acceso bloqueado',
  trapped: 'Persona atrapada',
  medical: 'Necesidad médica',
  power_dependent_medical: 'Equipo médico eléctrico',
  mobility_assistance: 'Ayuda de movilidad',
  shelter: 'Necesita refugio',
  water: 'Necesita agua',
  food: 'Necesita comida',
  pets: 'Mascotas necesitan ayuda',
};

const DAMAGE_HINT_ES: Record<DamageLevel, string> = {
  destroyed: 'Pérdida total o reparación no rentable',
  major: 'Daño estructural; requiere reparaciones grandes antes de habitarse',
  minor: 'Daño no estructural; reparable y probablemente habitable',
  affected: 'Daño cosmético o mínimo',
  inaccessible: 'No se pudo llegar ni evaluar',
  no_damage: 'No se ve daño',
};

/** A damage level, structure type, hazard or need, in the interface language. */
export function label(key: LabelKey): string {
  return L(LABELS[key], LABELS_ES[key]);
}

export function damageHint(level: DamageLevel): string {
  return L(DAMAGE_HINT[level], DAMAGE_HINT_ES[level]);
}

export function confidenceLabel(c: Confidence): string {
  return L(c, { low: 'baja', medium: 'media', high: 'alta' }[c]);
}
