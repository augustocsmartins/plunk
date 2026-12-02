import type {RuleViolation} from '@plunk/shared';

import {t} from './i18n';

/** English text of the rule codes the label and signature forms can get back (same wording as the API's `POST_MESSAGES`). */
const MESSAGES: Record<string, string> = {
  'validation.required': 'This field is required.',
  'validation.string': 'This must be text.',
  'validation.max.string': 'This is too long.',
  'validation.regex': 'This format is invalid. Use a color like #FF5733.',
};

export const ruleMessage = (code: string): string => t(MESSAGES[code] ?? code);

/** The first message per field of the shared rules' violations. */
export function fieldErrors(violations: readonly Pick<RuleViolation, 'field' | 'code'>[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const violation of violations) out[violation.field] ??= ruleMessage(violation.code);
  return out;
}
