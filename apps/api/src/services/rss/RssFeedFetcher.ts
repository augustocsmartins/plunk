/** Fetches a feed, optionally discovering it from an html page (TryPost `RssFeedFetcher`): a size cap, a time budget, one discovery hop. */
import {RSS_FEEDS_FETCH_BUDGET_SECONDS, RSS_FEEDS_MAX_RESPONSE_BYTES} from '../../app/constants.js';
import {EndpointNotAllowed} from '../webhooks/SafeHttp.js';
import {MAX_URL_LENGTH} from './RssFeedItemNormalizer.js';
import {discoverFeed, InvalidFeedError, parseFeed} from './RssFeedParser.js';
import {guardUrl, normalizeUrl, tryFetch, type FetchedBody} from './SafeFetch.js';
import type {FetchedFeed} from './types.js';

/** The keys a failure is recorded and shown under. */
export type RssFetchErrorKey = 'not_a_feed' | 'unreachable' | 'blocked_url';

export class RssFeedFetchError extends Error {
  constructor(readonly errorKey: RssFetchErrorKey) {
    super(errorKey);
    this.name = 'RssFeedFetchError';
  }
}

async function download(url: string, deadline: number): Promise<FetchedBody> {
  if ([...url].length > MAX_URL_LENGTH) throw new RssFeedFetchError('unreachable');
  try {
    await guardUrl(url);
  } catch (error) {
    throw new RssFeedFetchError(error instanceof EndpointNotAllowed ? 'blocked_url' : 'unreachable');
  }
  const fetched = await tryFetch(url, RSS_FEEDS_MAX_RESPONSE_BYTES, {deadline});
  if (fetched === null || [...fetched.finalUrl].length > MAX_URL_LENGTH) throw new RssFeedFetchError('unreachable');
  return fetched;
}

async function fetchWithin(url: string, allowDiscovery: boolean, deadline: number): Promise<FetchedFeed> {
  const fetched = await download(url, deadline);
  try {
    return {url: fetched.finalUrl, feed: parseFeed(fetched.body, fetched.finalUrl)};
  } catch (error) {
    if (!(error instanceof InvalidFeedError)) throw error;
    const discovered = allowDiscovery && Date.now() < deadline ? discoverFeed(fetched.body, fetched.finalUrl) : null;
    if (discovered === null) throw new RssFeedFetchError('not_a_feed');
    return fetchWithin(discovered, false, deadline);
  }
}

export function fetchFeed(url: string, allowDiscovery = false): Promise<FetchedFeed> {
  return fetchWithin(normalizeUrl(url), allowDiscovery, Date.now() + RSS_FEEDS_FETCH_BUDGET_SECONDS * 1000);
}
