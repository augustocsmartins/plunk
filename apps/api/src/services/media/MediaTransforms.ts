/**
 * Where TryPost transforms media on its server at publish time (Intervention/Imagick), Plunk builds a URL the Cloudflare
 * edge answers instead (plan section 11): the server never decodes or re-encodes a file. Without the configuration the
 * original URL goes to the network and a warning is recorded on the post.
 *
 * - Reel cover that is not a JPEG of up to 8 MB: Cloudflare Images `/cdn-cgi/image/format=jpeg,...` on the media domain
 *   (`MEDIA_TRANSFORM_BASE_URL`).
 * - Story image outside 9:16: composed on a blurred copy of itself by a Cloudflare Worker (`MEDIA_STORY_COMPOSER_URL`),
 *   reached through {@link StoryComposer}. A ratio-correct Story image is only scaled and re-encoded by Cloudflare Images.
 */
import {createHmac} from 'node:crypto';
import type {SocialNetwork} from '@plunk/shared';

import {publicUrlFor} from '../S3Service.js';

export interface MediaTransformConfig {
  /** Origin that serves `/cdn-cgi/image/<options>/<source>` (normally the R2 public domain, `S3_PUBLIC_URL`). */
  transformBaseUrl: string | null;
  /** Worker that composes a Story image over its own blurred copy: `GET <url>?src=&width=&height=&sig=`. */
  storyComposerUrl: string | null;
  /** Shared secret the Worker verifies (`MEDIA_STORY_COMPOSER_SECRET`); null sends the Worker URL unsigned. */
  storyComposerSecret?: string | null;
}

const httpsOrigin = (value: string | undefined): string | null => {
  try {
    const url = new URL(value ?? '');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url.origin + url.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
};

export function loadMediaTransformConfig(env: NodeJS.ProcessEnv = process.env): MediaTransformConfig {
  return {
    transformBaseUrl: httpsOrigin(env.MEDIA_TRANSFORM_BASE_URL),
    storyComposerUrl: httpsOrigin(env.MEDIA_STORY_COMPOSER_URL),
    storyComposerSecret: env.MEDIA_STORY_COMPOSER_SECRET?.trim() || null,
  };
}

export interface MediaFile {
  path?: string;
  url?: string;
  mime_type?: string;
  size?: number | null;
  meta?: Record<string, unknown> | null;
}

/** The URL a file is read from today: its path under the current public domain, else the URL the post stored. */
export function currentUrl(file: MediaFile): string {
  if (typeof file.path === 'string' && file.path !== '') return publicUrlFor(file.path);
  return typeof file.url === 'string' ? file.url : '';
}

export interface Variant {
  url: string;
  /** Set when the file went out as it was because the transformation is not configured. */
  warning?: 'story_not_composed' | 'story_not_scaled' | 'cover_not_converted' | 'heic_not_converted' | 'image_not_resized';
}

/** The Worker side of the Story background, behind an interface: the Worker project is a separate deliverable (plan B4). */
export interface StoryComposer {
  /** The URL of the composed JPEG, or null when no Worker is configured. */
  compose(sourceUrl: string, canvas: {width: number; height: number}): string | null;
}

/**
 * Builds the signed Worker URL (project in `infra/cloudflare/story-composer`). `sig` is the hex HMAC-SHA256, keyed with
 * the shared secret, of `<src>\n<width>\n<height>`: the Worker refuses anything else, so it is not an open image proxy.
 * It is deterministic, so the same image always gets the same URL (Cloudflare caches it; Meta may fetch it twice).
 * Without a secret the URL goes unsigned, as before the Worker existed.
 */
export class WorkerStoryComposer implements StoryComposer {
  constructor(
    private readonly workerUrl: string | null,
    private readonly secret: string | null = null,
  ) {}

  compose(sourceUrl: string, canvas: {width: number; height: number}): string | null {
    if (this.workerUrl === null) return null;
    const url = new URL(this.workerUrl);
    const params = new URLSearchParams({src: sourceUrl, width: String(canvas.width), height: String(canvas.height)});
    if (this.secret !== null) {
      params.set('sig', createHmac('sha256', this.secret).update(`${sourceUrl}\n${canvas.width}\n${canvas.height}`).digest('hex'));
    }
    url.search = params.toString();
    return url.href;
  }
}

const HEIC_MIMES = ['image/heic', 'image/heif'];

/** Whether a stored file is HEIC/HEIF, by MIME type or file extension (what the iPhone camera produces). */
export function isHeicFile(file: MediaFile): boolean {
  const mime = (file.mime_type ?? '').split(';')[0]!.trim().toLowerCase();
  if (HEIC_MIMES.includes(mime)) return true;
  return /\.hei[cf]$/i.test(file.path ?? '');
}

/** Same options as the composer's HEIC preview (`heicPreviewUrl`): the JPEG an image post is published with. */
const HEIC_JPEG_OPTIONS = 'format=jpeg,quality=90,fit=scale-down,width=1440';

export const COVER_MAX_BYTES = 8 * 1024 * 1024;
/** A Facebook video thumbnail is a JPEG of up to 10 MB (`thumb` of the video upload). */
export const FACEBOOK_COVER_MAX_BYTES = 10 * 1024 * 1024;

const MB = 1024 * 1024;

/**
 * The width and byte budget each network takes an image at (TryPost `MediaOptimizer::getImageConfig`; the networks Plunk has). The
 * byte budget is what the network refuses above: Cloudflare Images cannot promise a byte count, so it is documented here and a
 * refusal comes back from the network as its own error (stage 5 plan, risk (a)).
 */
export const IMAGE_LIMITS: Record<SocialNetwork, {width: number; bytes: number}> = {
  INSTAGRAM: {width: 1440, bytes: 8 * MB},
  THREADS: {width: 1440, bytes: 8 * MB},
  FACEBOOK: {width: 2048, bytes: 4 * MB},
  TIKTOK: {width: 1080, bytes: 20 * MB},
  PINTEREST: {width: 1000, bytes: 20 * MB},
  YOUTUBE: {width: 1920, bytes: 2 * MB},
  TELEGRAM: {width: 2048, bytes: 10 * MB},
};

const isGif = (file: MediaFile): boolean => (file.mime_type ?? '').split(';')[0]!.trim().toLowerCase() === 'image/gif' || /\.gif$/i.test(file.path ?? '');

export class MediaTransforms {
  constructor(
    private readonly config: MediaTransformConfig = loadMediaTransformConfig(),
    private readonly composer: StoryComposer = new WorkerStoryComposer(config.storyComposerUrl, config.storyComposerSecret ?? null),
  ) {}

  /** `/cdn-cgi/image/<options>/<source>` on the transform origin; null when it is not configured. */
  private imageUrl(options: string, source: string): string | null {
    const base = this.config.transformBaseUrl;
    if (base === null) return null;
    const relative = source.startsWith(`${base}/`) ? source.slice(base.length + 1) : source;
    return `${base}/cdn-cgi/image/${options}/${relative}`;
  }

  /**
   * The URL an image is published with. HEIC/HEIF goes out as the JPEG Cloudflare Images answers (the server never
   * decodes it); without the transformation configured the original goes and the post records `heic_not_converted`.
   */
  feedImage(file: MediaFile): Variant {
    const url = currentUrl(file);
    if (!isHeicFile(file)) return {url};
    const converted = this.imageUrl(HEIC_JPEG_OPTIONS, url);
    return converted === null ? {url, warning: 'heic_not_converted'} : {url: converted};
  }

  /**
   * The URL an image is published with on a network (TryPost `MediaOptimizer::optimizeImage`): scaled down to the network's width and
   * re-encoded as JPEG by Cloudflare Images, whatever the original format (HEIC, WebP, PNG). A GIF goes as it is. Without the
   * transformation configured the original goes and the post records `image_not_resized`.
   */
  imageFor(network: SocialNetwork, file: MediaFile): Variant {
    const url = currentUrl(file);
    if (isGif(file)) return {url};
    const converted = this.imageUrl(`format=jpeg,quality=90,fit=scale-down,width=${IMAGE_LIMITS[network].width}`, url);
    return converted === null ? {url, warning: 'image_not_resized'} : {url: converted};
  }

  /**
   * A video cover as its network takes it; null when it must be converted and cannot be, or the network takes none. Instagram: the
   * Reel cover rule. Facebook: a JPEG of up to 10 MB. YouTube: JPEG or PNG as they are, any other format as JPEG.
   */
  cover(network: SocialNetwork, file: MediaFile): Variant | null {
    const url = currentUrl(file);
    const mime = (file.mime_type ?? '').split(';')[0]!.trim().toLowerCase();
    const known = typeof file.size === 'number' && file.size > 0;
    if (network === 'INSTAGRAM') return this.reelCover(file);
    if (network === 'FACEBOOK') {
      if (mime === 'image/jpeg' && known && file.size! <= FACEBOOK_COVER_MAX_BYTES) return {url};
      const converted = this.imageUrl('format=jpeg,quality=90,fit=scale-down,width=1440', url);
      return converted === null ? null : {url: converted};
    }
    if (network === 'YOUTUBE') {
      if (mime === 'image/jpeg' || mime === 'image/png') return {url};
      const converted = this.imageUrl('format=jpeg,quality=90,fit=scale-down,width=1920', url);
      return converted === null ? null : {url: converted};
    }
    return null;
  }

  /**
   * A Reel cover as Instagram takes it: a JPEG of up to 8 MB. A JPEG that is known to fit goes as it is (TryPost
   * `coverUrl`); any other image is converted by Cloudflare Images. Null when it must be converted and cannot be: the
   * caller then publishes with the picked frame, as TryPost does when a cover fails.
   */
  reelCover(cover: MediaFile): Variant | null {
    const url = currentUrl(cover);
    const fits = cover.mime_type === 'image/jpeg' && typeof cover.size === 'number' && cover.size > 0 && cover.size <= COVER_MAX_BYTES;
    if (fits) return {url};
    const converted = this.imageUrl('format=jpeg,quality=85,fit=scale-down,width=1440', url);
    return converted === null ? null : {url: converted};
  }

  /**
   * A Story image fitted to the 1080x1920 canvas (TryPost `fitImageToCanvas`): a 9:16 image is only scaled down and
   * re-encoded; any other ratio goes through the Worker that fills the sides with a blurred copy.
   */
  storyImage(file: MediaFile, canvas: {width: number; height: number}): Variant {
    const url = currentUrl(file);
    const width = Number(file.meta?.width ?? 0);
    const height = Number(file.meta?.height ?? 0);
    const matches = width > 0 && height > 0 && Math.abs(width / height - canvas.width / canvas.height) < 0.01;
    if (matches) {
      const scaled = this.imageUrl(`format=jpeg,quality=90,fit=scale-down,width=${canvas.width},height=${canvas.height}`, url);
      return scaled === null ? {url, warning: 'story_not_scaled'} : {url: scaled};
    }
    const source = isHeicFile(file) ? (this.imageUrl(HEIC_JPEG_OPTIONS, url) ?? url) : url;
    const composed = this.composer.compose(source, canvas);
    return composed === null ? {url, warning: 'story_not_composed'} : {url: composed};
  }
}
