/**
 * Validation of a whole composition (shared text and media, one destination per channel), ported from TryPost's
 * `PostCompositionValidator`. Pure: the caller resolves the channels and stored media and passes them in, so the
 * same rules serve the web composer, the REST API and MCP.
 */
import {
  type ContentType,
  contentTypeForMedia,
  isCompatibleWith,
  isContentType,
  isContentTypeEnabled,
  isPoll,
  type SocialNetwork,
} from './post-content-types.js';
import {filled, isString} from './post-helpers.js';
import {inheritSharedAltText, type MediaItemInput, mediaViolation, validateHostedMediaItem} from './post-media-rules.js';
import {contentLimitViolations, contentMetaViolation, type MetaLogin, type PostMeta, type RuleViolation, threadReplyViolations, validateMeta} from './post-network-rules.js';
import {pollQuestionViolation} from './post-poll-rules.js';
import {scheduleViolations} from './post-status-rules.js';

export const COMPOSITION_STATUSES = ['draft', 'scheduled', 'publishing'] as const;
export type CompositionStatus = (typeof COMPOSITION_STATUSES)[number];

export interface ChannelInfo {
  id: string;
  network: SocialNetwork;
  metaLogin?: MetaLogin | null;
  hasPostingSchedule: boolean;
  /** Whether the channel's grant allows comments (Instagram first comment). */
  repliesEnabled?: boolean;
}

export interface CompositionDestination {
  social_account_id: string;
  content_type?: string | null;
  content?: string | null;
  meta?: PostMeta;
  media?: MediaItemInput[];
}

export interface Composition {
  status: string;
  content?: string | null;
  media?: MediaItemInput[];
  destinations: CompositionDestination[];
  scheduled_at?: string | null;
  queue?: string | null;
  queue_slot?: string | null;
  label_ids?: string[];
}

export interface ResolvedDestination {
  social_account_id: string;
  network: SocialNetwork;
  content_type: ContentType;
  content: string;
  meta: PostMeta;
  media: MediaItemInput[];
}

export interface CompositionResult {
  ok: boolean;
  errors: Array<RuleViolation>;
  destinations: ResolvedDestination[];
}

/**
 * `channels` maps channel id to its resolved info (only channels of the workspace; an unknown id is an error).
 * `now` is injected so schedule checks are deterministic.
 */
export function validateComposition(composition: Composition, channels: Map<string, ChannelInfo>, now: Date = new Date()): CompositionResult {
  const errors: RuleViolation[] = [];
  const add = (field: string, code: string, params?: RuleViolation['params']): void => void errors.push({field, code, params});

  if (!(COMPOSITION_STATUSES as readonly unknown[]).includes(composition.status)) add('status', 'validation.in');
  if (!Array.isArray(composition.destinations) || composition.destinations.length < 1) {
    add('destinations', 'validation.min.array', {min: 1});
    return {ok: false, errors, destinations: []};
  }
  for (const violation of scheduleViolations(composition as unknown as Record<string, unknown>, null, now)) add(violation.field, violation.code);

  const draft = composition.status === 'draft';
  const resolved: ResolvedDestination[] = [];
  const seen = new Set<string>();

  composition.destinations.forEach((destination, index) => {
    const key = `destinations.${index}`;
    const channel = channels.get(destination.social_account_id);

    // Destinations inherit the shared text and media unless they carry their own (an explicit empty value counts).
    const content = destination.content !== undefined ? (destination.content ?? '') : (composition.content ?? '');
    const sharedMedia = composition.media ?? [];
    const media = destination.media !== undefined ? inheritSharedAltText(destination.media, sharedMedia) : sharedMedia;
    const mediaKey = destination.media !== undefined ? `${key}.media` : 'media';
    const meta = destination.meta ?? {};

    if (seen.has(destination.social_account_id)) add(`${key}.social_account_id`, 'validation.distinct');
    seen.add(destination.social_account_id);
    if (channel === undefined) {
      add(`${key}.social_account_id`, 'validation.exists');
      return;
    }
    if (composition.queue && !channel.hasPostingSchedule) add(`${key}.social_account_id`, 'posts.errors.queue_requires_schedule');

    if (filled(destination.content_type) && !isContentType(destination.content_type)) {
      add(`${key}.content_type`, 'validation.in');
      return;
    }
    const contentType: ContentType = isContentType(destination.content_type) ? destination.content_type : contentTypeForMedia(channel.network, media);
    if (!isCompatibleWith(contentType, channel.network)) add(`${key}.content_type`, 'validation.in');

    media.forEach((item, i) => {
      for (const violation of validateHostedMediaItem(item, `${mediaKey}.${i}`)) add(violation.field, violation.code, violation.params);
    });
    for (const violation of validateMeta(channel.network, contentType, meta, !draft, channel.metaLogin ?? null)) add(`${key}.meta.${violation.field}`, violation.code, violation.params);

    const pollWithMedia = isPoll(contentType) && media.length > 0;
    if (pollWithMedia) add(mediaKey, 'posts.errors.media_not_accepted');

    resolved.push({social_account_id: destination.social_account_id, network: channel.network, content_type: contentType, content, meta, media});
    if (draft) return;

    // Scheduling or publishing: the network must be live, the text must fit and the media must be accepted.
    if (!isContentTypeEnabled(contentType)) add(`${key}.content_type`, 'posts.errors.network_not_supported');
    for (const violation of contentLimitViolations(channel.network, contentType, content, meta)) add(`${key}.${violation.field}`, violation.code, violation.params);
    for (const violation of threadReplyViolations(contentType, meta)) add(`${key}.meta.${violation.field}`, violation.code, violation.params);
    if (isPoll(contentType)) {
      const question = pollQuestionViolation(content);
      if (question) add(`${key}.${question.field}`, question.code);
    }
    const missingMeta = contentMetaViolation(channel.network, meta, content);
    if (missingMeta) add(`${key}.meta.${missingMeta.field}`, missingMeta.code);
    if (!isString(content) || (content.trim() === '' && media.length === 0)) add(`${key}.content`, 'posts.edit.compliance.requires_content_or_media');
    if (!pollWithMedia) {
      const violation = mediaViolation(contentType, media);
      if (violation) add(`${key}.content_type`, violation.code, violation.params);
    }
  });

  return {ok: errors.length === 0, errors, destinations: resolved};
}
