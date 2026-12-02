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
  maxMediaCount,
  maxHashtags,
  type SocialNetwork,
} from './post-content-types.js';
import {countHashtags, displayLength, filled, isBlankText, isString, plainText} from './post-helpers.js';
import {facebookRules} from './post-network-rules/facebook.js';
import {pinterestRules} from './post-network-rules/pinterest.js';
import {isHttpUrl} from './post-network-rules/shared.js';
import {telegramRules} from './post-network-rules/telegram.js';
import {threadsPollOf, threadsRules, threadsTopicTag} from './post-network-rules/threads.js';
import {tiktokRules} from './post-network-rules/tiktok.js';
import type {NetworkRules, PostMeta, RuleViolation} from './post-network-rules/types.js';
import {youtubeMissingTitleViolation, youtubeRules} from './post-network-rules/youtube.js';
import {pollFirstViolation, pollFormatErrors} from './post-poll-rules.js';
import {displayTextFor} from './post-sanitizer.js';

export type {NetworkRules, PostMeta, RuleViolation};
export {youtubeCategoryId, youtubeTitle} from './post-network-rules/youtube.js';

export type MetaLogin = 'INSTAGRAM' | 'FACEBOOK';

export const INSTAGRAM_MAX_COLLABORATORS = 3;
/** An Instagram username, with or without its leading @. */
export const INSTAGRAM_USERNAME_PATTERN = /^@?[A-Za-z0-9._]{1,30}$/;
export const TRIAL_GRADUATIONS = ['MANUAL', 'SS_PERFORMANCE'] as const;
export const INSTAGRAM_AUDIO_FIELDS = ['id', 'title', 'artist', 'cover_url', 'preview_url', 'audio_volume', 'video_volume'] as const;
/** The first comment (and Threads replies) live in `meta.thread_replies`. */
export const INSTAGRAM_FIRST_COMMENT_MAX_LENGTH = 2200;

const INSTAGRAM_KEYS = ['is_ai_generated', 'share_to_feed', 'collaborators', 'trial_graduation', 'audio'] as const;
/** The replies of a thread (Threads) or the first comment (Instagram): the one key two networks share. */
const REPLY_KEY = 'thread_replies';

const instagramRules: NetworkRules = {
  knownKeys: INSTAGRAM_KEYS,
  validate: meta => validateInstagramMeta(meta),
  required: (meta, type) => instagramRequiredViolation(null, meta, type),
};

/** Each network's settings module (stage 5: one file per network under `post-network-rules/`). */
const RULES: Record<SocialNetwork, NetworkRules> = {
  INSTAGRAM: instagramRules,
  FACEBOOK: facebookRules,
  THREADS: threadsRules,
  TIKTOK: tiktokRules,
  YOUTUBE: youtubeRules,
  PINTEREST: pinterestRules,
  TELEGRAM: telegramRules,
};

/** Meta keys that have a rule, per network; anything else sent with a post is dropped (`PostPlatformMetaRules::onlyKnown`). */
export function knownMetaKeysFor(network: SocialNetwork): readonly string[] {
  const keys = network === 'INSTAGRAM' ? INSTAGRAM_KEYS : [];
  const own = network === 'INSTAGRAM' ? [] : RULES[network].knownKeys;
  const replies = network === 'INSTAGRAM' || network === 'THREADS' ? [REPLY_KEY] : [];
  return [...keys, ...own, ...replies];
}

const NETWORKS: readonly SocialNetwork[] = ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'];

/** Every key that has a rule on some network (TryPost's `rules()` is not per network, and `onlyKnown` reads all of it). */
export const KNOWN_META_KEYS: readonly string[] = [...new Set(NETWORKS.flatMap(network => knownMetaKeysFor(network)))];

/** The meta without any key that has no rule; with a network, only the keys that network owns. */
export function onlyKnownMeta(meta: PostMeta, network?: SocialNetwork): PostMeta {
  const known = network === undefined ? KNOWN_META_KEYS : knownMetaKeysFor(network);
  return Object.fromEntries(Object.entries(meta).filter(([key]) => known.includes(key)));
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

/** What a stored meta keeps: normalised collaborators, the known music fields, a string category id, a topic without its # and a normalised poll. */
export function sanitizeMeta(meta: PostMeta): PostMeta {
  const clean: PostMeta = {...onlyKnownMeta(meta)};
  if (typeof clean.category_id === 'number') clean.category_id = String(clean.category_id);
  if (isString(clean.topic_tag)) clean.topic_tag = threadsTopicTag(clean.topic_tag);
  // Threads is the one network with polls, and a Threads poll is its choices only (no length, no switches).
  if (clean.poll !== null && typeof clean.poll === 'object' && !Array.isArray(clean.poll)) clean.poll = threadsPollOf(clean.poll as PostMeta);
  if (Array.isArray(clean.collaborators)) clean.collaborators = instagramCollaborators(clean.collaborators);
  const audio = clean.audio;
  if (audio !== null && typeof audio === 'object' && !Array.isArray(audio)) {
    clean.audio = Object.fromEntries(Object.entries(audio as PostMeta).filter(([key]) => (INSTAGRAM_AUDIO_FIELDS as readonly string[]).includes(key)));
  }
  return clean;
}

const isUrl = isHttpUrl;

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
 * Instagram's reel rules, which bind only when a post is scheduled or published: music and trial reels exist only on reels,
 * music needs the Instagram account connected through Facebook, and a trial reel refuses collaborators.
 */
function instagramRequiredViolation(metaLogin: MetaLogin | null, meta: PostMeta, type: ContentType): RuleViolation | null {
  if (type !== 'instagram_reel') return null;
  const audio = meta.audio as PostMeta | undefined | null;
  if (metaLogin !== 'FACEBOOK' && filled(audio?.id)) return {field: 'audio', code: 'posts.form.instagram.music.requires_facebook'};
  if (filled(audio) && !filled(audio?.id)) return {field: 'audio.id', code: 'validation.required', params: {attribute: 'audio id'}};
  if (filled(meta.trial_graduation) && filled(meta.collaborators)) return {field: 'trial_graduation', code: 'posts.form.instagram.trial_reel.no_collaborators'};
  return null;
}

/**
 * What a network needs before a post is scheduled or published (TryPost `requiredMetaViolation`): Instagram's reel rules, TikTok's
 * privacy, Pinterest's board, YouTube's description and title format, a Threads poll's choices. Null when nothing is missing.
 */
export function requiredMetaViolation(network: SocialNetwork, metaLogin: MetaLogin | null, meta: PostMeta, type: ContentType): RuleViolation | null {
  if (contentTypeNetwork(type) !== network) return null;
  if (network === 'INSTAGRAM') return instagramRequiredViolation(metaLogin, meta, type);
  return RULES[network].required(meta, type);
}

/**
 * Required meta the post text can stand in for, so it is only missing once the text is known: a YouTube title falls back to the
 * first line of the text (`PostPlatformMetaRules::contentMetaViolation`).
 */
export function contentMetaViolation(network: SocialNetwork, meta: PostMeta, content: string): RuleViolation | null {
  return network === 'YOUTUBE' ? youtubeMissingTitleViolation(meta, content) : null;
}

/** Entry point per network: the shape rules hold for drafts, what a network requires only when the post is scheduled or published. */
export function validateMeta(network: SocialNetwork, type: ContentType, meta: PostMeta, publishing: boolean, metaLogin: MetaLogin | null = null): RuleViolation[] {
  const errors: RuleViolation[] = [...RULES[network].validate(meta, type)];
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
  return limit === null ? 0 : Math.max(0, countHashtags(plainText(content)) - limit);
}

/** Characters beyond the network's limit (0 when it fits). */
export function overflowFor(network: SocialNetwork, text: string, reserved = 0): number {
  return Math.max(0, displayLength(displayTextFor(text, network)) + reserved - maxContentLength(network));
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

/** One reply of `meta.thread_replies` as TryPost's `ThreadReplies::reply` reads it: a bare string is a text-only reply; a reply may carry a poll. */
export interface ThreadReply {
  text: string;
  media: unknown[];
  poll?: PostMeta;
}

export function threadRepliesOf(meta: PostMeta | null | undefined): ThreadReply[] {
  const replies = meta?.thread_replies;
  if (!Array.isArray(replies)) return [];
  return replies.map((reply): ThreadReply => {
    if (isString(reply)) return {text: reply, media: []};
    const record = reply !== null && typeof reply === 'object' ? (reply as PostMeta) : {};
    const normalized: ThreadReply = {
      text: isString(record.text) ? record.text : '',
      media: Array.isArray(record.media) ? record.media.filter(item => item !== null && typeof item === 'object' && !Array.isArray(item)) : [],
    };
    if (filled(record.poll) && typeof record.poll === 'object' && !Array.isArray(record.poll)) normalized.poll = threadsPollOf(record.poll as PostMeta);
    return normalized;
  });
}

/** Why a post type takes no replies at all: the Instagram story and the Threads ghost post say so, any other says the network has none. */
const noRepliesCode = (type: ContentType): string => (type === 'instagram_story' ? 'posts.form.thread.instagram_story' : type === 'threads_ghost_post' ? 'posts.form.thread.ghost_post' : 'posts.form.thread.unsupported');

/** The Threads replies (`ThreadReplies::replyViolation`): text within the limit, media within the count, or a poll with its question. */
function threadsReplyViolation(reply: ThreadReply, index: number, network: SocialNetwork): RuleViolation | null {
  const field = `thread_replies.${index}`;
  const limit = maxContentLength(network);
  const lengthViolation = (): RuleViolation | null => {
    const over = displayLength(displayTextFor(reply.text, network)) - limit;
    return over > 0 ? {field, code: 'posts.form.thread.reply_too_long', params: {limit, over}} : null;
  };
  if (reply.poll !== undefined) {
    const question = displayTextFor(reply.text, network);
    if (question.replace(/[\p{Z}\p{Cc}\p{Cf}\s]/gu, '') === '') return {field, code: 'posts.form.poll.question_required'};
    const length = lengthViolation();
    if (length) return length;
    const first = pollFirstViolation({poll: reply.poll});
    return first ? {...first, field: `${field}.${first.field}`} : null;
  }
  if (isBlankText(displayTextFor(reply.text, network))) return reply.media.length > 0 ? null : {field, code: 'posts.form.thread.reply_empty'};
  return lengthViolation();
}

/**
 * What a scheduled or published post may carry as replies (TryPost `ThreadReplies::violation`). Instagram: one text-only first
 * comment of at most 2,200 characters, never on a story. Threads: up to 24 replies, each text, media (up to 10) or a poll, never under
 * a ghost post. Any other network takes none. `repliesEnabled` is false when the channel lacks the replies grant, which the API
 * reports after these format rules.
 */
export function threadReplyViolations(type: ContentType, meta: PostMeta | null | undefined): RuleViolation[] {
  const replies = threadRepliesOf(meta);
  if (replies.length === 0) return [];
  const network = contentTypeNetwork(type);
  const max = maxThreadReplies(type);
  if (max === 0) return [{field: 'thread_replies', code: noRepliesCode(type)}];
  if (replies.length > max) return [{field: 'thread_replies', code: 'posts.form.thread.too_many', params: {max}}];

  if (network === 'INSTAGRAM') {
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

  const maxMedia = maxMediaCount('threads_post');
  for (const [index, reply] of replies.entries()) {
    const violation = threadsReplyViolation(reply, index, network);
    if (violation) return [violation];
    if (reply.poll === undefined && reply.media.length > maxMedia) {
      return [{field: `thread_replies.${index}.media`, code: 'posts.form.warnings.max_files_exceeded', params: {max: maxMedia, current: reply.media.length}}];
    }
  }
  return [];
}
