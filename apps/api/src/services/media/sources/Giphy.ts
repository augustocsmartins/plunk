import {createHash} from 'node:crypto';

import {redis} from '../../../database/redis.js';
import {isSourceEnabled, mediaSourceSettings} from './MediaSources.js';

const CACHE_SECONDS = 600;
const TIMEOUT_MS = 10_000;
/** GIPHY refuses an offset past this one. */
const MAX_OFFSET = 4999;
/** Results per page: the default pagination of the API (TryPost `app.pagination.default`). */
export const PICKER_PAGE_SIZE = 20;

export interface GifResult {
  id: string;
  title: string | null;
  url_preview: string | null;
  url: string;
  width: number;
  height: number;
  giphy_url: string | null;
}
export interface GifPage {
  results: GifResult[];
  has_more: boolean;
}

const hasMore = (count: number, next: number, total: number): boolean => count !== 0 && next <= MAX_OFFSET && next < total;

/** A GIF as the picker shows it: a light preview, and the rendition the post takes (`downsized_medium`, under 5 MB). */
const formatGif = (gif: Record<string, any>): GifResult => ({
  id: String(gif.id),
  title: gif.title ?? null,
  url_preview: gif.images?.fixed_width?.url ?? null,
  url: gif.images.downsized_medium.url,
  width: Number(gif.images?.fixed_width?.width ?? 0),
  height: Number(gif.images?.fixed_width?.height ?? 0),
  giphy_url: gif.url ?? null,
});

/** GIF search for the GIPHY picker (TryPost `GiphyService`). Results are the same for every user, so a page is cached. Null when GIPHY could not answer. */
export const Giphy = {
  search: (query: string, page = 1): Promise<GifPage | null> => {
    const term = query.trim().toLowerCase();
    return pageOf(`search:${page}:${md5(term)}`, 'gifs/search', {q: term}, page);
  },
  trending: (page = 1): Promise<GifPage | null> => pageOf(`trending:${page}`, 'gifs/trending', {}, page),
};

const md5 = (value: string): string => createHash('md5').update(value).digest('hex');

async function pageOf(key: string, path: string, query: Record<string, string>, page: number): Promise<GifPage | null> {
  if (!isSourceEnabled('giphy')) return {results: [], has_more: false};
  const offset = (page - 1) * PICKER_PAGE_SIZE;
  const cacheKey = `giphy:${key}:${PICKER_PAGE_SIZE}`;
  const cached = await redis.get(cacheKey);
  if (cached) return JSON.parse(cached) as GifPage;

  const settings = mediaSourceSettings().giphy;
  const url = new URL(`${settings.api}/${path}`);
  for (const [name, value] of Object.entries({...query, limit: String(PICKER_PAGE_SIZE), offset: String(offset), rating: settings.rating, api_key: settings.apiKey})) url.searchParams.set(name, value);
  let data: Record<string, any> | null = null;
  try {
    const response = await fetch(url, {signal: AbortSignal.timeout(TIMEOUT_MS)});
    const json = (await response.json().catch(() => null)) as Record<string, any> | null;
    if (response.ok && json && typeof json === 'object') data = json;
  } catch {
    data = null;
  }
  if (data === null) return null;

  const count = Number(data.pagination?.count ?? 0);
  const fresh: GifPage = {
    results: (Array.isArray(data.data) ? data.data : []).filter((gif: unknown) => gif && typeof gif === 'object' && (gif as any).images?.downsized_medium?.url).map(formatGif),
    has_more: hasMore(count, offset + count, Number(data.pagination?.total_count ?? 0)),
  };
  await redis.set(cacheKey, JSON.stringify(fresh), 'EX', CACHE_SECONDS);
  return fresh;
}
