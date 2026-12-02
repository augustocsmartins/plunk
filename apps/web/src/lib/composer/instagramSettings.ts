import {INSTAGRAM_MAX_COLLABORATORS} from '@plunk/shared';

/**
 * The pure rules behind the Instagram options of the composer (TryPost `InstagramSettings.vue`): collaborators, trial reel,
 * music and the AI label. The React component only draws them.
 */
export type Meta = Record<string, unknown>;

export interface InstagramAudio {
  id: string;
  title: string;
  artist: string | null;
  cover_url: string | null;
  duration_ms?: number | null;
  preview_url: string | null;
  audio_volume?: number | null;
  video_volume?: number | null;
}

export const MAX_COLLABORATORS = INSTAGRAM_MAX_COLLABORATORS;

/** The public profile page of an Instagram username. */
export const instagramProfileUrl = (username: string): string => `https://www.instagram.com/${encodeURIComponent(username)}/`;

export const collaboratorsOf = (meta: Meta): string[] => (Array.isArray(meta.collaborators) ? (meta.collaborators as string[]) : []);

/**
 * Adds the typed username (the leading @ dropped) unless it is empty, repeated (any case) or the limit is reached.
 * Adding a collaborator clears the trial reel, which Instagram refuses together. `added` tells the caller to show the notice.
 */
export function addCollaborator(meta: Meta, draft: string): {meta: Meta; added: boolean} {
  const username = draft.trim().replace(/^@+/, '');
  const current = collaboratorsOf(meta);
  if (username === '' || current.length >= MAX_COLLABORATORS || current.some(existing => existing.toLowerCase() === username.toLowerCase())) return {meta, added: false};
  return {meta: {...meta, collaborators: [...current, username], trial_graduation: null}, added: true};
}

export const removeCollaborator = (meta: Meta, username: string): Meta => ({...meta, collaborators: collaboratorsOf(meta).filter(existing => existing !== username)});

/** Enter, comma and space commit the typed collaborator. */
export const commitsCollaborator = (key: string): boolean => key === 'Enter' || key === ',' || key === ' ';

export const TRIAL_OPTIONS = [
  {value: '', label: 'Off'},
  {value: 'SS_PERFORMANCE', label: 'Auto'},
  {value: 'MANUAL', label: 'Manual'},
] as const;

export const TRIAL_HINTS: Record<string, string> = {
  SS_PERFORMANCE: "Your trial reel is shown to non-followers first. If it performs well, Instagram shares it with your followers automatically after 72 hours. If it doesn't, it won't be shared unless you share it yourself.",
  MANUAL: "Non-followers see it first. You share it with your followers when you're ready.",
};

export const trialGraduationOf = (meta: Meta): string => (typeof meta.trial_graduation === 'string' ? meta.trial_graduation : '');

/**
 * Picking a trial mode while it is off asks first whether trial reels exist on the account (`pending`); anything else
 * applies at once. Off stores null.
 */
export function selectTrial(meta: Meta, value: string): {meta: Meta} | {pending: string} {
  if (value !== '' && trialGraduationOf(meta) === '') return {pending: value};
  return {meta: {...meta, trial_graduation: value === '' ? null : value}};
}

export const shareToFeedOf = (meta: Meta): boolean => (typeof meta.share_to_feed === 'boolean' ? meta.share_to_feed : true);

export const audioOf = (meta: Meta): InstagramAudio | null => {
  const audio = meta.audio as InstagramAudio | null | undefined;
  return audio && typeof audio === 'object' ? audio : null;
};

/** The track as a reel stores it once picked. */
export const pickTrack = (track: InstagramAudio): Pick<InstagramAudio, 'id' | 'title' | 'artist' | 'cover_url' | 'preview_url'> => ({
  id: track.id,
  title: track.title,
  artist: track.artist,
  cover_url: track.cover_url,
  preview_url: track.preview_url,
});

export type VolumeKey = 'video_volume' | 'audio_volume';
export const VOLUME_CONTROLS: Array<{key: VolumeKey; label: string}> = [
  {key: 'video_volume', label: 'Video'},
  {key: 'audio_volume', label: 'Music'},
];
export const volumeOf = (audio: InstagramAudio | null, key: VolumeKey): number => audio?.[key] ?? 100;
export const withVolume = (meta: Meta, key: VolumeKey, volume: number): Meta => {
  const audio = audioOf(meta);
  return audio ? {...meta, audio: {...audio, [key]: volume}} : meta;
};

/** A saved track that lost its title, cover or preview link (they expire) is refreshed from Instagram once. */
export const isMissingTrackDetails = (audio: InstagramAudio | null): boolean => Boolean(audio?.id && (!audio.title || !audio.cover_url || !audio.preview_url));

/** The refreshed track's details fill the gaps of the saved one; a fresh cover and preview always win. */
export const mergeRefreshedAudio = (current: InstagramAudio, fresh: Partial<InstagramAudio>): InstagramAudio => ({
  ...current,
  title: current.title || fresh.title || '',
  artist: current.artist || fresh.artist || null,
  cover_url: fresh.cover_url || current.cover_url,
  preview_url: fresh.preview_url || current.preview_url,
});

export const formatDuration = (milliseconds: number): string => {
  const seconds = Math.round(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

export const trackDetails = (track: InstagramAudio): string => [track.duration_ms ? formatDuration(track.duration_ms) : null, track.artist].filter(Boolean).join(' · ');

/** The picked track as the reel preview names it: title and artist. */
export const soundtrackLabel = (audio: InstagramAudio | null | undefined): string | null => (audio?.id ? [audio.title, audio.artist].filter(Boolean).join(' · ') || null : null);

/** The meta key and test id of the AI label row of a post type (`ComposerNetworkSettings`). */
export const AI_GENERATED_ROWS: Record<string, {metaKey: string; testId: string}> = {
  instagram_feed: {metaKey: 'is_ai_generated', testId: 'instagram-ai-generated'},
  instagram_reel: {metaKey: 'is_ai_generated', testId: 'instagram-ai-generated'},
  instagram_story: {metaKey: 'is_ai_generated', testId: 'instagram-ai-generated'},
  tiktok_video: {metaKey: 'is_aigc', testId: 'tiktok-ai-generated'},
  youtube_short: {metaKey: 'is_ai_generated', testId: 'youtube-ai-generated'},
  youtube_video: {metaKey: 'is_ai_generated', testId: 'youtube-ai-generated'},
};

/** Collaborators and the options that go with them exist on feed posts and reels only. */
export const takesCollaborators = (contentType: string): boolean => contentType === 'instagram_reel' || contentType === 'instagram_feed';

/** The meta as the unsaved-changes guard compares it: a track keeps its id and volumes, not the details Instagram renews (title, artist, cover, preview). */
export function withoutRenewableAudio(meta: Meta): Meta {
  const audio = audioOf(meta);
  if (!audio) return meta;
  return {...meta, audio: {id: audio.id, audio_volume: audio.audio_volume ?? null, video_volume: audio.video_volume ?? null}};
}
