import { CONFIDENCE, DAMAGE_LEVELS, HAZARDS, NEEDS, STRUCTURE_TYPES } from '../data/model';

/**
 * JSON Schemas for structured output.
 *
 * The SAME schema object is used for both locations (but for a Spanish note's cloud side, TRIAGE_SCHEMA_ES):
 *  - on-device: `onDeviceParams.promptOptions.responseConstraint` (Chrome Prompt API)
 *  - in-cloud:  `inCloudParams.generationConfig.responseJsonSchema` (Gemini API)
 *
 * Kept to the conservative subset both engines accept: type, properties, required, enum, items.
 */

const stringEnum = (values: readonly string[]) => ({ type: 'string', enum: [...values] });

export const TRIAGE_SCHEMA = {
  type: 'object',
  properties: {
    damageLevel: stringEnum(DAMAGE_LEVELS),
    structureType: stringEnum(STRUCTURE_TYPES),
    hazards: { type: 'array', items: stringEnum(HAZARDS) },
    needs: { type: 'array', items: stringEnum(NEEDS) },
    waterLineInches: { type: 'number' },
    occupants: { type: 'integer' },
    summary: { type: 'string' },
    confidence: stringEnum(CONFIDENCE),
    personalNames: { type: 'array', items: { type: 'string' } },
    evidence: {
      type: 'array',
      items: { type: 'object', properties: { tag: stringEnum([...NEEDS, ...HAZARDS]), quote: { type: 'string' } }, required: ['tag', 'quote'] },
    },
  },
  required: [
    'damageLevel',
    'structureType',
    'hazards',
    'needs',
    'waterLineInches',
    'occupants',
    'summary',
    'confidence',
    'personalNames',
    'evidence',
  ],
} as const;

/** Run 112: the cloud side's schema for a note in Spanish: the note in English as well (optional; the device keeps TRIAGE_SCHEMA). */
export const TRIAGE_SCHEMA_ES = { ...TRIAGE_SCHEMA, properties: { ...TRIAGE_SCHEMA.properties, noteEnglish: { type: 'string' } } } as const;

export const EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    occupants: { type: 'integer' },
    needs: { type: 'array', items: stringEnum(NEEDS) },
    hazards: { type: 'array', items: stringEnum(HAZARDS) },
    personalNames: { type: 'array', items: { type: 'string' } },
  },
  required: ['occupants', 'needs', 'hazards', 'personalNames'],
} as const;
