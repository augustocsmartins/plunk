import type {RuleViolation} from './post-network-rules.js';

/** The rules of a post template (TryPost `StorePostTemplateRequest` and `UpdatePostTemplateRequest`), shared by the API and the editor dialog. */

export const TEMPLATE_VISIBILITIES = ['personal', 'team'] as const;
export type TemplateVisibilityValue = (typeof TEMPLATE_VISIBILITIES)[number];
export const TEMPLATE_EMOJI_MAX = 16;
export const TEMPLATE_TITLE_MAX = 120;
export const TEMPLATE_DESCRIPTION_MAX = 255;
export const TEMPLATE_BODY_MAX = 10_000;

export interface TemplateInput {
  emoji?: string | null;
  title?: string;
  description?: string | null;
  body?: string;
  visibility?: TemplateVisibilityValue;
}

export type TemplateRuleResult<T> = {ok: true; value: T; errors: []} | {ok: false; value: null; errors: RuleViolation[]};

const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const blank = (value: unknown): value is null | undefined | '' => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
const length = (value: string): number => [...value].length;

/**
 * A create (`partial` false: title, body and visibility required) or an update (`partial` true: only what is sent is checked, and a field sent
 * blank where it is required is refused). Strings are trimmed and a blank optional one becomes null, like Laravel's middleware does.
 */
export function validateTemplateInput(input: unknown, partial: boolean): TemplateRuleResult<TemplateInput> {
  const data = record(input);
  const errors: RuleViolation[] = [];
  const out: TemplateInput = {};
  const optional = (field: 'emoji' | 'description', max: number): void => {
    if (!(field in data)) return;
    const raw = data[field];
    if (blank(raw)) out[field] = null;
    else if (typeof raw !== 'string') errors.push({field, code: 'validation.string'});
    else if (length(raw.trim()) > max) errors.push({field, code: 'validation.max.string', params: {max}});
    else out[field] = raw.trim();
  };
  const required = (field: 'title' | 'body', max: number): void => {
    if (partial && !(field in data)) return;
    const raw = data[field];
    if (blank(raw)) errors.push({field, code: 'validation.required'});
    else if (typeof raw !== 'string') errors.push({field, code: 'validation.string'});
    else if (length(raw.trim()) > max) errors.push({field, code: 'validation.max.string', params: {max}});
    else out[field] = raw.trim();
  };
  optional('emoji', TEMPLATE_EMOJI_MAX);
  required('title', TEMPLATE_TITLE_MAX);
  optional('description', TEMPLATE_DESCRIPTION_MAX);
  required('body', TEMPLATE_BODY_MAX);
  if (!partial || 'visibility' in data) {
    const visibility = data.visibility;
    if (blank(visibility)) errors.push({field: 'visibility', code: 'validation.required'});
    else if (!(TEMPLATE_VISIBILITIES as readonly unknown[]).includes(visibility)) errors.push({field: 'visibility', code: 'validation.in'});
    else out.visibility = visibility as TemplateVisibilityValue;
  }
  return errors.length > 0 ? {ok: false, value: null, errors} : {ok: true, value: out, errors: []};
}

/** `DuplicateTemplateRequest`: where the copy goes. */
export function validateDuplicateTarget(input: unknown): TemplateRuleResult<{visibility: TemplateVisibilityValue}> {
  const visibility = record(input).visibility;
  if (blank(visibility)) return {ok: false, value: null, errors: [{field: 'visibility', code: 'validation.required'}]};
  if (!(TEMPLATE_VISIBILITIES as readonly unknown[]).includes(visibility)) return {ok: false, value: null, errors: [{field: 'visibility', code: 'validation.in'}]};
  return {ok: true, value: {visibility: visibility as TemplateVisibilityValue}, errors: []};
}
