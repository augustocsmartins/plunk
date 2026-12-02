import {useEffect, useRef, useState} from 'react';

import type {MediaItem} from './types';

/** The OpenGraph card of the link a network will publish (TryPost `useLinkCard`). */
export interface LinkCard {
  uri: string;
  domain: string;
  title: string;
  description: string;
  image: string | null;
}

export type FetchLinkCard = (url: string) => Promise<LinkCard | null>;

export const firstHttpUrl = (text: string): string | null => text.match(/https?:\/\/\S+/)?.[0] ?? null;

const CARD_TTL_MS = 10 * 60 * 1000;
const DEBOUNCE_MS = 400;
const sharedCards = new Map<string, {expiresAt: number; request: Promise<LinkCard | null>}>();

/** One request per link for ten minutes; a failed one is forgotten so a later try can recover. */
function sharedCard(target: string, fetchCard: FetchLinkCard, now: number): Promise<LinkCard | null> {
  const cached = sharedCards.get(target);
  if (cached && cached.expiresAt > now) return cached.request;
  const request = fetchCard(target).catch(() => {
    sharedCards.delete(target);
    return null;
  });
  sharedCards.set(target, {expiresAt: now + CARD_TTL_MS, request});
  return request;
}

export const resetLinkCards = (): void => sharedCards.clear();

/**
 * The card for the first link of the text. Attached media hides it; a slow answer never revives a removed link or overwrites a
 * newer one, and the card disappears the moment the link changes so A is never shown while B loads.
 */
export function useLinkCard(content: string, media: MediaItem[], fetchCard: FetchLinkCard | undefined, selectUrl: (text: string) => string | null = firstHttpUrl): {card: LinkCard | null; loading: boolean} {
  const [card, setCard] = useState<LinkCard | null>(null);
  const request = useRef(0);
  const url = media.length === 0 && fetchCard ? selectUrl(content) : null;
  const [loading, setLoading] = useState(url !== null);
  // The card disappears the moment the link changes (adjusted while rendering, not in an effect).
  const [cardUrl, setCardUrl] = useState(url);
  if (cardUrl !== url) {
    setCardUrl(url);
    setCard(null);
    setLoading(url !== null);
  }

  useEffect(() => {
    request.current += 1;
    const id = request.current;
    if (url === null || !fetchCard) return;
    const timer = setTimeout(() => {
      void sharedCard(url, fetchCard, Date.now()).then(data => {
        if (id !== request.current) return;
        setCard(data?.uri ? data : null);
        setLoading(false);
      });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps

  return {card, loading};
}
