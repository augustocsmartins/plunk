import {createHash} from 'node:crypto';

import {rssFeedUrlIdentity} from '@plunk/shared';

/** The hash the unique `[workspaceId, urlHash]` index holds: variants of one address share it (TryPost `RssFeedUrl::hash`). */
export const rssFeedUrlHash = (url: string): string => createHash('sha256').update(rssFeedUrlIdentity(url)).digest('hex');

/** The hash of an item's guid (TryPost `RssFeedItem::hashGuid`). */
export const hashGuid = (guid: string): string => createHash('sha256').update(guid).digest('hex');
