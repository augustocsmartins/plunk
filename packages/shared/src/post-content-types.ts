import {NETWORKS_ENABLED} from './post-networks-enabled.js';

/**
 * Post content types and their media rules, ported from TryPost's `App\Enums\PostPlatform\ContentType`.
 *
 * One table drives everything (listing, media validation, crop presets); there is no `if (platform)` branching.
 * Only the networks Plunk connects are declared; of those only Instagram is `enabled` in stage 4 (stage 5 flips
 * the rest). TryPost's X, LinkedIn, Bluesky, Mastodon, Discord and Google Business types are not declared because
 * Plunk has no such channels.
 */

export type SocialNetwork = 'INSTAGRAM' | 'FACEBOOK' | 'THREADS' | 'TIKTOK' | 'YOUTUBE' | 'PINTEREST' | 'TELEGRAM';

export type MediaKind = 'image' | 'video' | 'document';

export type CropPreset = 'freeform' | 'original' | '9:16' | '2:3' | '3:4' | '4:5' | '1:1' | '4:3' | '1.91:1' | '16:9' | '2:1';

export const CONTENT_TYPES = [
  'instagram_feed',
  'instagram_reel',
  'instagram_story',
  'instagram_comment',
  'facebook_post',
  'facebook_reel',
  'facebook_story',
  'tiktok_video',
  'tiktok_photo',
  'youtube_short',
  'youtube_video',
  'threads_post',
  'threads_ghost_post',
  'threads_poll',
  'pinterest_pin',
  'pinterest_video_pin',
  'pinterest_carousel',
  'telegram_post',
] as const;

export type ContentType = (typeof CONTENT_TYPES)[number];

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Hard per-kind caps every platform limit is clamped to (TryPost `config/trypost.php` media.max_size_mb). */
export const MEDIA_HARD_LIMIT_BYTES: Record<MediaKind, number> = {image: 10 * MB, video: 1024 * MB, document: 100 * MB};

export const MEDIA_ALLOWED_MIME_TYPES: Record<MediaKind, readonly string[]> = {
  image: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  video: ['video/mp4', 'video/quicktime'],
  document: ['application/pdf'],
};

export const MEDIA_EXTENSIONS: Record<MediaKind, readonly string[]> = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp'],
  video: ['mp4', 'mov'],
  document: ['pdf'],
};

interface Bounds {
  min: number;
  max: number;
}

interface ContentTypeDefinition {
  network: SocialNetwork;
  label: string;
  /** Read from `post-networks-enabled.ts`: Instagram only until each network is turned on (stage 5, task H1). */
  enabled: boolean;
  maxMedia: number;
  minMedia?: number;
  video: boolean;
  image: boolean;
  document?: boolean;
  mixedMedia: boolean;
  requiresMedia: boolean;
  captionless?: boolean;
  poll?: boolean;
  comment?: boolean;
  acceptsGif?: boolean;
  maxVideoDurationSec?: number;
  maxImageBytes?: number;
  maxVideoBytes?: number;
  imageAspect?: Bounds;
  videoAspect?: Bounds;
  aspectRatio?: string;
  preferredImage: {width: number; height: number};
  cropPresets: CropPreset[];
  userTags?: boolean;
  videoCover?: boolean;
  customVideoCover?: boolean;
  coverCropPreset?: CropPreset;
  autoFitsImage?: boolean;
}

const DEFAULT_CROP_PRESETS: CropPreset[] = ['1:1', '9:16'];
const PORTRAIT = {width: 1080, height: 1350};
const STORY = {width: 1080, height: 1920};

const DEFINITIONS: Record<ContentType, ContentTypeDefinition> = {
  instagram_feed: {network: 'INSTAGRAM', label: 'Feed Post', enabled: NETWORKS_ENABLED.INSTAGRAM, maxMedia: 10, video: true, image: true, mixedMedia: true, requiresMedia: true, maxVideoDurationSec: 60, maxImageBytes: 8 * MB, maxVideoBytes: 100 * MB, imageAspect: {min: 0.75, max: 1.91}, videoAspect: {min: 0.01, max: 10}, aspectRatio: '4:5', preferredImage: PORTRAIT, cropPresets: ['3:4', '4:5', '1:1', '1.91:1'], userTags: true, videoCover: true},
  instagram_reel: {network: 'INSTAGRAM', label: 'Reel', enabled: NETWORKS_ENABLED.INSTAGRAM, maxMedia: 1, video: true, image: false, mixedMedia: true, requiresMedia: true, maxVideoDurationSec: 15 * 60, maxVideoBytes: 300 * MB, videoAspect: {min: 0.01, max: 10}, aspectRatio: '9:16', preferredImage: PORTRAIT, cropPresets: ['9:16'], videoCover: true, customVideoCover: true, coverCropPreset: '9:16'},
  instagram_story: {network: 'INSTAGRAM', label: 'Story', enabled: NETWORKS_ENABLED.INSTAGRAM, maxMedia: 1, video: true, image: true, mixedMedia: true, requiresMedia: true, captionless: true, maxVideoDurationSec: 60, maxImageBytes: 8 * MB, maxVideoBytes: 100 * MB, videoAspect: {min: 0.1, max: 10}, aspectRatio: '9:16', preferredImage: STORY, cropPresets: ['9:16'], autoFitsImage: true},
  instagram_comment: {network: 'INSTAGRAM', label: 'Comment', enabled: NETWORKS_ENABLED.INSTAGRAM, maxMedia: 0, video: false, image: false, mixedMedia: true, requiresMedia: false, comment: true, preferredImage: PORTRAIT, cropPresets: DEFAULT_CROP_PRESETS},
  facebook_post: {network: 'FACEBOOK', label: 'Post', enabled: NETWORKS_ENABLED.FACEBOOK, maxMedia: 10, video: true, image: true, mixedMedia: true, requiresMedia: false, maxVideoDurationSec: 240 * 60, maxImageBytes: 4 * MB, maxVideoBytes: 10 * GB, preferredImage: {width: 1080, height: 1080}, cropPresets: ['1:1', '1.91:1'], customVideoCover: true, coverCropPreset: 'original'},
  facebook_reel: {network: 'FACEBOOK', label: 'Reel', enabled: NETWORKS_ENABLED.FACEBOOK, maxMedia: 1, video: true, image: false, mixedMedia: true, requiresMedia: true, maxVideoDurationSec: 90, maxVideoBytes: 1 * GB, videoAspect: {min: 0.5, max: 0.6}, aspectRatio: '9:16', preferredImage: PORTRAIT, cropPresets: ['9:16']},
  facebook_story: {network: 'FACEBOOK', label: 'Story', enabled: NETWORKS_ENABLED.FACEBOOK, maxMedia: 1, video: true, image: true, mixedMedia: true, requiresMedia: true, captionless: true, maxVideoDurationSec: 60, maxImageBytes: 10 * MB, maxVideoBytes: 1 * GB, videoAspect: {min: 0.5, max: 0.6}, aspectRatio: '9:16', preferredImage: STORY, cropPresets: ['9:16'], autoFitsImage: true},
  tiktok_video: {network: 'TIKTOK', label: 'Video', enabled: NETWORKS_ENABLED.TIKTOK, maxMedia: 1, video: true, image: false, mixedMedia: false, requiresMedia: true, maxVideoDurationSec: 10 * 60, maxVideoBytes: 4 * GB, aspectRatio: '9:16', preferredImage: PORTRAIT, cropPresets: ['9:16'], videoCover: true},
  tiktok_photo: {network: 'TIKTOK', label: 'Photo carousel', enabled: NETWORKS_ENABLED.TIKTOK, maxMedia: 35, minMedia: 1, video: false, image: true, mixedMedia: false, requiresMedia: true, maxImageBytes: 20 * MB, aspectRatio: '1:1', preferredImage: PORTRAIT, cropPresets: ['4:3', '16:9', '9:16', '1:1']},
  youtube_short: {network: 'YOUTUBE', label: 'Short', enabled: NETWORKS_ENABLED.YOUTUBE, maxMedia: 1, video: true, image: false, mixedMedia: true, requiresMedia: true, maxVideoDurationSec: 3 * 60, maxVideoBytes: 256 * GB, aspectRatio: '9:16', preferredImage: PORTRAIT, cropPresets: ['9:16'], customVideoCover: true, coverCropPreset: '9:16'},
  youtube_video: {network: 'YOUTUBE', label: 'Video', enabled: NETWORKS_ENABLED.YOUTUBE, maxMedia: 1, video: true, image: false, mixedMedia: true, requiresMedia: true, maxVideoBytes: 256 * GB, aspectRatio: '16:9', preferredImage: {width: 1920, height: 1080}, cropPresets: ['16:9'], customVideoCover: true, coverCropPreset: '16:9'},
  threads_post: {network: 'THREADS', label: 'Thread', enabled: NETWORKS_ENABLED.THREADS, maxMedia: 10, video: true, image: true, mixedMedia: true, requiresMedia: false, maxVideoDurationSec: 5 * 60, maxImageBytes: 8 * MB, maxVideoBytes: 1 * GB, imageAspect: {min: 0.1, max: 10}, preferredImage: PORTRAIT, cropPresets: ['1:1', '4:5', '1.91:1']},
  threads_ghost_post: {network: 'THREADS', label: 'Ghost post', enabled: NETWORKS_ENABLED.THREADS, maxMedia: 0, video: false, image: false, mixedMedia: true, requiresMedia: false, preferredImage: PORTRAIT, cropPresets: ['1:1', '4:5', '1.91:1']},
  threads_poll: {network: 'THREADS', label: 'Poll', enabled: NETWORKS_ENABLED.THREADS, maxMedia: 0, video: false, image: false, mixedMedia: true, requiresMedia: false, poll: true, preferredImage: PORTRAIT, cropPresets: ['1:1', '4:5', '1.91:1']},
  pinterest_pin: {network: 'PINTEREST', label: 'Pin', enabled: NETWORKS_ENABLED.PINTEREST, maxMedia: 1, video: false, image: true, mixedMedia: true, requiresMedia: true, maxImageBytes: 20 * MB, aspectRatio: '2:3', preferredImage: {width: 1000, height: 1500}, cropPresets: ['2:3', '1:1']},
  pinterest_video_pin: {network: 'PINTEREST', label: 'Video Pin', enabled: NETWORKS_ENABLED.PINTEREST, maxMedia: 1, video: true, image: false, mixedMedia: true, requiresMedia: true, maxVideoDurationSec: 15 * 60, maxVideoBytes: 2 * GB, aspectRatio: '9:16', preferredImage: PORTRAIT, cropPresets: ['2:3'], videoCover: true},
  pinterest_carousel: {network: 'PINTEREST', label: 'Carousel', enabled: NETWORKS_ENABLED.PINTEREST, maxMedia: 5, minMedia: 2, video: false, image: true, mixedMedia: true, requiresMedia: true, maxImageBytes: 20 * MB, aspectRatio: '2:3', preferredImage: PORTRAIT, cropPresets: ['2:3', '1:1']},
  telegram_post: {network: 'TELEGRAM', label: 'Post', enabled: NETWORKS_ENABLED.TELEGRAM, maxMedia: 10, video: true, image: true, mixedMedia: true, requiresMedia: false, acceptsGif: true, maxImageBytes: 5 * MB, maxVideoBytes: 20 * MB, imageAspect: {min: 0.05, max: 20}, preferredImage: PORTRAIT, cropPresets: DEFAULT_CROP_PRESETS},
};

export const DEFAULT_CROP_PRESET_LIST: readonly CropPreset[] = DEFAULT_CROP_PRESETS;

/** Characters a network lets one post carry (TryPost `Platform::maxContentLength`). */
const MAX_CONTENT_LENGTH: Record<SocialNetwork, number> = {
  INSTAGRAM: 2200,
  FACEBOOK: 10000,
  THREADS: 500,
  TIKTOK: 2200,
  YOUTUBE: 5000,
  PINTEREST: 800,
  TELEGRAM: 4096,
};

/** Image alt text caps; null when the network takes none (`Platform::altTextMaxLength`). */
const ALT_TEXT_MAX_LENGTH: Record<SocialNetwork, number | null> = {
  INSTAGRAM: 1000,
  FACEBOOK: 1000,
  THREADS: 1000,
  PINTEREST: 500,
  TIKTOK: null,
  YOUTUBE: null,
  TELEGRAM: null,
};

const VIDEO_ALT_TEXT_NETWORKS: readonly SocialNetwork[] = ['THREADS'];

/** Replies a network accepts after a post (Instagram's first comment counts as one). */
const MAX_THREAD_REPLIES: Record<SocialNetwork, number> = {INSTAGRAM: 1, THREADS: 24, FACEBOOK: 0, TIKTOK: 0, YOUTUBE: 0, PINTEREST: 0, TELEGRAM: 0};
const STANDALONE_REPLY_BLOCKED: readonly ContentType[] = ['instagram_story', 'threads_ghost_post'];

export function maxContentLength(network: SocialNetwork): number {
  return MAX_CONTENT_LENGTH[network];
}

export function altTextMaxLength(network: SocialNetwork): number | null {
  return ALT_TEXT_MAX_LENGTH[network];
}

export function maxHashtags(network: SocialNetwork): number | null {
  return network === 'INSTAGRAM' ? 5 : null;
}

export function isContentType(value: unknown): value is ContentType {
  return typeof value === 'string' && (CONTENT_TYPES as readonly string[]).includes(value);
}

export function resolveContentType(value: unknown): ContentType | null {
  return isContentType(value) ? value : null;
}

export function contentTypeNetwork(type: ContentType): SocialNetwork {
  return DEFINITIONS[type].network;
}

export function contentTypeLabel(type: ContentType): string {
  return DEFINITIONS[type].label;
}

export function isContentTypeEnabled(type: ContentType): boolean {
  return DEFINITIONS[type].enabled;
}

export function isCaptionless(type: ContentType): boolean {
  return DEFINITIONS[type].captionless === true;
}

export function isPoll(type: ContentType): boolean {
  return DEFINITIONS[type].poll === true;
}

export function isComment(type: ContentType): boolean {
  return DEFINITIONS[type].comment === true;
}

export function supportsCaption(type: ContentType): boolean {
  return !isCaptionless(type);
}

export function maxMediaCount(type: ContentType): number {
  return DEFINITIONS[type].maxMedia;
}

export function minMediaCount(type: ContentType): number {
  return DEFINITIONS[type].minMedia ?? 0;
}

export function supportsVideo(type: ContentType): boolean {
  return DEFINITIONS[type].video;
}

export function supportsImage(type: ContentType): boolean {
  return DEFINITIONS[type].image;
}

export function supportsDocument(type: ContentType): boolean {
  return DEFINITIONS[type].document === true;
}

export function supportsMixedMedia(type: ContentType): boolean {
  return DEFINITIONS[type].mixedMedia;
}

export function requiresMedia(type: ContentType): boolean {
  return DEFINITIONS[type].requiresMedia;
}

export function acceptsGif(type: ContentType): boolean {
  return DEFINITIONS[type].acceptsGif === true;
}

/** QuickTime is accepted wherever video is. */
export function acceptsMov(type: ContentType): boolean {
  return supportsVideo(type);
}

export function maxVideoDurationSec(type: ContentType): number | null {
  return DEFINITIONS[type].maxVideoDurationSec ?? null;
}

const capped = (bytes: number | undefined, kind: MediaKind): number | null =>
  bytes === undefined ? null : Math.min(bytes, MEDIA_HARD_LIMIT_BYTES[kind]);

export function maxImageBytes(type: ContentType): number | null {
  return capped(DEFINITIONS[type].maxImageBytes, 'image');
}

export function maxVideoBytes(type: ContentType): number | null {
  return capped(DEFINITIONS[type].maxVideoBytes, 'video');
}

export function maxDocumentBytes(type: ContentType): number | null {
  return capped(supportsDocument(type) ? 100 * MB : undefined, 'document');
}

export function aspectRatioBounds(type: ContentType, kind: MediaKind, isGif = false): Bounds | null {
  if (isGif) return null;
  if (kind === 'image') return DEFINITIONS[type].imageAspect ?? null;
  if (kind === 'video') return DEFINITIONS[type].videoAspect ?? null;
  return null;
}

export function cropPresets(type: ContentType): CropPreset[] {
  return [...DEFINITIONS[type].cropPresets];
}

export function preferredImageDimensions(type: ContentType): {width: number; height: number} {
  return {...DEFINITIONS[type].preferredImage};
}

export function supportsImageAltText(type: ContentType): boolean {
  return supportsImage(type) && altTextMaxLength(contentTypeNetwork(type)) !== null;
}

export function supportsVideoAltText(type: ContentType): boolean {
  return supportsVideo(type) && VIDEO_ALT_TEXT_NETWORKS.includes(contentTypeNetwork(type));
}

export function supportsUserTags(type: ContentType): boolean {
  return DEFINITIONS[type].userTags === true;
}

export function supportsVideoCover(type: ContentType): boolean {
  return DEFINITIONS[type].videoCover === true;
}

export function supportsCustomVideoCover(type: ContentType): boolean {
  return DEFINITIONS[type].customVideoCover === true;
}

export function coverCropPreset(type: ContentType): CropPreset {
  return DEFINITIONS[type].coverCropPreset ?? '9:16';
}

export function autoFitsImage(type: ContentType): boolean {
  return DEFINITIONS[type].autoFitsImage === true;
}

/** An Instagram account connected through Facebook (`metaLogin: FACEBOOK`) takes the same types as a direct one. */
export function isCompatibleWith(type: ContentType, network: SocialNetwork): boolean {
  return !isComment(type) && contentTypeNetwork(type) === network;
}

export function contentTypesForNetwork(network: SocialNetwork, onlyEnabled = false): ContentType[] {
  return CONTENT_TYPES.filter(type => isCompatibleWith(type, network) && (!onlyEnabled || DEFINITIONS[type].enabled));
}

export function defaultContentType(network: SocialNetwork): ContentType {
  const defaults: Record<SocialNetwork, ContentType> = {
    INSTAGRAM: 'instagram_feed',
    FACEBOOK: 'facebook_post',
    THREADS: 'threads_post',
    TIKTOK: 'tiktok_video',
    YOUTUBE: 'youtube_short',
    PINTEREST: 'pinterest_pin',
    TELEGRAM: 'telegram_post',
  };
  return defaults[network];
}

export interface MediaLike {
  type?: string | null;
  mimeType?: string | null;
  mime_type?: string | null;
}

/** TikTok and Pinterest derive their content type from the attached media; the rest use their default. */
export function derivesFromMedia(network: SocialNetwork): boolean {
  return network === 'PINTEREST' || network === 'TIKTOK';
}

export function contentTypeForMedia(network: SocialNetwork, media: MediaLike[]): ContentType {
  if (!derivesFromMedia(network)) return defaultContentType(network);
  const hasVideo = media.some(item => item.type === 'video');
  if (network === 'PINTEREST') {
    if (hasVideo) return 'pinterest_video_pin';
    return media.length > 1 ? 'pinterest_carousel' : 'pinterest_pin';
  }
  return media.length === 0 || hasVideo ? 'tiktok_video' : 'tiktok_photo';
}

/** Max replies a post of this type takes (0 when it takes none), honouring a feature gate (e.g. missing comment scope). */
export function maxThreadReplies(type: ContentType, repliesEnabled = true): number {
  const network = contentTypeNetwork(type);
  if (!repliesEnabled || isComment(type) || STANDALONE_REPLY_BLOCKED.includes(type)) return 0;
  return MAX_THREAD_REPLIES[network];
}

export function takesThreadReplies(type: ContentType, repliesEnabled = true): boolean {
  return maxThreadReplies(type, repliesEnabled) > 0;
}

/** Characters the post may carry; a poll question is shorter than the network's limit. */
export function maxContentLengthFor(network: SocialNetwork, _type?: ContentType): number {
  return maxContentLength(network);
}

export interface MediaRules {
  max_files: number;
  min_files: number | null;
  accept_images: boolean;
  accept_videos: boolean;
  accept_documents: boolean;
  requires_media: boolean;
  accepts_gif: boolean;
  accepts_mov: boolean;
  forbids_mixed_media: boolean;
  max_image_bytes: number | null;
  max_video_bytes: number | null;
  max_document_bytes: number | null;
  max_video_duration_sec: number | null;
  aspect_ratio_min: number | null;
  aspect_ratio_max: number | null;
  video_aspect_ratio_min: number | null;
  video_aspect_ratio_max: number | null;
  auto_fits_image: boolean;
  crop_presets: CropPreset[];
  supports_alt_text: boolean;
  supports_video_alt_text: boolean;
  supports_user_tags: boolean;
  supports_video_cover: boolean;
  supports_custom_video_cover: boolean;
  cover_crop_preset: CropPreset;
  platform_label: string;
}

const PLATFORM_LABELS: Record<SocialNetwork, string> = {
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  THREADS: 'Threads',
  TIKTOK: 'TikTok',
  YOUTUBE: 'YouTube',
  PINTEREST: 'Pinterest',
  TELEGRAM: 'Telegram',
};

export function platformLabel(network: SocialNetwork): string {
  return PLATFORM_LABELS[network];
}

export function mediaRules(type: ContentType): MediaRules {
  const image = aspectRatioBounds(type, 'image');
  const video = aspectRatioBounds(type, 'video');
  const min = minMediaCount(type);
  return {
    max_files: maxMediaCount(type),
    min_files: min > 0 ? min : null,
    accept_images: supportsImage(type),
    accept_videos: supportsVideo(type),
    accept_documents: supportsDocument(type),
    requires_media: requiresMedia(type),
    accepts_gif: acceptsGif(type),
    accepts_mov: acceptsMov(type),
    forbids_mixed_media: !supportsMixedMedia(type),
    max_image_bytes: maxImageBytes(type),
    max_video_bytes: maxVideoBytes(type),
    max_document_bytes: maxDocumentBytes(type),
    max_video_duration_sec: maxVideoDurationSec(type),
    aspect_ratio_min: image?.min ?? null,
    aspect_ratio_max: image?.max ?? null,
    video_aspect_ratio_min: video?.min ?? null,
    video_aspect_ratio_max: video?.max ?? null,
    auto_fits_image: autoFitsImage(type),
    crop_presets: cropPresets(type),
    supports_alt_text: supportsImageAltText(type),
    supports_video_alt_text: supportsVideoAltText(type),
    supports_user_tags: supportsUserTags(type),
    supports_video_cover: supportsVideoCover(type),
    supports_custom_video_cover: supportsCustomVideoCover(type),
    cover_crop_preset: coverCropPreset(type),
    platform_label: platformLabel(contentTypeNetwork(type)),
  };
}

/** Rules of every content type, keyed by value: what the composer needs to gate media client-side. */
export function mediaRulesForFrontend(): Record<ContentType, MediaRules> {
  return Object.fromEntries(CONTENT_TYPES.map(type => [type, mediaRules(type)])) as Record<ContentType, MediaRules>;
}

export interface ContentTypeListing {
  value: ContentType;
  label: string;
  max_media_count: number;
  min_media_count: number;
  requires_media: boolean;
  accept_images: boolean;
  accept_videos: boolean;
  accept_documents: boolean;
  accepts_gif: boolean;
  accepts_mov: boolean;
  forbids_mixed_media: boolean;
  max_video_duration_sec: number | null;
  max_image_bytes: number | null;
  max_video_bytes: number | null;
  max_document_bytes: number | null;
  aspect_ratio_min: number | null;
  aspect_ratio_max: number | null;
  video_aspect_ratio_min: number | null;
  video_aspect_ratio_max: number | null;
  auto_fits_image: boolean;
  supports_alt_text: boolean;
  supports_video_alt_text: boolean;
  supports_user_tags: boolean;
  supports_video_cover: boolean;
  supports_custom_video_cover: boolean;
  captionless: boolean;
  document_must_be_alone: boolean;
  supports_thread_replies: boolean;
  max_thread_replies: number | null;
}

export interface PlatformListing {
  platform: string;
  label: string;
  enabled: boolean;
  max_content_length: number;
  max_hashtags: number | null;
  alt_text_max_length: number | null;
  required_meta: string[];
  content_types: ContentTypeListing[];
}

/** Meta a network needs before a post can be scheduled or published. */
const REQUIRED_META: Record<SocialNetwork, string[]> = {INSTAGRAM: [], FACEBOOK: [], THREADS: [], TIKTOK: ['privacy_level'], YOUTUBE: [], PINTEREST: ['board_id'], TELEGRAM: []};

export function requiredMetaKeys(network: SocialNetwork): string[] {
  return [...REQUIRED_META[network]];
}

export function toListing(type: ContentType, repliesEnabled = true): ContentTypeListing {
  const rules = mediaRules(type);
  const replies = takesThreadReplies(type, repliesEnabled);
  return {
    value: type,
    label: contentTypeLabel(type),
    max_media_count: rules.max_files,
    min_media_count: rules.min_files ?? 0,
    requires_media: rules.requires_media,
    accept_images: rules.accept_images,
    accept_videos: rules.accept_videos,
    accept_documents: rules.accept_documents,
    accepts_gif: rules.accepts_gif,
    accepts_mov: rules.accepts_mov,
    forbids_mixed_media: rules.forbids_mixed_media,
    max_video_duration_sec: rules.max_video_duration_sec,
    max_image_bytes: rules.max_image_bytes,
    max_video_bytes: rules.max_video_bytes,
    max_document_bytes: rules.max_document_bytes,
    aspect_ratio_min: rules.aspect_ratio_min,
    aspect_ratio_max: rules.aspect_ratio_max,
    video_aspect_ratio_min: rules.video_aspect_ratio_min,
    video_aspect_ratio_max: rules.video_aspect_ratio_max,
    auto_fits_image: rules.auto_fits_image,
    supports_alt_text: rules.supports_alt_text,
    supports_video_alt_text: rules.supports_video_alt_text,
    supports_user_tags: rules.supports_user_tags,
    supports_video_cover: rules.supports_video_cover,
    supports_custom_video_cover: rules.supports_custom_video_cover,
    captionless: isCaptionless(type),
    document_must_be_alone: rules.accept_documents,
    supports_thread_replies: replies,
    max_thread_replies: replies ? maxThreadReplies(type, repliesEnabled) : null,
  };
}

/**
 * Listing the public API and the composer both serve (`GET content-types`). Comment types are never listed.
 * `repliesEnabled` says per network whether the channel's grant allows comments (Instagram needs a comment scope).
 */
export function contentTypesListing(repliesEnabled: Partial<Record<SocialNetwork, boolean>> = {}): PlatformListing[] {
  const networks = Object.keys(PLATFORM_LABELS) as SocialNetwork[];
  return networks.map(network => {
    const types = contentTypesForNetwork(network);
    const alt = altTextMaxLength(network);
    const hashtags = maxHashtags(network);
    return {
      platform: network.toLowerCase(),
      label: PLATFORM_LABELS[network],
      enabled: types.some(type => DEFINITIONS[type].enabled),
      max_content_length: maxContentLength(network),
      max_hashtags: hashtags,
      alt_text_max_length: alt,
      required_meta: requiredMetaKeys(network),
      content_types: types.map(type => toListing(type, repliesEnabled[network] ?? true)),
    };
  });
}
