import {AI_PROMPT_MAX_LENGTH, characterCount} from '@plunk/shared';

import type {FieldError} from '../../exceptions/index.js';
import {AI_MESSAGES, failWith, fieldError, maxMessage} from './AiErrors.js';

/** An optional text field of an AI request: trimmed, empty when absent; wrong type or too long is a validation error. */
export function readOptionalText(body: Record<string, unknown>, field: string, errors: FieldError[]): string {
  const raw = body[field];
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    errors.push(fieldError(field, AI_MESSAGES.string, 'validation.string'));
    return '';
  }
  if (characterCount(raw) > AI_PROMPT_MAX_LENGTH) errors.push(fieldError(field, maxMessage(AI_PROMPT_MAX_LENGTH), 'validation.max.string'));
  return raw.trim();
}

/** The `brief` and `current_content` pair shared by the e-mail, WhatsApp and automation requests. */
export function readBriefAndContent(body: Record<string, unknown>, errors: FieldError[]): {brief: string; currentContent: string} {
  return {brief: readOptionalText(body, 'brief', errors), currentContent: readOptionalText(body, 'current_content', errors)};
}

export function requireOneOf(errors: FieldError[], field: string, ...values: string[]): void {
  if (errors.length === 0 && values.every(value => value === '')) errors.push(fieldError(field, AI_MESSAGES.required, 'validation.required'));
}

