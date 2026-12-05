import {promptLanguage} from './AiService.js';
import {inboxReplyInstructions} from './messagingPrompts.js';
import {clip, requestSuggestions} from './suggestions.js';

export const INBOX_CONTEXT_MESSAGES = 20;
const MESSAGE_MAX = 1_000;
const REPLY_COUNT = 3;
const REPLY_MAX = 1_000;

export interface ConversationMessage {
  fromMe: boolean;
  text: string;
}

/**
 * The reply suggestion of the inbox: the one function that sends the conversation text to the provider (design 5.2), on the
 * person's explicit request (the controller demands the confirmation on every call). Only the latest messages go, each as
 * "Customer" or "Us": the contact's id and username never do.
 */
export async function suggestInboxReply(messages: ConversationMessage[], locale: string): Promise<string[]> {
  const conversation = messages
    .filter(message => message.text.trim() !== '')
    .slice(-INBOX_CONTEXT_MESSAGES)
    .map(message => ({speaker: message.fromMe ? 'Us' : 'Customer', text: clip(message.text.trim(), MESSAGE_MAX)}));
  return requestSuggestions(inboxReplyInstructions({count: REPLY_COUNT, language: promptLanguage(locale)}), {conversation}, REPLY_COUNT, REPLY_MAX);
}
