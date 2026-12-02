import {createHash} from 'node:crypto';

import {redis} from '../../../database/redis.js';
import {mediaSourceSettings} from './MediaSources.js';
import {PICKER_PAGE_SIZE} from './Giphy.js';

const REFERRAL_QUERY = 'utm_source=plunk&utm_medium=referral';
const CACHE_SECONDS = 600;
const TIMEOUT_MS = 10_000;

export interface UnsplashPhoto {
  id: string;
  url_small: string | null;
  url_regular: string | null;
  url_full: string | null;
  download_location: string | null;
  description: string | null;
  width: number | null;
  height: number | null;
  author: {name: string | null; url: string | null};
  unsplash_url: string;
}

const withReferral = (url: string): string | null => (url === '' ? null : `${url}${url.includes('?') ? '&' : '?'}${REFERRAL_QUERY}`);

/** Photos carry the referral links Unsplash's guidelines ask for: the photographer's profile and unsplash.com. */
const formatPhoto = (photo: Record<string, any>): UnsplashPhoto => ({
  id: photo.id,
  url_small: photo.urls?.small ?? null,
  url_regular: photo.urls?.regular ?? null,
  url_full: photo.urls?.full ?? null,
  download_location: photo.links?.download_location ?? null,
  description: photo.alt_description ?? null,
  width: photo.width ?? null,
  height: photo.height ?? null,
  author: {name: photo.user?.name ?? null, url: withReferral(String(photo.user?.links?.html ?? ''))},
  unsplash_url: withReferral(`${mediaSourceSettings().unsplash.website}/`) as string,
});

async function remember<T>(key: string, load: () => Promise<T | null>): Promise<T | null> {
  const cacheKey = `unsplash:${key}`;
  const cached = await redis.get(cacheKey);
  if (cached) return JSON.parse(cached) as T;
  const fresh = await load();
  if (fresh !== null) await redis.set(cacheKey, JSON.stringify(fresh), 'EX', CACHE_SECONDS);
  return fresh;
}

async function fetchJson(path: string, query: Record<string, string>): Promise<any | null> {
  const {api, accessKey} = mediaSourceSettings().unsplash;
  const url = new URL(`${api}/${path}`);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  try {
    const response = await fetch(url, {headers: {Authorization: `Client-ID ${accessKey}`}, signal: AbortSignal.timeout(TIMEOUT_MS)});
    const json = await response.json().catch(() => null);
    return response.ok && json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  }
}

/** Unsplash search and trending for the picker (TryPost `UnsplashService`). Null when Unsplash could not answer. */
export const Unsplash = {
  async search(query: string, page = 1): Promise<{results: UnsplashPhoto[]; total: number; total_pages: number} | null> {
    if (mediaSourceSettings().unsplash.accessKey === '') return {results: [], total: 0, total_pages: 0};
    const term = query.trim().toLowerCase();
    return remember(`search:${page}:${PICKER_PAGE_SIZE}:${createHash('md5').update(term).digest('hex')}`, async () => {
      const data = await fetchJson('search/photos', {query: term, page: String(page), per_page: String(PICKER_PAGE_SIZE)});
      return data === null ? null : {results: (data.results ?? []).map(formatPhoto), total: Number(data.total ?? 0), total_pages: Number(data.total_pages ?? 0)};
    });
  },

  async trending(page = 1): Promise<UnsplashPhoto[] | null> {
    if (mediaSourceSettings().unsplash.accessKey === '') return [];
    return remember(`trending:${page}:${PICKER_PAGE_SIZE}`, async () => {
      const data = await fetchJson('photos', {page: String(page), per_page: String(PICKER_PAGE_SIZE), order_by: 'popular'});
      return Array.isArray(data) ? data.map(formatPhoto) : null;
    });
  },

  /** Unsplash's download event for a photo the user picked; a failure never undoes the pick. */
  async trackDownload(downloadLocation: string): Promise<void> {
    try {
      await fetch(downloadLocation, {headers: {Authorization: `Client-ID ${mediaSourceSettings().unsplash.accessKey}`}, signal: AbortSignal.timeout(5000)});
    } catch {
      // Best effort.
    }
  },
};
