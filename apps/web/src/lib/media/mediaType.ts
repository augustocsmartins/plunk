import {MEDIA_ALLOWED_MIME_TYPES, MEDIA_EXTENSIONS, MEDIA_HARD_LIMIT_BYTES} from '@plunk/shared';

/**
 * Single source of truth for media-type detection in the browser (port of TryPost `lib/mediaType.ts`): every "is this an
 * image, a video or a PDF?" check goes through here so the answer cannot drift between components. The allow-lists come
 * from `@plunk/shared`, the same ones the API checks.
 */
export const MediaType = {Image: 'image', Video: 'video', Document: 'document'} as const;
export type MediaType = (typeof MediaType)[keyof typeof MediaType];

export const HEIC_MIME_TYPES: readonly string[] = ['image/heic', 'image/heif'];
/** Multi-image HEIF containers (bursts, Live Photos). */
export const HEIC_SEQUENCE_MIME_TYPES: readonly string[] = ['image/heic-sequence', 'image/heif-sequence'];
export const HEIC_EXTENSIONS: readonly string[] = ['heic', 'heif'];

const GIF_MIME = 'image/gif';
const MOV_MIME = 'video/quicktime';
const PDF_MIME = 'application/pdf';
const MEDIA_TYPES = Object.values(MediaType);

const isMediaType = (value: unknown): value is MediaType => MEDIA_TYPES.includes(value as MediaType);

/** Broader than the upload allow-list so files already stored in legacy formats still resolve. */
const CLASSIFIABLE_EXTENSIONS: Record<MediaType, readonly string[]> = {
  image: ['jpg', 'jpeg', 'jfif', 'png', 'gif', 'webp', 'avif', 'bmp', 'tif', 'tiff', 'svg', 'psd', 'heic', 'heif'],
  video: ['mp4', 'm4v', 'mov', 'avi', 'wmv', 'webm', 'mkv', 'mpeg', 'mpg', '3gp', 'flv', 'ogv'],
  document: ['pdf'],
};

/** A `File.name`, a storage key or a full URL, lower-cased; only an absolute URL is parsed (host, query and hash dropped). */
const pathOf = (nameOrPath: string | null | undefined): string => {
  const value = (nameOrPath ?? '').toLowerCase();
  if (!value.includes('://')) return value;
  try {
    return new URL(value).pathname;
  } catch {
    return '';
  }
};

const hasExtension = (path: string, extensions: readonly string[]): boolean => extensions.some(extension => path.endsWith(`.${extension}`));

/** Lower-cased `type/subtype` with any `; codecs=...` parameters dropped. */
export const normalizeMime = (mime: string | null | undefined): string => (mime ?? '').split(';')[0]!.trim().toLowerCase();

const ownsMime = (type: MediaType, mime: string): boolean => (type === MediaType.Document ? mime === PDF_MIME : mime.startsWith(`${type}/`));

export interface UploadLimits {
  max_bytes: Record<MediaType, number>;
  extensions: Record<MediaType, readonly string[]>;
  /** Whether the server takes HEIC/HEIF (the Cloudflare transformation is configured to turn it into a JPEG). */
  heic: boolean;
  /** Hours a temporary upload waits for a post to adopt it before the server prunes it (`MEDIA_UPLOAD_RETENTION_HOURS`). */
  upload_retention_hours: number;
}

/** The limits the API enforces (`@plunk/shared`); `heic` stays false until the server announces it takes the format. */
export const uploadLimits = (heic = false): UploadLimits => ({
  max_bytes: {...MEDIA_HARD_LIMIT_BYTES},
  extensions: {
    image: [...MEDIA_EXTENSIONS.image, ...(heic ? HEIC_EXTENSIONS : [])],
    video: [...MEDIA_EXTENSIONS.video],
    document: [...MEDIA_EXTENSIONS.document],
  },
  heic,
  upload_retention_hours: 24,
});

/** The `accept` attribute of a file input that takes any media we allow. */
export const acceptAttribute = (heic = false): string =>
  [...Object.values(MEDIA_ALLOWED_MIME_TYPES).flat(), ...(heic ? [...HEIC_MIME_TYPES, ...HEIC_EXTENSIONS.map(extension => `.${extension}`)] : [])].join(',');

/** The `accept` attribute of a file input that takes a still image (any allowed image but a GIF), like a video cover. */
export const stillImageAcceptAttribute = (): string => MEDIA_ALLOWED_MIME_TYPES.image.filter(mime => mime !== GIF_MIME).join(',');

/** Whether a browser `File` (or name + MIME) is HEIC/HEIF, by MIME or extension. */
export const isHeic = (file: {name?: string | null; type?: string | null} | null | undefined): boolean =>
  HEIC_MIME_TYPES.includes(normalizeMime(file?.type)) || HEIC_SEQUENCE_MIME_TYPES.includes(normalizeMime(file?.type)) || hasExtension(pathOf(file?.name), HEIC_EXTENSIONS);

interface ClassifiableMedia {
  type?: string | null;
  mime_type?: string | null;
  original_filename?: string | null;
  path?: string | null;
}

export const fromMimeType = (mime: string | null | undefined): MediaType | null => {
  const normalized = normalizeMime(mime);
  return MEDIA_TYPES.find(type => ownsMime(type, normalized)) ?? null;
};

export const fromExtension = (nameOrPath: string | null | undefined): MediaType | null => {
  const path = pathOf(nameOrPath);
  return MEDIA_TYPES.find(type => hasExtension(path, CLASSIFIABLE_EXTENSIONS[type])) ?? null;
};

/** A present MIME decides on its own; the extension is consulted only when there is no MIME at all. */
export const classifyBy = (mime: string | null | undefined, nameOrPath: string | null | undefined): MediaType | null =>
  normalizeMime(mime) === '' ? fromExtension(nameOrPath) : fromMimeType(mime);

/** Trusts the server-assigned `type` first, then the MIME, then the filename extension. */
export const classify = (item: ClassifiableMedia | null | undefined): MediaType | null => {
  if (!item) return null;
  return isMediaType(item.type) ? item.type : classifyBy(item.mime_type, item.original_filename ?? item.path);
};

export const isImage = (item: ClassifiableMedia | null | undefined): boolean => classify(item) === MediaType.Image;
export const isVideo = (item: ClassifiableMedia | null | undefined): boolean => classify(item) === MediaType.Video;
export const isDocument = (item: ClassifiableMedia | null | undefined): boolean => classify(item) === MediaType.Document;
export const isGif = (item: ClassifiableMedia | null | undefined): boolean => normalizeMime(item?.mime_type) === GIF_MIME;
export const isMov = (item: ClassifiableMedia | null | undefined): boolean =>
  normalizeMime(item?.mime_type) === MOV_MIME || hasExtension(pathOf(item?.original_filename ?? item?.path), ['mov']);

/** The MediaType an upload would be accepted as, judged by the file name against the allow-list, or null when refused. */
export const uploadTypeOf = (file: {name: string}, extensions: Record<MediaType, readonly string[]>): MediaType | null => {
  const path = pathOf(file.name);
  return MEDIA_TYPES.find(type => hasExtension(path, extensions[type])) ?? null;
};

/** What identifies a media item in a list: its upload token until it is hosted, then its id. */
export const mediaKey = (item: {upload_token?: string | null; id: string}): string => item.upload_token ?? item.id;
