import {t} from '../i18n';

import {HEIC_SEQUENCE_MIME_TYPES, isHeic, normalizeMime, uploadLimits, type UploadLimits} from './mediaType';

/**
 * HEIC/HEIF is what iPhones shoot. TryPost decodes it on its server (Imagick) and stores an upright JPEG; Plunk never
 * processes media on its server (plan section 11), so the browser uploads the original and Cloudflare Images answers
 * the JPEG (`/cdn-cgi/image/format=jpeg,...`), applying the EXIF orientation. Without the transformation configured the
 * format is not accepted at all, as in TryPost without libheif.
 */

/** Brands that open a single still image. */
const STILL_BRANDS = ['heic', 'heix', 'heim', 'heis', 'mif1'];
/** Brands of multi-image containers (bursts, Live Photos), refused instead of flattened to one frame. */
const SEQUENCE_BRANDS = ['msf1', 'hevc', 'hevx', 'hevm', 'hevs'];

/** The limits Cloudflare Images enforces on a source it transforms (the 10 MB image cap of the upload applies first). */
export const HEIC_INPUT_LIMITS = {maxBytes: 10 * 1024 * 1024, maxSide: 12000, maxPixels: 100_000_000} as const;

export type HeicKind = 'heic' | 'sequence' | 'invalid';

const brandAt = (head: Uint8Array, offset: number): string => String.fromCharCode(...head.slice(offset, offset + 4));

/** What the first bytes of a file say it is: a HEIC still, a HEIC sequence, or not a readable HEIC at all. */
export function sniffHeic(head: Uint8Array): HeicKind {
  if (head.length < 12 || brandAt(head, 4) !== 'ftyp') return 'invalid';
  const brands = [brandAt(head, 8)];
  for (let offset = 16; offset + 4 <= Math.min(head.length, 64); offset += 4) brands.push(brandAt(head, offset));
  if (SEQUENCE_BRANDS.includes(brands[0]!)) return 'sequence';
  return brands.some(brand => STILL_BRANDS.includes(brand)) ? 'heic' : 'invalid';
}

export type UploadErrorReason = 'too_large' | 'unsupported_type' | 'heic_unavailable' | 'heic_invalid' | 'rejected' | 'network' | 'server';

/** The messages of `posts.composer.upload_errors` (the English text is the key; `{size}` is the limit in MB). */
export function uploadErrorMessage(reason: UploadErrorReason, vars: {size?: number; message?: string} = {}): string {
  switch (reason) {
    case 'heic_unavailable':
      return t("HEIC photos can't be converted on this server. Save the photo as JPEG or PNG and upload it again.");
    case 'heic_invalid':
      return t('This HEIC file could not be read. It may be damaged or a multi-photo file. Export it as JPEG or PNG and try again.');
    case 'too_large':
      return t('This file is too large. The limit is {size} MB.', {size: vars.size});
    case 'unsupported_type':
      return t("This file type isn't supported.");
    case 'network':
      return t('Upload failed. Check your connection and try again.');
    case 'rejected':
      return vars.message ?? t('Upload failed. Please try again.');
    default:
      return t('Upload failed. Please try again.');
  }
}

/**
 * Why a HEIC file cannot be sent, or null when it can. `kind` is what {@link sniffHeic} read from its bytes; a file whose
 * type says it is a sequence is refused whatever its bytes say.
 */
export function heicUploadError(file: File, kind: HeicKind, limits: UploadLimits): UploadErrorReason | null {
  if (!isHeic(file)) return null;
  if (!limits.heic) return 'heic_unavailable';
  if (kind !== 'heic' || HEIC_SEQUENCE_MIME_TYPES.includes(normalizeMime(file.type))) return 'heic_invalid';
  if (file.size > HEIC_INPUT_LIMITS.maxBytes) return 'too_large';
  return null;
}

/** `IMG_0001.HEIC` is shown as `img_0001.jpg`, the name of the JPEG the edge serves; other names are returned as they are. */
export function heicDisplayName(filename: string): string {
  return /\.hei[cf]$/i.test(filename) ? `${filename.replace(/\.[^./]*$/, '').toLowerCase()}.jpg` : filename;
}

/**
 * `<base>/cdn-cgi/image/<options>/<source>`: the URL Cloudflare Images answers. A source on the media domain is made
 * relative to it; null when no transformation origin is configured.
 */
export function cloudflareImageUrl(baseUrl: string | null | undefined, options: string, source: string): string | null {
  if (!baseUrl) return null;
  const base = baseUrl.replace(/\/+$/, '');
  const relative = source.startsWith(`${base}/`) ? source.slice(base.length + 1) : source;
  return `${base}/cdn-cgi/image/${options}/${relative}`;
}

/** A browser-displayable JPEG of a HEIC source (no browser but Safari draws HEIC); null when the transformation is not configured. */
export function heicPreviewUrl(baseUrl: string | null | undefined, source: string): string | null {
  return cloudflareImageUrl(baseUrl, 'format=jpeg,quality=90,fit=scale-down,width=1440', source);
}

interface ConfigWithStorage {
  features?: {storage?: {s3Enabled?: boolean; heic?: boolean; mediaTransformBaseUrl?: string | null}};
}

/** The upload limits for the instance: HEIC is taken only when the server says so and a transformation origin exists to convert it. */
export function mediaUploadLimitsFor(config: ConfigWithStorage | undefined): UploadLimits {
  const storage = config?.features?.storage;
  return uploadLimits(storage?.heic === true && Boolean(storage.mediaTransformBaseUrl));
}
