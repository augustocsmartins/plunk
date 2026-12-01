import {displayLength, keepFirstHashtags, maxContentLength, maxHashtags, type SocialNetwork} from '@plunk/shared';
import signale from 'signale';

import {chat} from './AiService.js';
import {shortenerInstructions} from './prompts.js';

const fits = (caption: string, limit: number): boolean => displayLength(caption) <= limit;

/** Drops trailing words until the caption fits; cuts the characters when there is no space left to cut at (`CaptionAdapter::truncate`). */
function truncate(caption: string, limit: number): string {
  let candidate = caption;
  while (!fits(candidate, limit) && candidate.includes(' ')) candidate = candidate.slice(0, candidate.lastIndexOf(' ')).trimEnd();
  return fits(candidate, limit) ? candidate : Array.from(caption).slice(0, limit).join('');
}

/** Asks the model to shorten a caption; null when it fails or still does not fit (`PostContentShortener`). */
export async function shortenCaption(caption: string, network: SocialNetwork, limit: number): Promise<string | null> {
  try {
    const result = (await chat({instructions: shortenerInstructions(network, limit), prompt: caption, temperature: 0.2})).trim();
    return result !== '' && fits(result, limit) ? result : null;
  } catch (error) {
    signale.warn(`[AI] Shortening a caption failed: ${(error as Error).message}`);
    return null;
  }
}

/**
 * Fits an AI suggestion to what the network counts (TryPost `CaptionAdapter::adapt`): hashtags past the network's cap go
 * first, then the model shortens it once, then the words are cut. `limit` is the cap of the card being served.
 */
export async function adaptCaption(caption: string, network: SocialNetwork, limit: number = maxContentLength(network)): Promise<string> {
  const maximum = maxHashtags(network);
  const kept = maximum === null ? caption : keepFirstHashtags(caption, maximum);
  if (fits(kept, limit)) return kept;
  return (await shortenCaption(kept, network, limit)) ?? truncate(kept, limit);
}
