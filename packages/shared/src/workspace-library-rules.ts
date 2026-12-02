import type {RuleViolation} from './post-network-rules.js';

/**
 * The rules of a workspace label and a workspace signature, in one place for the API controllers and the web forms
 * (TryPost `LabelRequestRules` and `SignatureRequestRules`, which the web, API and MCP surfaces share).
 */

export const LABEL_NAME_MAX = 255;
/** `#RRGGBB`, the only way a label color is stored. */
export const LABEL_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;
export const SIGNATURE_NAME_MAX = 255;

export interface LabelInput {
  name: string;
  color: string;
}

export interface SignatureInput {
  name: string;
  content: string;
}

/** Laravel trims every string it receives, and a blank one counts as missing. */
const text = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const nameViolations = (value: unknown, max: number): {name: string | null; violations: RuleViolation[]} => {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return {name: null, violations: [{field: 'name', code: 'validation.required'}]};
  const name = text(value);
  if (name === null) return {name: null, violations: [{field: 'name', code: 'validation.string'}]};
  if ([...name].length > max) return {name: null, violations: [{field: 'name', code: 'validation.max.string', params: {max}}]};
  return {name, violations: []};
};

export type RuleResult<T> = {ok: true; value: T; errors: []} | {ok: false; value: null; errors: RuleViolation[]};

export function validateLabelInput(input: unknown): RuleResult<LabelInput> {
  const data = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const {name, violations} = nameViolations(data.name, LABEL_NAME_MAX);
  const errors = [...violations];
  const raw = data.color;
  let color: string | null = null;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) errors.push({field: 'color', code: 'validation.required'});
  else if (typeof raw !== 'string') errors.push({field: 'color', code: 'validation.string'});
  else {
    color = raw.trim();
    if ([...color].length > 7) errors.push({field: 'color', code: 'validation.max.string', params: {max: 7}});
    else if (!LABEL_COLOR_PATTERN.test(color)) errors.push({field: 'color', code: 'validation.regex'});
  }
  return errors.length > 0 || name === null || color === null ? {ok: false, value: null, errors} : {ok: true, value: {name, color}, errors: []};
}

export function validateSignatureInput(input: unknown): RuleResult<SignatureInput> {
  const data = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const {name, violations} = nameViolations(data.name, SIGNATURE_NAME_MAX);
  const errors = [...violations];
  const raw = data.content;
  let content: string | null = null;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) errors.push({field: 'content', code: 'validation.required'});
  else if (typeof raw !== 'string') errors.push({field: 'content', code: 'validation.string'});
  else content = raw.trim();
  return errors.length > 0 || name === null || content === null ? {ok: false, value: null, errors} : {ok: true, value: {name, content}, errors: []};
}
