import {randomUUID} from 'node:crypto';

import {classifyMedia, MEDIA_ALLOWED_MIME_TYPES, MEDIA_HARD_LIMIT_BYTES, type MediaKind} from '@plunk/shared';

import {prisma} from '../../database/prisma.js';
import {BadRequest, ConflictError, HttpException, NotFound} from '../../exceptions/index.js';
import * as S3Service from '../S3Service.js';
import {loadMediaTransformConfig} from './MediaTransforms.js';

/** Minutes a presigned upload URL stays valid. */
export const SIGNED_UPLOAD_TTL_MINUTES = 15;

/** File extensions each accepted MIME type may carry (the name can never smuggle in another type). */
const EXTENSIONS_BY_MIME: Record<string, readonly string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'video/mp4': ['mp4'],
  'video/quicktime': ['mov'],
  'application/pdf': ['pdf'],
};

/** HEIC/HEIF (what iPhones shoot): accepted only while Cloudflare Images can turn it into a JPEG (`MEDIA_TRANSFORM_BASE_URL`). */
const HEIC_EXTENSIONS_BY_MIME: Record<string, readonly string[]> = {'image/heic': ['heic', 'heif'], 'image/heif': ['heic', 'heif']};
const HEIC_SEQUENCE_MIMES = ['image/heic-sequence', 'image/heif-sequence'];
const HEIC_STILL_BRANDS = ['heic', 'heix', 'heim', 'heis', 'mif1'];
export const HEIC_UNAVAILABLE_MESSAGE = "HEIC photos can't be converted on this server. Save the photo as JPEG or PNG and upload it again.";
export const HEIC_INVALID_MESSAGE = 'This HEIC file could not be read. It may be damaged or a multi-photo file. Export it as JPEG or PNG and try again.';

/** Whether HEIC uploads are accepted: the edge conversion is configured. The server itself never decodes media. */
export const heicEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => loadMediaTransformConfig(env).transformBaseUrl !== null;

const ascii = (buffer: Buffer, start: number, end: number): string => buffer.subarray(start, end).toString('latin1');

/** Whether the first bytes of a stored file are those of its declared type (what the browser sent is not trusted). */
export function signatureMatches(mime: string, head: Buffer): boolean {
  switch (mime) {
    case 'image/jpeg':
      return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case 'image/png':
      return head.length >= 4 && head[0] === 0x89 && ascii(head, 1, 4) === 'PNG';
    case 'image/gif':
      return ['GIF87a', 'GIF89a'].includes(ascii(head, 0, 6));
    case 'image/webp':
      return ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP';
    case 'image/heic':
    case 'image/heif':
      return ascii(head, 4, 8) === 'ftyp' && [ascii(head, 8, 12), ...Array.from({length: 12}, (_, i) => ascii(head, 16 + i * 4, 20 + i * 4))].some(brand => HEIC_STILL_BRANDS.includes(brand)) && !['msf1', 'hevc', 'hevx', 'hevm', 'hevs'].includes(ascii(head, 8, 12));
    case 'video/mp4':
      return ascii(head, 4, 8) === 'ftyp';
    case 'video/quicktime':
      return ['ftyp', 'moov', 'wide', 'mdat', 'free', 'skip'].includes(ascii(head, 4, 8));
    case 'application/pdf':
      return ascii(head, 0, 5) === '%PDF-';
    default:
      return false;
  }
}

export interface UploadRequest {
  workspaceId: string;
  filename: string;
  contentType: string;
  size: number;
  width?: number;
  height?: number;
  duration?: number;
}

export interface UploadTicket {
  token: string;
  mediaId: string;
  key: string;
  url: string;
  headers: Record<string, string>;
  expiresIn: number;
  maxBytes: number;
}

const normalizeMime = (contentType: string): string => contentType.split(';')[0]!.trim().toLowerCase();

function extensionOf(filename: string): string {
  const name = filename.split(/[\\/]/).pop() ?? '';
  return name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
}

/** Checks a declared upload against the allow-list, the extension and the size cap of its kind. */
export function validateUpload(request: Pick<UploadRequest, 'filename' | 'contentType' | 'size'>): {mime: string; kind: MediaKind; extension: string} {
  const mime = normalizeMime(request.contentType);
  const heic = mime in HEIC_EXTENSIONS_BY_MIME || HEIC_SEQUENCE_MIMES.includes(mime);
  if (heic) {
    if (!heicEnabled()) throw new BadRequest(HEIC_UNAVAILABLE_MESSAGE);
    if (HEIC_SEQUENCE_MIMES.includes(mime)) throw new BadRequest(HEIC_INVALID_MESSAGE);
  }
  const kind = heic ? 'image' : (['image', 'video', 'document'] as const).find(candidate => MEDIA_ALLOWED_MIME_TYPES[candidate].includes(mime));
  if (!kind || classifyMedia(mime) !== kind) throw new BadRequest('File type is not supported');
  const extension = extensionOf(request.filename);
  if (!(EXTENSIONS_BY_MIME[mime] ?? HEIC_EXTENSIONS_BY_MIME[mime])?.includes(extension)) throw new BadRequest('File extension does not match its type');
  if (!Number.isInteger(request.size) || request.size <= 0) throw new BadRequest('File size is required');
  const max = MEDIA_HARD_LIMIT_BYTES[kind];
  if (request.size > max) throw new HttpException(413, `File is larger than the ${Math.round(max / 1024 / 1024)} MB limit for ${kind}s`);
  return {mime, kind, extension};
}

/**
 * Step one of a direct upload: validates the declared file and hands the browser a presigned PUT URL. A `Media`
 * row waits behind an upload token (like TryPost's temporary uploads) until the browser confirms the upload;
 * attaching it to a post, or the hourly prune (A4), decides its fate.
 */
export async function requestUpload(request: UploadRequest): Promise<UploadTicket> {
  if (!S3Service.isS3Enabled()) throw new HttpException(503, 'File uploads are not enabled. Please configure S3 storage.');
  const {mime, kind, extension} = validateUpload(request);

  const token = randomUUID();
  const key = S3Service.objectKey(request.workspaceId, `uploads/${randomUUID()}.${extension}`);
  const dimensions = Object.fromEntries(
    (['width', 'height', 'duration'] as const)
      .map(field => [field, request[field]] as const)
      .filter(([, value]) => typeof value === 'number' && Number.isFinite(value) && value > 0),
  );

  const media = await prisma.media.create({
    data: {
      workspaceId: request.workspaceId,
      uploadToken: token,
      type: kind,
      path: key,
      originalFilename: (request.filename.split(/[\\/]/).pop() ?? 'file').slice(0, 255),
      mimeType: mime,
      size: BigInt(request.size),
      meta: dimensions,
    },
  });

  const signed = await S3Service.presignUpload({key, contentType: mime, size: request.size, expiresIn: SIGNED_UPLOAD_TTL_MINUTES * 60});
  return {token, mediaId: media.id, key, url: signed.url, headers: signed.headers, expiresIn: signed.expiresIn, maxBytes: MEDIA_HARD_LIMIT_BYTES[kind]};
}

export interface CompletedUpload {
  id: string;
  uploadToken: string;
  url: string;
  path: string;
  type: MediaKind;
  mimeType: string;
  originalFilename: string;
  size: number;
  meta: Record<string, unknown>;
}

async function discard(mediaId: string, key: string): Promise<void> {
  await S3Service.deleteObject(key).catch(() => undefined);
  await prisma.media.delete({where: {id: mediaId}}).catch(() => undefined);
}

/**
 * Step two: after the browser's PUT, the stored object is checked against what was declared (it exists, same size
 * and type, and its first bytes are those of the type). A mismatch deletes the object and the row.
 */
export async function completeUpload(workspaceId: string, token: string): Promise<CompletedUpload> {
  const media = await prisma.media.findFirst({where: {uploadToken: token, workspaceId}});
  if (!media) throw new NotFound('Upload');
  const meta = (media.meta ?? {}) as Record<string, unknown>;

  if (meta.uploadedAt === undefined) {
    const stored = await S3Service.headObject(media.path);
    if (stored === null) throw new ConflictError('The file has not been uploaded yet');
    if (stored.size !== Number(media.size)) {
      await discard(media.id, media.path);
      throw new BadRequest('The uploaded file does not match the declared size');
    }
    if (stored.contentType !== null && normalizeMime(stored.contentType) !== media.mimeType) {
      await discard(media.id, media.path);
      throw new BadRequest('The uploaded file does not match the declared type');
    }
    if (!signatureMatches(media.mimeType, await S3Service.readObjectHead(media.path))) {
      await discard(media.id, media.path);
      throw new BadRequest(media.mimeType in HEIC_EXTENSIONS_BY_MIME ? HEIC_INVALID_MESSAGE : 'File contents do not match the declared type');
    }
    meta.uploadedAt = new Date().toISOString();
    await prisma.media.update({where: {id: media.id}, data: {meta: meta as object}});
  }

  return {
    id: media.id,
    uploadToken: token,
    url: S3Service.publicUrlFor(media.path),
    path: media.path,
    type: media.type,
    mimeType: media.mimeType,
    originalFilename: media.originalFilename,
    size: Number(media.size),
    meta,
  };
}
