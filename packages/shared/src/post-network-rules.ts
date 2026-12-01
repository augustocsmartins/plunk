/**
 * Per-network post rules, ported from TryPost's `PostPlatformMetaRules`, `Platform` limits and the
 * `ContentFitsPlatformLimits` rule. Stage 4 implements Instagram's settings in full; other networks get their
 * limits and required meta now and their settings in stage 5, through the same `validateMeta` entry point.
 *
 * Errors are `{field, code}` pairs where `code` is the TryPost translation key, so both locales reuse its texts.
 */
import {
  type ContentType,
  contentTypeNetwork,
  isCaptionless,
  maxContentLength,
  maxThreadReplies,
  maxHashtags,
  requiredMetaKeys,
  type SocialNetwork,
} from './post-content-types.js';
import {countHashtags, displayLength, filled, isString, plainText} from './post-helpers.js';

export type MetaLogin = 'INSTAGRAM' | 'FACEBOOK';

export interface RuleViolation {
  field: string;
  code: string;
  params?: Record<string, string | number>;
}

export const INSTAGRAM_MAX_COLLABORATORS = 3;
/** An Instagram username, with or without its leading @. */
export const INSTAGRAM_USERNAME_PATTERN = /^@?[A-Za-z0-9._]{1,30}$/;
export const TRIAL_GRADUATIONS = ['MANUAL', 'SS_PERFORMANCE'] as const;
export const INSTAGRAM_AUDIO_FIELDS = ['id', 'title', 'artist', 'cover_url', 'preview_url', 'audio_volume', 'video_volume'] as const;
/** The first comment (and Threads replies) live in `meta.thread_replies`. */
export const INSTAGRAM_FIRST_COMMENT_MAX_LENGTH = 2200;

export type PostMeta = Record<string, unknown>;

/** Meta keys that have a rule; anything else sent with a post is dropped (`PostPlatformMetaRules::onlyKnown`). */
export const KNOWN_META_KEYS = ['is_ai_generated', 'share_to_feed', 'collaborators', 'trial_graduation', 'audio', 'thread_replies'] as const;

export function onlyKnownMeta(meta: PostMeta): PostMeta {
  return Object.fromEntries(Object.entries(meta).filter(([key]) => (KNOWN_META_KEYS as readonly string[]).includes(key)));
}

/** Usernames as the API takes them: without the @, each once (case-insensitive). */
export function instagramCollaborators(collaborators: unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of collaborators) {
    const username = String(raw ?? '').trim().replace(/^@+/, '');
    if (username === '' || seen.has(username.toLowerCase())) continue;
    seen.add(username.toLowerCase());
    result.push(username);
  }
  return result;
}

/** What a stored Instagram meta keeps: normalised collaborators and only the known music fields. */
export function sanitizeMeta(meta: PostMeta): PostMeta {
  const clean: PostMeta = {...onlyKnownMeta(meta)};
  if (Array.isArray(clean.collaborators)) clean.collaborators = instagramCollaborators(clean.collaborators);
  const audio = clean.audio;
  if (audio !== null && typeof audio === 'object' && !Array.isArray(audio)) {
    clean.audio = Object.fromEntries(Object.entries(audio as PostMeta).filter(([key]) => (INSTAGRAM_AUDIO_FIELDS as readonly string[]).includes(key)));
  }
  return clean;
}

const isUrl = (value: unknown, max: number): boolean => {
  if (!isString(value) || value.length > max) return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

const isIntegerBetween = (value: unknown, min: number, max: number): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** Shape rules for Instagram's settings; they hold for drafts too. */
export function validateInstagramMeta(meta: PostMeta): RuleViolation[] {
  const errors: RuleViolation[] = [];
  if ('is_ai_generated' in meta && typeof meta.is_ai_generated !== 'boolean') errors.push({field: 'is_ai_generated', code: 'validation.boolean'});
  if ('share_to_feed' in meta && typeof meta.share_to_feed !== 'boolean') errors.push({field: 'share_to_feed', code: 'validation.boolean'});

  const collaborators = meta.collaborators;
  if (collaborators !== undefined && collaborators !== null) {
    if (!Array.isArray(collaborators)) {
      errors.push({field: 'collaborators', code: 'validation.array'});
    } else if (collaborators.length > INSTAGRAM_MAX_COLLABORATORS) {
      errors.push({field: 'collaborators', code: 'posts.form.instagram.collaborators.max', params: {max: INSTAGRAM_MAX_COLLABORATORS}});
    } else if (collaborators.some(name => !isString(name) || !INSTAGRAM_USERNAME_PATTERN.test(name))) {
      errors.push({field: 'collaborators', code: 'posts.form.instagram.collaborators.invalid'});
    }
  }

  const trial = meta.trial_graduation;
  if (trial !== undefined && trial !== null && !(TRIAL_GRADUATIONS as readonly unknown[]).includes(trial)) {
    errors.push({field: 'trial_graduation', code: 'validation.in'});
  }

  const audio = meta.audio;
  if (audio !== undefined && audio !== null) {
    if (typeof audio !== 'object' || Array.isArray(audio)) {
      errors.push({field: 'audio', code: 'validation.array'});
    } else {
      const a = audio as PostMeta;
      if (a.id !== undefined && a.id !== null && !(isString(a.id) && a.id.length <= 64 && /^[0-9]+$/.test(a.id))) errors.push({field: 'audio.id', code: 'validation.regex'});
      for (const key of ['title', 'artist'] as const) {
        if (a[key] !== undefined && a[key] !== null && !(isString(a[key]) && (a[key] as string).length <= 255)) errors.push({field: `audio.${key}`, code: 'validation.max.string'});
      }
      if (a.cover_url != null && !isUrl(a.cover_url, 2048)) errors.push({field: 'audio.cover_url', code: 'validation.url'});
      if (a.preview_url != null && !isUrl(a.preview_url, 4096)) errors.push({field: 'audio.preview_url', code: 'validation.url'});
      for (const key of ['audio_volume', 'video_volume'] as const) {
        if (a[key] != null && !isIntegerBetween(a[key], 0, 100)) errors.push({field: `audio.${key}`, code: 'validation.between.numeric'});
      }
    }
  }
  return errors;
}

/**
 * Meta rules that only bind when a post is scheduled or published. Music and trial reels exist only on reels;
 * music needs the Instagram account connected through Facebook, and a trial reel refuses collaborators.
 */
export function requiredMetaViolation(network: SocialNetwork, metaLogin: MetaLogin | null, meta: PostMeta, type: ContentType): RuleViolation | null {
  if (contentTypeNetwork(type) !== network) return null;
  if (type === 'instagram_reel') {
    const audio = meta.audio as PostMeta | undefined | null;
    if (network === 'INSTAGRAM' && metaLogin !== 'FACEBOOK' && filled(audio?.id)) return {field: 'audio', code: 'posts.form.instagram.music.requires_facebook'};
    if (filled(audio) && !filled(audio?.id)) return {field: 'audio.id', code: 'validation.required', params: {attribute: 'audio id'}};
    if (filled(meta.trial_graduation) && filled(meta.collaborators)) return {field: 'trial_graduation', code: 'posts.form.instagram.trial_reel.no_collaborators'};
    return null;
  }
  for (const key of requiredMetaKeys(network)) {
    if (!filled(meta[key])) return {field: key, code: 'posts.errors.required_meta', params: {attribute: key}};
  }
  return null;
}

/** Entry point per network; stage 5 registers the other networks here. */
export function validateMeta(network: SocialNetwork, type: ContentType, meta: PostMeta, publishing: boolean, metaLogin: MetaLogin | null = null): RuleViolation[] {
  const errors: RuleViolation[] = [];
  if (network === 'INSTAGRAM') errors.push(...validateInstagramMeta(meta));
  if (publishing && errors.length === 0) {
    const violation = requiredMetaViolation(network, metaLogin, meta, type);
    if (violation) errors.push(violation);
  }
  return errors;
}

/** Characters a network counts besides the text itself (stage 5 adds Mastodon's content warning; Instagram counts none). */
export function reservedLength(_network: SocialNetwork, _meta: PostMeta | null | undefined): number {
  return 0;
}

export function hashtagOverflow(network: SocialNetwork, content: string): number {
  const limit = maxHashtags(network);
  return limit === null ? 0 : Math.max(0, countHashtags(content) - limit);
}

/** Characters beyond the network's limit (0 when it fits). */
export function overflowFor(network: SocialNetwork, text: string, reserved = 0): number {
  return Math.max(0, displayLength(text) + reserved - maxContentLength(network));
}

/**
 * Caption limits a scheduled or published post must respect. A story publishes no text, so it skips both checks;
 * a draft is never checked (callers do not call this for drafts).
 */
export function contentLimitViolations(network: SocialNetwork, type: ContentType, content: string, meta: PostMeta | null = null): RuleViolation[] {
  if (isCaptionless(type)) return [];
  const errors: RuleViolation[] = [];
  const over = overflowFor(network, content, reservedLength(network, meta));
  if (over > 0) errors.push({field: 'content', code: 'posts.errors.content_too_long', params: {max: maxContentLength(network), over}});
  const tags = hashtagOverflow(network, content);
  if (tags > 0) errors.push({field: 'content', code: 'posts.errors.too_many_hashtags', params: {max: maxHashtags(network) ?? 0, over: tags}});
  return errors;
}

/** One reply of `meta.thread_replies` as TryPost's `ThreadReplies::reply` reads it: a bare string is a text-only reply. */
export interface ThreadReply {
  text: string;
  media: unknown[];
}

export function threadRepliesOf(meta: PostMeta | null | undefined): ThreadReply[] {
  const replies = meta?.thread_replies;
  if (!Array.isArray(replies)) return [];
  return replies.map((reply): ThreadReply => {
    if (isString(reply)) return {text: reply, media: []};
    const record = reply !== null && typeof reply === 'object' ? (reply as PostMeta) : {};
    return {text: isString(record.text) ? record.text : '', media: Array.isArray(record.media) ? record.media.filter(item => item !== null && typeof item === 'object' && !Array.isArray(item)) : []};
  });
}

/**
 * What a scheduled or published Instagram post may carry as its first comment (TryPost `ThreadReplies::violation` with
 * the Instagram comment type): never on a story, one comment at most, text only, within 2,200 characters. `repliesEnabled`
 * is false when the channel lacks the comment grant, which the API reports after these format rules.
 */
export function threadReplyViolations(type: ContentType, meta: PostMeta | null | undefined): RuleViolation[] {
  const replies = threadRepliesOf(meta);
  if (replies.length === 0) return [];
  if (type === 'instagram_story') return [{field: 'thread_replies', code: 'posts.form.thread.instagram_story'}];
  const max = maxThreadReplies(type);
  if (max === 0) return [{field: 'thread_replies', code: 'posts.form.thread.unsupported'}];
  if (replies.length > max) return [{field: 'thread_replies', code: 'posts.form.thread.too_many', params: {max}}];
  const limit = maxContentLength('INSTAGRAM');
  for (const [index, reply] of replies.entries()) {
    const field = `thread_replies.${index}`;
    if (reply.media.length > 0) return [{field: `${field}.media`, code: 'posts.form.warnings.max_files_exceeded', params: {max: 0, current: reply.media.length}}];
    const text = plainText(reply.text);
    if (text.replace(/[\p{Z}\p{Cc}\p{Cf}\s]/gu, '') === '') return [{field, code: 'posts.form.thread.comment_empty'}];
    const over = displayLength(text) - limit;
    if (over > 0) return [{field, code: 'posts.form.thread.comment_too_long', params: {limit, over}}];
  }
  return [];
}
