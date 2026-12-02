import {createHash} from 'node:crypto';

import type {SocialAccount} from '@plunk/db';
import type {InstagramAudioDto} from '@plunk/types';

import {loadInstagramConfig} from '../../app/instagramConfig.js';
import {redis} from '../../database/redis.js';
import {RateLimitError, ValidationError} from '../../exceptions/index.js';
import {GraphClient, GraphConnectionError, type GraphClientOptions} from '../publishing/GraphClient.js';
import {GraphResponse} from '../publishing/GraphResponse.js';
import {resolvePublishCredentials} from '../publishing/PublishCredentials.js';
import {fieldError, messageFor} from '../posts/PostErrors.js';

/**
 * Instagram audio for Reels (TryPost `InstagramAudio`, `SearchInstagramAudio`, `GetInstagramAudio`), read from the Instagram Audio API, which
 * needs an account connected through Facebook. Answers are cached in Redis; a lookup that reaches Meta spends one of the workspace's 30 a minute.
 * @see https://developers.facebook.com/docs/instagram-platform/content-publishing/audio-api/
 */

/** Uncached audio lookups a workspace may make per minute. */
export const LOOKUPS_PER_MINUTE = 30;
export const AUDIO_TYPES = ['music', 'original_sound'] as const;
export type AudioType = (typeof AUDIO_TYPES)[number];
/** Original sounds per search whose creator picture is looked up. */
const PICTURE_LOOKUPS = 10;

const SEARCH_TTL = 600;
const PARTIAL_SEARCH_TTL = 60;
const AUDIO_TTL = 3600;
const PICTURE_TTL = 6 * 3600;
const FAILED_PICTURE_TTL = 600;

export interface AudioDeps extends GraphClientOptions {
  /** The Graph endpoint and token of the account; defaults to the publish credentials. */
  credentials?: (account: AudioAccount) => Promise<{accessToken: string; baseUrl: string}>;
}

export type AudioAccount = Pick<SocialAccount, 'id' | 'workspaceId' | 'platform' | 'platformUserId' | 'metaLogin' | 'meta' | 'accessToken' | 'tokenExpiresAt'>;

const failure = (): ValidationError => new ValidationError([fieldError('q', 'posts.form.instagram.music.search_failed')], messageFor('posts.form.instagram.music.search_failed'));

/** An audio asset as Plunk returns it; original sounds carry the creator instead of an artist and their picture instead of a cover. */
export function presentAudio(track: unknown): InstagramAudioDto {
  const data = (track !== null && typeof track === 'object' ? track : {}) as Record<string, unknown>;
  const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : null);
  const duration = data.duration_in_ms;
  const username = text(data.ig_username);
  return {
    id: text(data.audio_id) ?? text(data.id) ?? '',
    type: text(data.audio_type),
    title: typeof data.title === 'string' ? data.title : '',
    artist: text(data.display_artist) ?? username,
    cover_url: text(data.cover_artwork_thumbnail_uri) ?? text(data.cover_artwork_thumbnail_url) ?? text(data.profile_picture_url),
    duration_ms: typeof duration === 'number' || (typeof duration === 'string' && duration !== '' && !Number.isNaN(Number(duration))) ? Math.trunc(Number(duration)) : null,
    preview_url: text(data.download_url),
  };
}

/** Counts one uncached lookup for the workspace; past the allowance it is a 429 telling when the minute ends (`InstagramAudio::spend`). */
export async function spendLookup(workspaceId: string): Promise<void> {
  const key = `instagram-audio:${workspaceId}`;
  const hits = await redis.incr(key);
  if (hits === 1) await redis.expire(key, 60);
  if (hits > LOOKUPS_PER_MINUTE) {
    const left = await redis.ttl(key);
    throw new RateLimitError(messageFor('posts.form.instagram.music.too_many_searches'), left > 0 ? left : 60);
  }
}

async function graph(account: AudioAccount, deps: AudioDeps, timeoutMs: number): Promise<{client: GraphClient; baseUrl: string}> {
  const config = loadInstagramConfig();
  const credentials = deps.credentials ? await deps.credentials(account) : config ? await resolvePublishCredentials(account, config) : null;
  if (!credentials) throw failure();
  return {client: new GraphClient(credentials.accessToken, {...deps, timeoutMs, attempts: 1}), baseUrl: credentials.baseUrl};
}

/** Instagram Login accounts cannot use the Audio API; it needs Facebook Login (`metaLogin` UNIFIED). */
export const usesFacebookLogin = (account: Pick<SocialAccount, 'metaLogin'>): boolean => account.metaLogin === 'UNIFIED';

const trimmed = (query: string): string => query.replace(/\s+/g, ' ').trim();
const stripAccents = (value: string): string => value.normalize('NFKD').replace(/\p{M}/gu, '');

/**
 * The music search answers with the closest tracks of the catalogue licensed to third parties, related or not, when the searched artist is not in
 * it; only a track naming every searched word is kept. A word matches as typed or without accents, so "cafe" finds "Café" (`SearchInstagramAudio::matches`).
 */
function matches(track: InstagramAudioDto, query: string): boolean {
  const haystack = `${track.title} ${track.artist ?? ''}`.toLowerCase();
  const plain = stripAccents(haystack);
  return query
    .toLowerCase()
    .split(/\s+/u)
    .filter(Boolean)
    .every(word => haystack.includes(word) || (stripAccents(word) !== '' && plain.includes(stripAccents(word))));
}

const pictureKey = (audioId: string): string => `instagram:audio-picture:${audioId}`;
const failedPictureKey = (accountId: string, audioId: string): string => `instagram:audio-picture-failed:${accountId}:${audioId}`;

/** The search lists an original sound without any picture; its own lookup carries the creator's profile picture, which stands in for the cover. */
async function withCreatorPictures(account: AudioAccount, sounds: InstagramAudioDto[], deps: AudioDeps): Promise<InstagramAudioDto[]> {
  const missing: string[] = [];
  for (const sound of sounds.slice(0, PICTURE_LOOKUPS)) {
    if (sound.cover_url) continue;
    const [known, failed] = await Promise.all([redis.exists(pictureKey(sound.id)), redis.exists(failedPictureKey(account.id, sound.id))]);
    if (!known && !failed) missing.push(sound.id);
  }
  if (missing.length > 0) {
    const {client, baseUrl} = await graph(account, deps, 5000);
    await Promise.all(
      missing.map(async id => {
        const response = await client.get(`${baseUrl}/${encodeURIComponent(id)}`, {user_id: account.platformUserId}).catch((): null => null);
        if (response && !response.failed) await redis.set(pictureKey(id), String(response.get('profile_picture_url') ?? ''), 'EX', PICTURE_TTL);
        else await redis.set(failedPictureKey(account.id, id), '1', 'EX', FAILED_PICTURE_TTL);
      }),
    );
  }
  return Promise.all(
    sounds.map(async sound => {
      if (sound.cover_url) return sound;
      const picture = await redis.get(pictureKey(sound.id));
      return {...sound, cover_url: picture ? picture : null};
    }),
  );
}

/**
 * Audio an account connected through Facebook may attach to a Reel: music then original sounds (or one catalogue), trending or matching a search.
 * Each answer is kept for ten minutes per account, catalogue and query, one with a catalogue missing for a minute.
 */
export async function searchInstagramAudio(account: AudioAccount, query: string | null, type: AudioType | null, deps: AudioDeps = {}): Promise<InstagramAudioDto[]> {
  const search = trimmed(query ?? '');
  const key = `instagram:audio-search:${account.id}:${type ?? 'all'}:${createHash('md5').update(search.toLowerCase()).digest('hex')}`;
  const cached = await redis.get(key);
  if (cached) return JSON.parse(cached) as InstagramAudioDto[];

  await spendLookup(account.workspaceId);
  const types: readonly AudioType[] = type === null ? AUDIO_TYPES : [type];
  const {client, baseUrl} = await graph(account, deps, 8000);
  const results = await Promise.all(
    types.map(async audioType => {
      const params: Record<string, string> = {audio_type: audioType, user_id: account.platformUserId};
      if (search !== '') params.search_query = search;
      return [audioType, await client.get(`${baseUrl}/ig_audio`, params).catch((error: unknown): GraphConnectionError | GraphResponse => (error instanceof GraphConnectionError ? error : new GraphConnectionError('Instagram audio search failed.')))] as const;
    }),
  );
  const succeeded = new Map(results.filter((entry): entry is readonly [AudioType, GraphResponse] => entry[1] instanceof GraphResponse && !entry[1].failed));
  if (succeeded.size === 0) throw failure();

  const tracks = (audioType: AudioType): InstagramAudioDto[] => {
    const audio = succeeded.get(audioType)?.get('audio');
    return (Array.isArray(audio) ? audio : []).map(presentAudio).filter(track => track.id !== '');
  };
  const music = search === '' ? tracks('music') : tracks('music').filter(track => matches(track, search));
  const sounds = await withCreatorPictures(account, tracks('original_sound'), deps);
  const seen = new Set<string>();
  const found = [...music, ...sounds].filter(track => (seen.has(track.id) ? false : (seen.add(track.id), true)));

  await redis.set(key, JSON.stringify(found), 'EX', succeeded.size === types.length ? SEARCH_TTL : PARTIAL_SEARCH_TTL);
  return found;
}

/** One audio asset by its id, with fresh cover and preview links (the links Meta hands out expire, the id does not). Kept for an hour. */
export async function getInstagramAudio(account: AudioAccount, audioId: string, deps: AudioDeps = {}): Promise<InstagramAudioDto> {
  const key = `instagram:audio:${account.id}:${audioId}`;
  const cached = await redis.get(key);
  if (cached) return JSON.parse(cached) as InstagramAudioDto;
  await spendLookup(account.workspaceId);
  const {client, baseUrl} = await graph(account, deps, 8000);
  const response = await client.get(`${baseUrl}/${encodeURIComponent(audioId)}`, {user_id: account.platformUserId}).catch((): null => null);
  if (!response || response.failed) throw failure();
  const audio = presentAudio(response.json());
  await redis.set(key, JSON.stringify(audio), 'EX', AUDIO_TTL);
  return audio;
}
