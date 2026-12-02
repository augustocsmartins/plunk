import {redis} from '../../../database/redis.js';
import {decryptSocialToken, encryptSocialToken} from '../../social/socialTokenCrypto.js';
import type {RemoteFile} from '../RemoteMediaImporter.js';
import {downloadHosts, mediaSecretKey, mediaSourceSettings} from './MediaSources.js';

/** Items a post may hold (TryPost `Idea::MAX_MEDIA`): the most a picker session can bring. */
export const MAX_MEDIA_PER_POST = 10;
const MAX_TOKEN_TTL_SECONDS = 3600;
const REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_POLL_INTERVAL_MS = 5000;
const DEFAULT_POLL_TIMEOUT_MS = 600_000;
const MEDIA_ITEMS_PAGE_SIZE = 100;
/** One page past what the item cap needs, in case the first pages come back short. */
const EXTRA_PAGES = 1;

export const GOOGLE_PHOTOS_SESSION_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

export type PickedFile = RemoteFile | string;

const tokenKey = (userId: string, sessionId: string) => `google-photos:${userId}:${sessionId}`;
const pendingKey = (userId: string, sessionId: string) => `google-photos-pending:${userId}:${sessionId}`;

const milliseconds = (duration: unknown, fallback: number): number => {
  const match = typeof duration === 'string' ? /^(\d+(?:\.\d+)?)s$/.exec(duration) : null;
  return match ? Math.max(1000, Math.round(Number(match[1]) * 1000)) : fallback;
};
const polling = (config: unknown) => {
  const value = (config ?? {}) as {pollInterval?: unknown; timeoutIn?: unknown};
  return {interval_ms: milliseconds(value.pollInterval, DEFAULT_POLL_INTERVAL_MS), timeout_ms: milliseconds(value.timeoutIn, DEFAULT_POLL_TIMEOUT_MS)};
};

/**
 * Google Photos Picker API (TryPost `GooglePhotosPicker`). The access token of a session lives only in Redis, sealed, for at
 * most an hour; it is in no response, no queued job and no table.
 */
export class GooglePhotosPicker {
  static readonly SESSION_EXPIRED = 'session_expired';
  static readonly VIDEO_NOT_READY = 'video_not_ready';

  static maxItems(): number {
    return Math.max(1, Math.min(mediaSourceSettings().googlePhotos.maxItems, MAX_MEDIA_PER_POST));
  }

  private async request(method: string, path: string, accessToken: string, query: Record<string, string> = {}, body?: unknown): Promise<Response> {
    const url = new URL(`${mediaSourceSettings().googlePhotos.api}/v1/${path}`);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    return fetch(url, {
      method,
      headers: {Authorization: `Bearer ${accessToken}`, Accept: 'application/json', ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  async createSession(accessToken: string): Promise<{id: string; picker_uri: string; polling: {interval_ms: number; timeout_ms: number}}> {
    const response = await this.request('POST', 'sessions', accessToken, {}, {pickingConfig: {maxItemCount: String(GooglePhotosPicker.maxItems())}});
    const json = (await response.json().catch(() => ({}))) as {id?: string; pickerUri?: string; pollingConfig?: unknown};
    if (!response.ok || !json.id || !GOOGLE_PHOTOS_SESSION_PATTERN.test(json.id) || !json.pickerUri) throw new Error(`Google Photos session create failed (${response.status}).`);
    return {id: json.id, picker_uri: json.pickerUri, polling: polling(json.pollingConfig)};
  }

  async session(sessionId: string, accessToken: string): Promise<{media_items_set: boolean; polling: {interval_ms: number; timeout_ms: number}}> {
    const response = await this.request('GET', `sessions/${encodeURIComponent(sessionId)}`, accessToken);
    if (!response.ok) throw new Error(`Google Photos session read failed (${response.status}).`);
    const json = (await response.json().catch(() => ({}))) as {mediaItemsSet?: boolean; pollingConfig?: unknown};
    return {media_items_set: Boolean(json.mediaItemsSet), polling: polling(json.pollingConfig)};
  }

  /**
   * Every item the user picked, in the order picked, one page at a time up to the item cap. A string is the reason an
   * item cannot be imported. Null when the session cannot be read or nothing was picked.
   */
  async pickedFiles(sessionId: string, accessToken: string): Promise<PickedFile[] | null> {
    const files: PickedFile[] = [];
    const max = GooglePhotosPicker.maxItems();
    let pageToken: string | undefined;
    let pagesLeft = Math.ceil(max / MEDIA_ITEMS_PAGE_SIZE) + EXTRA_PAGES;
    let items: unknown[];
    do {
      const response = await this.request('GET', 'mediaItems', accessToken, {sessionId, pageSize: String(MEDIA_ITEMS_PAGE_SIZE), ...(pageToken ? {pageToken} : {})});
      if (!response.ok) return null;
      const json = (await response.json().catch(() => ({}))) as {mediaItems?: unknown[]; nextPageToken?: string};
      items = Array.isArray(json.mediaItems) ? json.mediaItems : [];
      for (const item of items) files.push(this.toRemoteFile((item ?? {}) as Record<string, any>));
      pageToken = json.nextPageToken;
      pagesLeft -= 1;
    } while (items.length > 0 && pagesLeft > 0 && typeof pageToken === 'string' && pageToken !== '' && files.length < max);
    return files.length === 0 ? null : files.slice(0, max);
  }

  private toRemoteFile(item: Record<string, any>): PickedFile {
    const baseUrl = String(item.mediaFile?.baseUrl ?? '');
    if (baseUrl === '') return GooglePhotosPicker.SESSION_EXPIRED;
    const isVideo = item.type === 'VIDEO';
    if (isVideo && item.mediaFile?.mediaFileMetadata?.videoMetadata?.processingStatus !== 'READY') return GooglePhotosPicker.VIDEO_NOT_READY;
    return {
      url: `${baseUrl}${isVideo ? '=dv' : '=d'}`,
      filename: String(item.mediaFile?.filename ?? ''),
      headers: {},
      allowedHosts: downloadHosts('google_photos'),
      source: 'google_photos',
      sourceMeta: {media_item_id: String(item.id ?? '')},
    };
  }

  static authorization(accessToken: string): Record<string, string> {
    return {Authorization: `Bearer ${accessToken}`};
  }

  /** How many downloads of a session are still running: the token and the session are dropped after the last one. */
  static async trackImports(userId: string, sessionId: string, count: number): Promise<void> {
    await redis.set(pendingKey(userId, sessionId), String(count), 'EX', MAX_TOKEN_TTL_SECONDS);
  }

  /** One import is over (a double release counts once); the last one discards the session. */
  async releaseImport(userId: string, sessionId: string, importId: string): Promise<void> {
    if ((await redis.set(`google-photos-released:${importId}`, '1', 'EX', MAX_TOKEN_TTL_SECONDS, 'NX')) === null) return;
    if ((await redis.decr(pendingKey(userId, sessionId))) > 0) return;
    await this.discard(userId, sessionId);
  }

  /** Forgets the session's token and deletes the session at Google (a failure there never surfaces). */
  async discard(userId: string, sessionId: string): Promise<void> {
    const accessToken = await GooglePhotosPicker.token(userId, sessionId);
    await GooglePhotosPicker.forget(userId, sessionId);
    await redis.del(pendingKey(userId, sessionId));
    if (accessToken !== null) await this.deleteSession(sessionId, accessToken).catch(() => undefined);
  }

  async deleteSession(sessionId: string, accessToken: string): Promise<void> {
    await this.request('DELETE', `sessions/${encodeURIComponent(sessionId)}`, accessToken);
  }

  static async rememberToken(userId: string, sessionId: string, accessToken: string, expiresIn: number): Promise<void> {
    await redis.set(tokenKey(userId, sessionId), encryptSocialToken(accessToken, mediaSecretKey()), 'EX', Math.max(1, Math.min(expiresIn, MAX_TOKEN_TTL_SECONDS)));
  }

  static async token(userId: string, sessionId: string): Promise<string | null> {
    const sealed = await redis.get(tokenKey(userId, sessionId));
    if (sealed === null) return null;
    try {
      return decryptSocialToken(sealed, mediaSecretKey());
    } catch {
      return null;
    }
  }

  static async forget(userId: string, sessionId: string): Promise<void> {
    await redis.del(tokenKey(userId, sessionId));
  }
}
