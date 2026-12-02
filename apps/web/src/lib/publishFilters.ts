/** The filters the Publish views keep in the address: labels, untagged and (on a channel's page) the channel (TryPost `PublishFilters`). */
export interface PublishQuery {
  labels: string[];
  untagged: boolean;
  channel: string | null;
}

type Query = Record<string, string | string[] | undefined>;

/** Next.js keeps `labels[]=a` under the key `labels[]`, so both spellings are read. */
export function readPublishQuery(query: Query): PublishQuery {
  const labels: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (key !== 'labels' && !/^labels\[\d*\]$/.test(key)) continue;
    for (const item of Array.isArray(value) ? value : [value]) if (item) labels.push(item);
  }
  const channel = query.channel;
  return {labels, untagged: query.untagged === '1' || query.untagged === 'true', channel: typeof channel === 'string' && channel !== '' ? channel : null};
}

/** The query string of the filters, in the `labels[]=a&untagged=1` form the API reads; `extra` adds the page's own parameters. */
export function publishSearch(filters: PublishQuery, extra: Record<string, string | undefined> = {}, options: {withChannel?: boolean} = {}): string {
  const params = new URLSearchParams();
  for (const label of filters.labels) params.append('labels[]', label);
  if (filters.untagged) params.set('untagged', '1');
  if (options.withChannel && filters.channel) params.set('channel', filters.channel);
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) params.set(key, value);
  return params.toString();
}
