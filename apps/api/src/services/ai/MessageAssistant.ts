import type {FieldError} from '../../exceptions/index.js';
import {AI_MESSAGES, failWith, fieldError} from './AiErrors.js';
import {promptLanguage} from './AiService.js';
import {type MessageChannel, messageData, messageInstructions, type MessageTask} from './messagingPrompts.js';
import {redactPersonalData} from './PersonalData.js';
import {readBriefAndContent, requireOneOf} from './RequestFields.js';
import {requestSuggestions} from './suggestions.js';

/** A safety bound on what the provider may return for an e-mail (not a field limit: the editors block what does not fit). */
const EMAIL_MAX = 20_000;
export const MESSAGE_TASKS: readonly MessageTask[] = ['subject', 'body', 'variations'];
const COUNTS: Record<MessageTask, number> = {subject: 3, body: 1, variations: 3};

export interface MessageRequest {
  task: MessageTask;
  /** What the person wants to say; required unless there is a text to rewrite. */
  brief: string;
  currentContent: string;
}

/** `task` is one of subject, body, variations; `brief` (or, for variations and rewrites, `current_content`) must say something. */
export function parseMessageRequest(body: Record<string, unknown>): MessageRequest {
  const errors: FieldError[] = [];
  const task = body.task;
  if (typeof task !== 'string' || !MESSAGE_TASKS.includes(task as MessageTask)) errors.push(fieldError('task', AI_MESSAGES.invalid, 'validation.in'));
  const {brief, currentContent} = readBriefAndContent(body, errors);
  if (task === 'variations') requireOneOf(errors, 'current_content', currentContent);
  else requireOneOf(errors, 'brief', brief);
  if (errors.length > 0) return failWith(errors);
  return {task: task as MessageTask, brief, currentContent};
}

/** Suggestions for an e-mail or a WhatsApp message. Only suggestions come back: nothing is saved or sent. Contact data is stripped first. */
export async function suggestMessage(channel: MessageChannel, request: MessageRequest, locale: string): Promise<string[]> {
  const count = COUNTS[request.task];
  const instructions = messageInstructions({
    channel,
    task: request.task,
    count,
    language: promptLanguage(locale),
  });
  const data = messageData(redactPersonalData(request.brief), redactPersonalData(request.currentContent));
  return requestSuggestions(instructions, data, count, channel === 'email' ? EMAIL_MAX : undefined);
}
