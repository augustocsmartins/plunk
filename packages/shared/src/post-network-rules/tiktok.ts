import {booleanViolations, isNull} from './shared.js';
import {type NetworkRules, type PostMeta, type RuleViolation} from './types.js';

export const TIKTOK_PRIVACY_LEVELS = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'] as const;

export type TikTokPrivacyLevel = (typeof TIKTOK_PRIVACY_LEVELS)[number];

/** The pages TikTok's UX guidelines require the posting screen to link to (constants of the Platform, not settings of an install). */
export const TIKTOK_MUSIC_USAGE_URL = 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en';
export const TIKTOK_BRANDED_CONTENT_POLICY_URL = 'https://www.tiktok.com/legal/page/global/bc-policy/en';

export const isTikTokPrivacyLevel = (value: unknown): value is TikTokPrivacyLevel => (TIKTOK_PRIVACY_LEVELS as readonly unknown[]).includes(value);

const FLAGS = ['auto_add_music', 'allow_comments', 'allow_duet', 'allow_stitch', 'is_aigc', 'disclose', 'brand_content_toggle', 'brand_organic_toggle'] as const;

/** TikTok's settings (TryPost `PostPlatformMetaRules`): the privacy level, which has no default, and the interaction and disclosure flags. */
export const tiktokRules: NetworkRules = {
  knownKeys: ['privacy_level', ...FLAGS],
  validate(meta: PostMeta): RuleViolation[] {
    const errors: RuleViolation[] = [];
    const level = meta.privacy_level;
    if (!isNull(level) && !(TIKTOK_PRIVACY_LEVELS as readonly unknown[]).includes(level)) errors.push({field: 'privacy_level', code: 'validation.in'});
    return [...errors, ...booleanViolations(meta, FLAGS)];
  },
  required(meta: PostMeta): RuleViolation | null {
    const level = meta.privacy_level;
    if (!(TIKTOK_PRIVACY_LEVELS as readonly unknown[]).includes(level)) return {field: 'privacy_level', code: 'posts.form.tiktok.privacy_required'};
    if (level === 'SELF_ONLY' && Boolean(meta.brand_content_toggle)) {
      return {field: 'privacy_level', code: 'posts.form.tiktok.privacy.private_disabled_branded'};
    }
    return null;
  },
};
