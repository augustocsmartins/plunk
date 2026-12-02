import {isTikTokPrivacyLevel, TIKTOK_PRIVACY_LEVELS, type TikTokPrivacyLevel} from '@plunk/shared';
import type {TikTokCreatorInfo} from '@plunk/types';

import {isVideo} from '../media/mediaType';
import type {MediaItem} from './types';

/**
 * The English wording of TikTok's posting screen (TryPost `lang/en/posts.php`, `posts.form.tiktok.*`). TikTok's app review reads these
 * words (UX guidelines 2a to 5b), so they are kept here as one list that a test holds to the wording the reviewer expects; the panel
 * translates each through `t()`.
 */
export const TIKTOK_STRINGS = {
  privacy_level: 'Visibility',
  privacy_placeholder: 'Select who can view this post',
  privacy_hint: 'The available options depend on your TikTok account settings.',
  private_disabled_branded: 'Branded content visibility cannot be set to private.',
  branded_cleared_private: 'Privacy was cleared because Branded Content cannot be private.',
  auto_add_music: 'Auto add music',
  auto_add_music_hint: 'This feature is available only for photos. It will add a default music that you can change later.',
  allow_comments: 'Allow comments',
  allow_duet: 'Allow Duet',
  allow_stitch: 'Allow Stitch',
  interaction_disabled_by_creator: 'Turned off in your TikTok account settings',
  max_duration_exceeded: 'Video is {duration} s long but this account can only post videos up to {max} s.',
  disclose: 'Disclose video content',
  disclose_hint: 'Turn on to disclose that this video promotes goods or services in exchange for something of value. Your video could promote yourself, a third party, or both.',
  promotional_organic_title: 'Your photo/video will be labeled as "Promotional content".',
  promotional_paid_title: 'Your photo/video will be labeled as "Paid partnership".',
  promotional_description: 'This cannot be changed once your video is posted.',
  compliance_incomplete: 'You need to indicate if your content promotes yourself, a third party, or both.',
  brand_organic: 'Your brand',
  brand_organic_hint: 'You are promoting yourself or your own brand. This video will be classified as Brand Organic.',
  brand_content: 'Branded content',
  brand_content_hint: 'You are promoting another brand or a third party. This video will be classified as Branded Content.',
  compliance_agree: "By posting, you agree to TikTok's",
  compliance_music_usage: 'Music Usage Confirmation',
  compliance_and: 'and',
  compliance_branded_policy: 'Branded Content Policy',
  processing_hint: 'After publishing, it may take a few minutes for the content to process and appear on your TikTok profile.',
} as const;

export const TIKTOK_PRIVACY_LABELS: Record<TikTokPrivacyLevel, string> = {
  PUBLIC_TO_EVERYONE: 'Public to everyone',
  MUTUAL_FOLLOW_FRIENDS: 'Mutual follow friends',
  FOLLOWER_OF_CREATOR: 'Followers',
  SELF_ONLY: 'Only me',
};

type Meta = Record<string, unknown>;

/**
 * The visibility choices: the creator's own when TikTok gave them (among the four it knows), else all four. Every one is listed;
 * "Only me" is shown but disabled while Branded content is on (TikTok UX guideline 3b: show the rule, do not hide it).
 */
export function tiktokPrivacyOptions(creatorInfo: TikTokCreatorInfo | null): TikTokPrivacyLevel[] {
  const fromCreator = (creatorInfo?.privacy_level_options ?? []).filter(isTikTokPrivacyLevel);
  return fromCreator.length > 0 ? fromCreator : [...TIKTOK_PRIVACY_LEVELS];
}

export const isSelfOnlyDisabled = (option: string, meta: Meta): boolean => option === 'SELF_ONLY' && meta.brand_content_toggle === true;

/** The seconds of the card's video, rounded up (`videoDurationSec` of TryPost's `ComposerNetworkSettings`); null when there is none. */
export function videoDurationSec(media: readonly MediaItem[] | undefined): number | null {
  const duration = (media ?? []).find(item => isVideo(item))?.meta?.duration ?? 0;
  return Math.ceil(duration) || null;
}

/** Whether the video is longer than the creator may post. */
export const exceedsMaxDuration = (duration: number | null, creatorInfo: TikTokCreatorInfo | null): boolean => {
  const max = creatorInfo?.max_video_post_duration_sec ?? null;
  return max !== null && duration !== null && duration > max;
};

/** The interactions the creator turned off in TikTok are forced off in the post, so a disallowed value is never submitted. */
export function disabledInteractionsPatch(creatorInfo: TikTokCreatorInfo | null, meta: Meta): Meta {
  const patch: Meta = {};
  if (creatorInfo?.comment_disabled === true && meta.allow_comments === true) patch.allow_comments = false;
  if (creatorInfo?.duet_disabled === true && meta.allow_duet === true) patch.allow_duet = false;
  if (creatorInfo?.stitch_disabled === true && meta.allow_stitch === true) patch.allow_stitch = false;
  return patch;
}

/** Turning disclosure off clears its two choices (TikTok guideline 4: no label is left behind). */
export const discloseChange = (value: boolean): Meta => (value ? {disclose: true} : {disclose: false, brand_organic_toggle: false, brand_content_toggle: false});

/** Flipping Branded content on while the post is private clears the privacy, so the creator picks again; `cleared` tells the caller to say why. */
export function brandedChange(value: boolean, meta: Meta): {patch: Meta; cleared: boolean} {
  const cleared = value && meta.privacy_level === 'SELF_ONLY';
  return {patch: {brand_content_toggle: value, ...(cleared ? {privacy_level: null} : {})}, cleared};
}

/** "Paid partnership" for branded content (with or without organic), otherwise "Promotional content". */
export const promotionalTitle = (meta: Meta): string => (meta.brand_content_toggle === true ? TIKTOK_STRINGS.promotional_paid_title : TIKTOK_STRINGS.promotional_organic_title);

export const hasBrandToggle = (meta: Meta): boolean => meta.brand_organic_toggle === true || meta.brand_content_toggle === true;
