import {
  AI_CONTENT_MAX_LENGTH,
  AI_PROMPT_MAX_LENGTH,
  AI_PROMPT_MIN_WORDS,
  characterCount,
  isContentType,
  isUuid,
  maxContentLengthFor,
  plainText,
  type ContentType,
  type SocialNetwork,
  wordCount,
} from '@plunk/shared';

import {prisma} from '../../database/prisma.js';
import type {FieldError} from '../../exceptions/index.js';
import {AI_MESSAGES, badGateway, failWith, fieldError, maxMessage} from './AiErrors.js';
import {AiError, chat, promptLanguage} from './AiService.js';
import {adaptCaption} from './CaptionAdapter.js';
import {dataMessage} from './messagingPrompts.js';
import {ASSISTANT_MODES, type AssistantMode, assistantInstructions, modeRequiresPrompt} from './prompts.js';

export const NETWORKS: readonly SocialNetwork[] = ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'];

export interface AssistInput {
  mode: AssistantMode;
  prompt: string | null;
  currentContent: string;
  previousContent: string | null;
  network: SocialNetwork | null;
  contentType: ContentType | null;
  accountId: string | null;
}

/** Laravel's `TrimStrings` and `ConvertEmptyStringsToNull`: a string is trimmed and an empty one is absent. */
const cleaned = (value: unknown): unknown => (typeof value === 'string' ? value.trim() || null : value);

/**
 * `AssistPostContentRequest`: every rule at once, so the composer can show all the problems. The account must belong to the
 * workspace (a foreign one is a 422 on `social_account_id`, never a lookup).
 */
export async function parseAssistRequest(body: Record<string, unknown>, workspaceId: string): Promise<AssistInput> {
  const errors: FieldError[] = [];
  const text = (field: string, max: number): string | null => {
    const value = cleaned(body[field]);
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') {
      errors.push(fieldError(field, AI_MESSAGES.string, 'validation.string'));
      return null;
    }
    if (field === 'prompt' ? characterCount(value) > max : characterCount(plainText(value)) > max) {
      errors.push(fieldError(field, maxMessage(max), 'validation.max.string'));
    }
    return value;
  };

  const mode = ASSISTANT_MODES.find(candidate => candidate === body.mode);
  if (!mode) errors.push(fieldError('mode', body.mode === undefined || body.mode === null ? AI_MESSAGES.required : AI_MESSAGES.invalid, body.mode === undefined || body.mode === null ? 'validation.required' : 'validation.in'));

  const prompt = text('prompt', AI_PROMPT_MAX_LENGTH);
  if (mode && modeRequiresPrompt(mode) && prompt === null) errors.push(fieldError('prompt', AI_MESSAGES.required, 'validation.required'));
  if (prompt !== null && wordCount(prompt) < AI_PROMPT_MIN_WORDS) errors.push(fieldError('prompt', AI_MESSAGES.promptMinWords, 'ai.prompt_min_words'));

  const currentContent = text('current_content', AI_CONTENT_MAX_LENGTH);
  if (mode && !modeRequiresPrompt(mode) && currentContent === null) errors.push(fieldError('current_content', AI_MESSAGES.required, 'validation.required'));
  const previousContent = text('previous_content', AI_CONTENT_MAX_LENGTH);

  const platform = cleaned(body.platform);
  const network = typeof platform === 'string' ? (NETWORKS.find(candidate => candidate === platform.toUpperCase()) ?? null) : null;
  if (platform !== null && platform !== undefined && network === null) errors.push(fieldError('platform', AI_MESSAGES.invalid, 'validation.in'));

  const type = cleaned(body.content_type);
  const contentType = isContentType(type) ? type : null;
  if (type !== null && type !== undefined && contentType === null) errors.push(fieldError('content_type', AI_MESSAGES.invalid, 'validation.in'));

  const accountId = cleaned(body.social_account_id);
  let account: string | null = null;
  if (accountId !== null && accountId !== undefined) {
    if (!isUuid(accountId)) errors.push(fieldError('social_account_id', AI_MESSAGES.uuid, 'validation.uuid'));
    else if (await prisma.socialAccount.findFirst({where: {id: accountId, workspaceId}, select: {id: true}})) account = accountId;
    else errors.push(fieldError('social_account_id', AI_MESSAGES.invalid, 'validation.exists'));
  }

  if (errors.length > 0 || !mode) return failWith(errors);
  return {mode, prompt, currentContent: currentContent ?? '', previousContent, network, contentType, accountId: account};
}

/**
 * Suggests a caption; nothing is saved (TryPost `AssistPostContent`). The cap is the one of the card being served: the
 * account's network wins over the one sent, and the whole text is fitted to it afterwards. An empty answer is a 422 on the
 * field the user typed in; a provider failure is a 502.
 */
export async function assistPostContent(workspaceId: string, input: AssistInput, locale: string): Promise<string> {
  const account = input.accountId ? await prisma.socialAccount.findFirst({where: {id: input.accountId, workspaceId}, select: {platform: true}}) : null;
  const network = (account?.platform as SocialNetwork | undefined) ?? input.network;
  const limit = network ? maxContentLengthFor(network, input.contentType ?? undefined) : null;
  let text: string;
  try {
    text = (
      await chat({
        instructions: assistantInstructions({mode: input.mode, language: promptLanguage(locale), network, hardMaxChars: limit}),
        prompt: dataMessage({
          ...(modeRequiresPrompt(input.mode) ? {request: input.prompt ?? ''} : {}),
          ...(input.currentContent.trim() !== '' ? {existing_caption: input.currentContent} : {}),
          ...((input.previousContent ?? '').trim() !== '' ? {previous_suggestion: input.previousContent} : {}),
        }),
        temperature: 0.7,
      })
    ).trim();
  } catch (error) {
    if (error instanceof AiError) throw badGateway(AI_MESSAGES.assistantError);
    throw error;
  }
  if (text === '') return failWith([fieldError(modeRequiresPrompt(input.mode) ? 'prompt' : 'current_content', AI_MESSAGES.assistantError, 'ai.empty')]);
  return network && limit !== null ? adaptCaption(text, network, limit) : text;
}
