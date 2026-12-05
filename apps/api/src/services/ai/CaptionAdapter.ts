import {displayLength, displayText, keepFirstHashtags, maxContentLength, maxHashtags, type SocialNetwork} from '@plunk/shared';

import {isAiEnabled} from './AiService.js';
import {shortenCaption} from './PostShortener.js';

/** What the network measures: the text as it is sent (escaping a caption into markup and decoding it again changes nothing). */
const fits = (caption: string, limit: number): boolean => displayLength(caption) <= limit;

/**
 * Drops trailing words until the caption fits (`CaptionAdapter::truncate`). The cut works on the text the publisher sends (edges trimmed, runs of
 * blank lines collapsed), so blanks it would drop never spend the budget. Line breaks and repeated spaces before the cut are kept; the cut is at
 * the last word boundary inside the limit, and a caption with no boundary to cut at is cut hard rather than emptied.
 */
export function truncate(caption: string, limit: number): string {
  if (fits(caption, limit)) return caption;
  const characters = Array.from(displayText(caption));
  let head = characters.slice(0, limit).join('');
  if (!/\s/u.test(characters[limit] ?? '')) {
    const boundary = head.search(/\s\S*$/u);
    if (boundary > 0) head = head.slice(0, boundary);
  }
  head = head.trimEnd();
  return head === '' ? characters.slice(0, limit).join('') : head;
}

/**
 * Fits a caption to what a network takes (TryPost `CaptionAdapter::adapt`): hashtags past the network's cap go first; a caption that
 * fits is returned untouched; else the model shortens it once, and if that is unavailable, fails or still overflows the words are cut.
 * One adapter serves one caption going to several networks: networks that share a limit share the model's answer (a tighter limit
 * gets its own call, since a longer answer would not fit it).
 */
export class CaptionAdapter {
  private readonly shortened = new Map<string, Promise<string | null>>();

  /** `ai: false` keeps the adapter deterministic: what is published without a person reading it must never be model-written. */
  constructor(private readonly options: {ai?: boolean} = {}) {}

  /** `limit` is the cap of the card being served (the network's own when not given, less what the network counts besides the text). */
  async adapt(caption: string, network: SocialNetwork, limit: number = maxContentLength(network)): Promise<string> {
    const maximum = maxHashtags(network);
    const cap = (text: string): string => (maximum === null ? text : keepFirstHashtags(text, maximum));
    const kept = cap(caption);
    if (fits(kept, limit)) return kept;
    const answer = this.options.ai !== false && isAiEnabled() ? await this.shorten(caption, network, limit) : null;
    if (answer === null) return truncate(kept, limit);
    const capped = cap(answer);
    return fits(capped, limit) ? capped : truncate(kept, limit);
  }

  /** The answer is shared by source caption and limit, whatever each destination does to the hashtags afterwards. */
  private shorten(caption: string, network: SocialNetwork, limit: number): Promise<string | null> {
    const key = `${limit}\u0000${caption}`;
    let pending = this.shortened.get(key);
    if (pending === undefined) {
      pending = shortenCaption(caption, network, limit);
      this.shortened.set(key, pending);
    }
    return pending;
  }
}

/** One caption for one network (the composer's AI suggestions). */
export const adaptCaption = (caption: string, network: SocialNetwork, limit?: number): Promise<string> => new CaptionAdapter().adapt(caption, network, limit);
