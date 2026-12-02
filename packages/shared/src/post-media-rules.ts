/**
 * Post media validation, ported from TryPost's `PostMediaRules` and `ContentTypeCompatibleWithMedia`.
 * Pure: the caller resolves the stored rows (size, type, dimensions) and hands them in.
 */
import {
  acceptsGif,
  acceptsMov,
  aspectRatioBounds,
  contentTypeLabel,
  contentTypeNetwork,
  platformLabel,
  autoFitsImage,
  type ContentType,
  isComment,
  isPoll,
  type MediaKind,
  MEDIA_ALLOWED_MIME_TYPES,
  MEDIA_EXTENSIONS,
  maxDocumentBytes,
  maxImageBytes,
  maxMediaCount,
  maxVideoBytes,
  maxVideoDurationSec,
  minMediaCount,
  requiresMedia,
  supportsDocument,
  supportsImage,
  supportsMixedMedia,
  supportsVideo,
} from './post-content-types.js';
import {filled, isString} from './post-helpers.js';
import type {RuleViolation} from './post-network-rules.js';

/** Maximum stored length for a media item's alt text; publishers truncate to each network's own cap. */
export const ALT_TEXT_MAX_LENGTH = 2000;
/** Instagram accepts at most 20 people tagged on one image. */
export const USER_TAGS_MAX = 20;
/** Longest reference (upload token, URL or id) a video cover may give. */
export const COVER_REFERENCE_MAX_LENGTH = 2048;
/** Instagram usernames: letters, numbers, periods and underscores, up to 30. */
export const USERNAME_PATTERN = /^[A-Za-z0-9._]{1,30}$/;
export const COVER_SOURCES = ['frame', 'image'] as const;
export const MEDIA_SOURCES = ['ai', 'unsplash', 'giphy', 'google_drive', 'google_photos', 'canva'] as const;

export interface MediaItemInput {
  id?: string | null;
  path?: string | null;
  url?: string | null;
  type?: string | null;
  mime_type?: string | null;
  original_filename?: string | null;
  size?: number | null;
  upload_token?: string | null;
  meta?: Record<string, unknown> | null;
  [key: string]: unknown;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => isString(value) && UUID.test(value);

/** The kind a file belongs to, from its MIME type or (when absent) its extension. */
export function classifyMedia(mimeType?: string | null, path?: string | null): MediaKind | null {
  const mime = (mimeType ?? '').trim().toLowerCase();
  if (mime !== '') {
    if (mime === 'application/pdf') return 'document';
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    return null;
  }
  const extension = (path ?? '').split('?')[0]!.split('.').pop()?.toLowerCase() ?? '';
  return (['image', 'video', 'document'] as const).find(kind => MEDIA_EXTENSIONS[kind].includes(extension)) ?? null;
}

export const isGif = (mimeType?: string | null): boolean => (mimeType ?? '').trim().toLowerCase() === 'image/gif';
export const isMov = (mimeType?: string | null): boolean => (mimeType ?? '').trim().toLowerCase() === 'video/quicktime';

/** True when the MIME type is one the library stores. */
export function isAllowedMimeType(mimeType: string): boolean {
  const mime = mimeType.trim().toLowerCase();
  return (['image', 'video', 'document'] as const).some(kind => MEDIA_ALLOWED_MIME_TYPES[kind].includes(mime));
}

const kindOf = (item: MediaItemInput): MediaKind | null =>
  (['image', 'video', 'document'] as const).find(kind => kind === item.type) ?? classifyMedia(item.mime_type, item.path);

/** Alt text, people tags, video cover offset and cover reference, as `PostMediaRules::metaRules()` checks them. */
export function validateMediaMeta(meta: Record<string, unknown> | null | undefined, prefix = 'meta'): RuleViolation[] {
  if (meta === null || meta === undefined) return [];
  const errors: RuleViolation[] = [];
  const add = (field: string, code: string, params?: RuleViolation['params']): void => void errors.push({field: `${prefix}.${field}`, code, params});

  const alt = meta.alt_text;
  if (alt !== undefined && alt !== null) {
    if (!isString(alt)) add('alt_text', 'validation.string');
    else if (Array.from(alt).length > ALT_TEXT_MAX_LENGTH) add('alt_text', 'validation.max.string', {max: ALT_TEXT_MAX_LENGTH});
  }

  const tags = meta.user_tags;
  if (tags !== undefined && tags !== null) {
    if (!Array.isArray(tags)) add('user_tags', 'validation.list');
    else if (tags.length > USER_TAGS_MAX) add('user_tags', 'validation.max.array', {max: USER_TAGS_MAX});
    else {
      for (const tag of tags as Array<Record<string, unknown> | null>) {
        const username = tag?.username;
        const x = Number(tag?.x);
        const y = Number(tag?.y);
        if (!isString(username) || !USERNAME_PATTERN.test(username.replace(/^@+/, ''))) {
          add('user_tags', 'validation.regex');
          break;
        }
        if (tag?.x === undefined || tag?.y === undefined || tag.x === null || tag.y === null || Number.isNaN(x) || Number.isNaN(y) || x < 0 || x > 1 || y < 0 || y > 1) {
          add('user_tags', 'validation.between.numeric', {min: 0, max: 1});
          break;
        }
      }
    }
  }

  const offset = meta.cover_offset_ms;
  if (offset !== undefined && offset !== null) {
    if (typeof offset === 'boolean' || !Number.isInteger(Number(offset)) || (isString(offset) && offset.trim() === '')) add('cover_offset_ms', 'validation.integer');
    else if (Number(offset) < 0) add('cover_offset_ms', 'posts.errors.cover_offset_min');
    else if (typeof meta.duration === 'number' || (isString(meta.duration) && meta.duration.trim() !== '' && !Number.isNaN(Number(meta.duration)))) {
      const max = Math.round(Number(meta.duration) * 1000);
      if (Number(offset) > max) add('cover_offset_ms', 'posts.errors.cover_offset_max', {max});
    }
  }

  const cover = meta.cover;
  if (filled(cover)) {
    const references = isRecord(cover)
      ? (['upload_token', 'url', 'id'] as const).map(key => cover[key]).filter(filled)
      : null;
    if (references === null || references.length === 0 || references.some(ref => !isString(ref)) || references.some(ref => Array.from(ref as string).length > COVER_REFERENCE_MAX_LENGTH)) {
      add('cover', 'posts.errors.cover_invalid');
    }
  }

  const source = meta.cover_source;
  if (filled(source) && !(COVER_SOURCES as readonly unknown[]).includes(source)) add('cover_source', 'validation.in');
  return errors;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Public API / MCP item: exactly one of an upload token, a URL or a media id. */
export function validateApiMediaItem(item: MediaItemInput, prefix = 'media.0'): RuleViolation[] {
  const errors: RuleViolation[] = [];
  const given = [filled(item.upload_token), filled(item.url), filled(item.id)].filter(Boolean).length;
  if (given !== 1) errors.push({field: prefix, code: 'posts.errors.media_item_shape'});
  if (filled(item.upload_token) && !isUuid(item.upload_token)) errors.push({field: `${prefix}.upload_token`, code: 'validation.uuid'});
  if (filled(item.url)) {
    let valid = false;
    try {
      valid = ['http:', 'https:'].includes(new URL(String(item.url)).protocol) && String(item.url).length <= 2048;
    } catch {
      valid = false;
    }
    if (!valid) errors.push({field: `${prefix}.url`, code: 'validation.url'});
  }
  if (filled(item.alt) && Array.from(String(item.alt)).length > ALT_TEXT_MAX_LENGTH) errors.push({field: `${prefix}.alt`, code: 'validation.max.string', params: {max: ALT_TEXT_MAX_LENGTH}});
  errors.push(...validateMediaMeta(item.meta as Record<string, unknown> | null | undefined, `${prefix}.meta`));
  return errors;
}

/** Composer item: a hosted file the web renders (id, path and url are required). */
export function validateHostedMediaItem(item: MediaItemInput, prefix = 'media.0'): RuleViolation[] {
  const errors: RuleViolation[] = [];
  if (!filled(item.id)) errors.push({field: `${prefix}.id`, code: 'validation.required'});
  if (!filled(item.path) || String(item.path).length > 500) errors.push({field: `${prefix}.path`, code: filled(item.path) ? 'validation.max.string' : 'validation.required'});
  if (!filled(item.url) || String(item.url).length > 2048) errors.push({field: `${prefix}.url`, code: filled(item.url) ? 'validation.max.string' : 'validation.required'});
  const source = item.source;
  if (filled(source) && !(MEDIA_SOURCES as readonly unknown[]).includes(source)) errors.push({field: `${prefix}.source`, code: 'validation.in'});
  errors.push(...validateMediaMeta(item.meta, `${prefix}.meta`));
  return errors;
}

/** Whole items a destination inherits from the shared list when its own copy has no alt text. */
export function inheritSharedAltText(media: MediaItemInput[], shared: MediaItemInput[]): MediaItemInput[] {
  const alts = new Map<string, string>();
  for (const item of shared) {
    const alt = item.meta?.alt_text;
    if (isString(item.id) && filled(alt)) alts.set(item.id, String(alt));
  }
  return media.map(item => {
    if (!isString(item.id) || filled(item.meta?.alt_text)) return item;
    const alt = alts.get(item.id);
    return alt === undefined ? item : {...item, meta: {...(item.meta ?? {}), alt_text: alt}};
  });
}

const TOLERANCE = 0.0001;

/** The ratio message and its values as TryPost words it: the ratio and the bound to two decimals, the destination as "Network · Post type". */
function dimensionViolation(type: ContentType, width: number, height: number, mimeType: string | null | undefined, kind: 'image' | 'video'): {code: string; params: Record<string, string>} | null {
  const bounds = aspectRatioBounds(type, kind, isGif(mimeType));
  const ratio = width / height;
  if (bounds === null) return null;
  const destination = `${platformLabel(contentTypeNetwork(type))} · ${contentTypeLabel(type)}`;
  if (ratio < bounds.min - TOLERANCE) return {code: 'posts.form.warnings.aspect_ratio_too_narrow', params: {current: ratio.toFixed(2), min: bounds.min.toFixed(2), destination}};
  if (ratio > bounds.max + TOLERANCE) return {code: 'posts.form.warnings.aspect_ratio_too_wide', params: {current: ratio.toFixed(2), max: bounds.max.toFixed(2), destination}};
  return null;
}

/**
 * The first reason `items` cannot go on a `type` post, as the TryPost translation key, or null when they fit.
 * Order is TryPost's: kind rules, then count, then dimensions, then size and duration caps.
 */
export function mediaViolation(type: ContentType, items: MediaItemInput[]): RuleViolation | null {
  const field = 'media';
  if (isPoll(type)) return items.length > 0 ? {field, code: 'posts.errors.media_not_accepted'} : null;
  if (maxMediaCount(type) === 0) return items.length > 0 ? {field, code: 'posts.form.warnings.text_only'} : null;
  if (items.length === 0) return requiresMedia(type) ? {field, code: 'posts.form.warnings.requires_media'} : null;

  const kinds = items.map(kindOf);
  const hasImage = kinds.includes('image');
  const hasVideo = kinds.includes('video');
  const hasDocument = kinds.includes('document');
  const kindRules: Array<[string, boolean]> = [
    ['no_mixed_media', hasImage && hasVideo && !supportsMixedMedia(type)],
    ['no_video_allowed', hasVideo && !supportsVideo(type)],
    ['no_image_allowed', hasImage && !supportsImage(type)],
    ['no_document_allowed', hasDocument && !supportsDocument(type)],
    ['document_not_alone', hasDocument && items.length > 1],
    ['gif_not_allowed', items.some(item => isGif(item.mime_type)) && !acceptsGif(type)],
    ['mov_not_allowed', items.some(item => isMov(item.mime_type)) && !acceptsMov(type)],
  ];
  const failed = kindRules.find(([, broken]) => broken);
  if (failed) return {field, code: `posts.form.warnings.${failed[0]}`};

  if (items.length > maxMediaCount(type)) return {field, code: 'posts.form.warnings.max_files_exceeded', params: {max: maxMediaCount(type), current: items.length}};
  if (items.length < minMediaCount(type)) return {field, code: 'posts.form.warnings.min_files_required', params: {min: minMediaCount(type), current: items.length}};

  for (const [index, item] of items.entries()) {
    const kind = kinds[index];
    if (kind !== 'image' && kind !== 'video') continue;
    if (kind === 'image' && autoFitsImage(type)) continue;
    const width = Number(item.meta?.width ?? 0);
    const height = Number(item.meta?.height ?? 0);
    if (!(width > 0 && height > 0)) continue;
    const violation = dimensionViolation(type, width, height, item.mime_type, kind);
    if (violation !== null) return {field, code: violation.code, params: {index, ...violation.params}};
  }

  const maxDuration = maxVideoDurationSec(type);
  for (const [index, item] of items.entries()) {
    const kind = kinds[index];
    const size = Number(item.size ?? 0);
    const cap = kind === 'document' ? maxDocumentBytes(type) : kind === 'video' ? maxVideoBytes(type) : kind === 'image' ? maxImageBytes(type) : null;
    if (cap !== null && size > cap) return {field, code: `posts.form.warnings.${kind}_too_large`, params: {max: cap, current: size, index}};
    const duration = item.meta?.duration;
    if (maxDuration !== null && kind === 'video' && typeof duration === 'number' && duration > maxDuration) {
      return {field, code: 'posts.form.warnings.video_too_long', params: {max: maxDuration, current: Math.ceil(duration), index}};
    }
  }
  return null;
}

/** True when a content type is a comment (it takes no media of its own). */
export const takesNoMedia = (type: ContentType): boolean => isComment(type) || maxMediaCount(type) === 0;
