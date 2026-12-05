import {displayLength, type SocialNetwork} from '@plunk/shared';
import signale from 'signale';

import {chat} from './AiService.js';
import {dataMessage} from './messagingPrompts.js';
import {shortenerInstructions} from './prompts.js';

/**
 * Asks the model to shorten a caption; null when it fails or still does not fit (`PostContentShortener`). The caption may have
 * come from a network post, so it travels as data in the user message and the instructions stay trusted text only.
 */
export async function shortenCaption(caption: string, network: SocialNetwork, limit: number): Promise<string | null> {
  try {
    const result = (await chat({instructions: shortenerInstructions(network, limit), prompt: dataMessage({caption}), temperature: 0.2})).trim();
    return result !== '' && displayLength(result) <= limit ? result : null;
  } catch (error) {
    signale.warn(`[AI] Shortening a caption failed: ${(error as Error).message}`);
    return null;
  }
}
