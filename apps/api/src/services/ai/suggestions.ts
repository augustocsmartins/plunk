import {AI_MESSAGES, badGateway} from './AiErrors.js';
import {AiError, chat, parseJsonObject} from './AiService.js';
import {dataMessage} from './messagingPrompts.js';

export const clip = (text: string, max: number): string => Array.from(text).slice(0, max).join('');

/**
 * One provider call that must answer `{"suggestions": [...]}`: at most `count` non-empty strings cut to `max`; none is a failure (502).
 * `instructions` is trusted text only; whatever a person wrote is in `data`, which goes in the user message. */
export async function requestSuggestions(instructions: string, data: Record<string, unknown>, count: number, max: number): Promise<string[]> {
  let answer: Record<string, unknown> | null;
  try {
    answer = parseJsonObject(await chat({instructions, prompt: dataMessage(data), temperature: 0.8}));
  } catch (error) {
    if (error instanceof AiError) throw badGateway(AI_MESSAGES.messagingError);
    throw error;
  }
  const raw = Array.isArray(answer?.suggestions) ? answer.suggestions : [];
  const suggestions = raw
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map(item => clip(item.trim(), max))
    .slice(0, count);
  if (suggestions.length === 0) throw badGateway(AI_MESSAGES.messagingError);
  return suggestions;
}
