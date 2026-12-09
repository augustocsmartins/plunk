import {AI_PROMPT_MAX_LENGTH, characterCount} from '@plunk/shared';

import type {FieldError} from '../../exceptions/index.js';
import {AI_MESSAGES, failWith, fieldError, maxMessage} from './AiErrors.js';

/**
 * The check every text field shares: a string (else `validation.string`) of at most `max` characters, counted in code points (else
 * `validation.max.string`). Returns the string as sent, untouched, or null when it is not one; an over-long string is still
 * returned, with its error recorded. What to do with the text (trim, required, empty) is up to the caller.
 */
export function checkText(raw: unknown, field: string, max: number, errors: FieldError[]): string | null {
  if (typeof raw !== 'string') {
    errors.push(fieldError(field, AI_MESSAGES.string, 'validation.string'));
    return null;
  }
  if (characterCount(raw) > max) errors.push(fieldError(field, maxMessage(max), 'validation.max.string'));
  return raw;
}

/** An optional text field of an AI request: trimmed, empty when absent; wrong type or too long is a validation error. */
export function readOptionalText(body: Record<string, unknown>, field: string, errors: FieldError[]): string {
  const raw = body[field];
  if (raw === undefined || raw === null) return '';
  return checkText(raw, field, AI_PROMPT_MAX_LENGTH, errors)?.trim() ?? '';
}

/** The `brief` and `current_content` pair shared by the e-mail, WhatsApp and automation requests. */
export function readBriefAndContent(body: Record<string, unknown>, errors: FieldError[]): {brief: string; currentContent: string} {
  return {brief: readOptionalText(body, 'brief', errors), currentContent: readOptionalText(body, 'current_content', errors)};
}

export function requireOneOf(errors: FieldError[], field: string, ...values: string[]): void {
  if (errors.length === 0 && values.every(value => value === '')) errors.push(fieldError(field, AI_MESSAGES.required, 'validation.required'));
}

