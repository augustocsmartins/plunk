import {isString} from '../post-helpers.js';

import type {RuleViolation} from './types.js';

export const isHttpUrl = (value: unknown, max: number): boolean => {
  if (!isString(value) || value.length > max) return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

/** Laravel's `boolean` rule: the keys given must be `true` or `false` (`'boolean:strict'` for link_preview, which takes those two only). */
export function booleanViolations(meta: Record<string, unknown>, keys: readonly string[]): RuleViolation[] {
  return keys.filter(key => key in meta && typeof meta[key] !== 'boolean').map(field => ({field, code: 'validation.boolean'}));
}

export const isNull = (value: unknown): value is null | undefined => value === null || value === undefined;
