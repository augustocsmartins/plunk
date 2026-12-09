import {AI_PROMPT_MIN_WORDS} from '@plunk/shared';

import {HttpException, NeedToUpgrade, type FieldError, ValidationError} from '../../exceptions/index.js';
import {prisma} from '../../database/prisma.js';
import {isAiEnabled} from './AiService.js';

/** English text of the TryPost translation keys the AI endpoints raise. */
export const AI_MESSAGES = {
  assistantError: 'Could not generate a suggestion. Please try again.',
  promptMinWords: `Use at least ${AI_PROMPT_MIN_WORDS} words.`,
  altError: 'Could not generate alt text. Please try again.',
  altImageOnly: 'Alt text can only be generated for images.',
  messagingError: 'Could not generate suggestions. Please try again.',
  resultsError: 'Could not summarize the results. Please try again.',
  noResults: 'There are no results in this period to summarize.',
  captionRequired: 'Write the caption to adapt.',
  confirmShare: 'Confirm that the conversation text may be sent to the AI provider.',
  ideasError: 'Could not generate ideas. Try again.',
  required: 'This field is required.',
  string: 'This must be text.',
  uuid: 'This is not a valid id.',
  invalid: 'The selected value is invalid.',
  disabled: 'AI features are unavailable while the workspace is disabled.',
  notConfigured: 'AI is not configured on this server.',
} as const;

export const maxMessage = (max: number): string => `This may not be longer than ${max} characters.`;

export const fieldError = (field: string, message: string, code: string): FieldError => ({field, message, code});

export function failWith(errors: FieldError[]): never {
  throw new ValidationError(errors, errors[0]?.message);
}

/** A provider failure as the client sees it: 502 with the translated message (TryPost answers `Response::HTTP_BAD_GATEWAY`). */
export const badGateway = (message: string): HttpException => new HttpException(502, message);

/** The AI is off when the server has no key (503, before anything else; the interface hides the buttons). */
export function requireAiConfigured(): void {
  if (!isAiEnabled()) throw new HttpException(503, AI_MESSAGES.notConfigured);
}

/** TryPost's `useAi` gate stops accounts without a subscription (402). Plunk has no per-account plan for AI: a disabled workspace is the stop. */
export async function requireAiAllowed(workspaceId: string): Promise<void> {
  if (!(await isAiAllowed(workspaceId))) throw new NeedToUpgrade(AI_MESSAGES.disabled);
}

/** The same gate as {@link requireAiAllowed} for work that has no request to refuse (a background job): it just skips the AI. */
export async function isAiAllowed(workspaceId: string): Promise<boolean> {
  const workspace = await prisma.workspace.findUnique({where: {id: workspaceId}, select: {disabled: true}});
  return !workspace?.disabled;
}
