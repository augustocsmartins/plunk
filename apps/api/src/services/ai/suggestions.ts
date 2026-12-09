import {AI_MESSAGES, badGateway} from './AiErrors.js';
import {AiError, chat, parseJsonObject} from './AiService.js';
import {clip, dataMessage} from './payload.js';

/**
 * One provider call that must answer `{"suggestions": [...]}`: at most `count` non-empty strings, trimmed and not cut to a field limit (the editor measures the limit of its field and blocks a
 * suggestion that does not fit, so nothing is silently shortened); `safetyMax`, when given, only bounds runaway provider output. None is a failure (502).
 * `instructions` is trusted text only; whatever a person wrote is in `data`, which goes in the user message. */
export async function requestSuggestions(instructions: string, data: Record<string, unknown>, count: number, safetyMax?: number): Promise<string[]> {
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
    .map(item => (safetyMax === undefined ? item.trim() : clip(item.trim(), safetyMax)))
    .slice(0, count);
  if (suggestions.length === 0) throw badGateway(AI_MESSAGES.messagingError);
  return suggestions;
}
