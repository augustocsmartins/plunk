import {AI_IDEA_ANSWER_MAX_LENGTH, AI_IDEA_TITLE_MAX_LENGTH, AI_PROMPT_MAX_LENGTH, characterCount} from '@plunk/shared';

import type {FieldError} from '../../exceptions/index.js';
import {AI_MESSAGES, badGateway, failWith, fieldError, maxMessage} from './AiErrors.js';
import {AiError, chat, parseJsonObject, promptLanguage} from './AiService.js';
import {dataMessage} from './messagingPrompts.js';
import {ideaInstructions} from './prompts.js';

export interface IdeaRequest {
  business: string;
  audience: string;
  notes: string | null;
}

export interface GeneratedIdea {
  title: string;
  body: string;
}

const clip = (text: string, max: number): string => Array.from(text).slice(0, max).join('');

/** `GenerateIdeaRequest`: business and audience are required (at most 1000 characters), notes are optional (at most 10000). */
export function parseIdeaRequest(body: Record<string, unknown>): IdeaRequest {
  const errors: FieldError[] = [];
  const read = (field: string, max: number, required: boolean): string | null => {
    const raw = body[field];
    const value = typeof raw === 'string' ? raw.trim() || null : raw;
    if (value === null || value === undefined) {
      if (required) errors.push(fieldError(field, AI_MESSAGES.required, 'validation.required'));
      return null;
    }
    if (typeof value !== 'string') {
      errors.push(fieldError(field, AI_MESSAGES.string, 'validation.string'));
      return null;
    }
    if (characterCount(value) > max) errors.push(fieldError(field, maxMessage(max), 'validation.max.string'));
    return value;
  };
  const business = read('business', AI_IDEA_ANSWER_MAX_LENGTH, true);
  const audience = read('audience', AI_IDEA_ANSWER_MAX_LENGTH, true);
  const notes = read('notes', AI_PROMPT_MAX_LENGTH, false);
  if (errors.length > 0 || business === null || audience === null) return failWith(errors);
  return {business, audience, notes};
}

/** One idea, never stored (TryPost `GenerateIdea`); an answer without a title is a failure like the provider's. */
export async function generateIdea(request: IdeaRequest, locale: string): Promise<GeneratedIdea> {
  let answer: Record<string, unknown> | null;
  try {
    answer = parseJsonObject(await chat({instructions: ideaInstructions({language: promptLanguage(locale)}), prompt: dataMessage({business: request.business, audience: request.audience, ...(request.notes ? {notes: request.notes} : {})}), temperature: 0.8}));
  } catch (error) {
    if (error instanceof AiError) throw badGateway(AI_MESSAGES.ideasError);
    throw error;
  }
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
  const title = clip(text(answer?.title), AI_IDEA_TITLE_MAX_LENGTH);
  if (title === '') throw badGateway(AI_MESSAGES.ideasError);
  return {title, body: clip(text(answer?.body), AI_PROMPT_MAX_LENGTH)};
}
