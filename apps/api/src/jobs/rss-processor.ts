/** The `rss` queue: the sweep every 5 minutes that queues the feeds due, the fetch of one feed and the cover lookup of one item. */
import {pollFeeds, runFeedFetch} from '../services/rss/RssFeeds.js';
import {fetchItemImage} from '../services/rss/RssItems.js';
import {registerStage6Handler} from './stage6-processors.js';

let registered = false;

export function registerRssHandlers(): void {
  if (registered) return;
  registered = true;
  registerStage6Handler('rss', 'poll-sweep', async () => void (await pollFeeds()));
  registerStage6Handler('rss', 'fetch-feed', async job => runFeedFetch((job.data as {feedId: string}).feedId));
  registerStage6Handler('rss', 'fetch-item-image', async job => fetchItemImage((job.data as {itemId: string}).itemId));
}

export function resetRssHandlers(): void {
  registered = false;
}
