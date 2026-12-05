import type {FieldError} from '../../exceptions/index.js';
import {AI_MESSAGES, failWith, fieldError} from './AiErrors.js';
import {promptLanguage} from './AiService.js';
import {type AutomationKind, automationData, automationInstructions} from './messagingPrompts.js';
import {redactPersonalData} from './PersonalData.js';
import {readBriefAndContent, requireOneOf} from './RequestFields.js';
import {requestSuggestions} from './suggestions.js';

export const AUTOMATION_KINDS: readonly AutomationKind[] = ['dm', 'public_reply'];
export const AUTOMATION_MAX_COUNT = 5;
const DEFAULT_COUNT = 3;
/** The Instagram limit of a DM and of a public reply (`InstagramWorkflowSchemas`). */
const MAX_LENGTH = 1_000;

export interface AutomationRequest {
  kind: AutomationKind;
  brief: string;
  currentContent: string;
  count: number;
}

/** `kind` (dm or public_reply), `brief` and/or `current_content` (one of them), `count` 1 to 5 (3 by default). */
export function parseAutomationRequest(body: Record<string, unknown>): AutomationRequest {
  const errors: FieldError[] = [];
  const kind = body.kind;
  if (typeof kind !== 'string' || !AUTOMATION_KINDS.includes(kind as AutomationKind)) errors.push(fieldError('kind', AI_MESSAGES.invalid, 'validation.in'));
  const {brief, currentContent} = readBriefAndContent(body, errors);
  requireOneOf(errors, 'brief', brief, currentContent);
  const rawCount = body.count ?? DEFAULT_COUNT;
  if (typeof rawCount !== 'number' || !Number.isInteger(rawCount) || rawCount < 1 || rawCount > AUTOMATION_MAX_COUNT) errors.push(fieldError('count', AI_MESSAGES.invalid, 'validation.between.numeric'));
  if (errors.length > 0) return failWith(errors);
  return {kind: kind as AutomationKind, brief, currentContent, count: rawCount as number};
}

/** Variations of a DM or of a public reply for the person to pick from; the comment text and the brief are data and carry no personal data. */
export async function suggestAutomationVariations(request: AutomationRequest, locale: string): Promise<string[]> {
  const instructions = automationInstructions({
    kind: request.kind,
    count: request.count,
    language: promptLanguage(locale),
  });
  const data = automationData(redactPersonalData(request.brief), redactPersonalData(request.currentContent));
  return requestSuggestions(instructions, data, request.count, MAX_LENGTH);
}
