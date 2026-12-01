import type {Media} from '@plunk/db';
import {ALT_TEXT_MAX_LENGTH, isUuid} from '@plunk/shared';
import type {Readable} from 'node:stream';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import * as S3Service from '../S3Service.js';
import {AI_MESSAGES, badGateway, failWith, fieldError} from './AiErrors.js';
import {AiError, chat, promptLanguage} from './AiService.js';
import {altTextInstructions} from './prompts.js';

/** Larger than any image a post takes (`MEDIA_HARD_LIMIT_BYTES.image`), so a bigger object is not read into memory. */
const IMAGE_READ_LIMIT_BYTES = 10 * 1024 * 1024;

const readAll = async (stream: Readable, limit: number): Promise<Buffer | null> => {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += part.length;
    if (total > limit) return null;
    chunks.push(part);
  }
  return Buffer.concat(chunks);
};

/**
 * Alt text for an image the post owns or a temporary upload of the workspace (TryPost `ResolveWorkspaceMedia`): a library
 * row, another workspace's file and a missing id are all 404, a video is a 422. The image bytes go to the vision model
 * and nothing is written to the row. Only the file reaches the provider.
 */
export async function resolveAltTextImage(workspaceId: string, mediaId: unknown): Promise<Media> {
  if (mediaId === undefined || mediaId === null || mediaId === '') return failWith([fieldError('media_id', AI_MESSAGES.required, 'validation.required')]);
  if (!isUuid(mediaId)) return failWith([fieldError('media_id', AI_MESSAGES.uuid, 'validation.uuid')]);
  const media = await prisma.media.findFirst({
    where: {id: mediaId, workspaceId, OR: [{postId: {not: null}}, {ideaId: {not: null}}, {uploadToken: {not: null}}]},
  });
  if (!media) throw new NotFound('Media');
  if (media.type !== 'image') return failWith([fieldError('media_id', AI_MESSAGES.altImageOnly, 'ai.image_only')]);
  return media;
}

/** Reads the stored image and asks the vision model; the suggestion is returned, never saved. */
export async function generateMediaAltText(media: Pick<Media, 'path' | 'mimeType'>, locale: string): Promise<string> {
  const stored = await S3Service.readObject(media.path);
  if (!stored) throw new NotFound('Media');
  const data = await readAll(stored.body, IMAGE_READ_LIMIT_BYTES);
  if (!data) throw badGateway(AI_MESSAGES.altError);
  try {
    const text = (await chat({instructions: altTextInstructions(promptLanguage(locale)), prompt: 'Write the alt text for this image.', image: {mimeType: media.mimeType, data}, temperature: 0.2})).trim();
    return Array.from(text).slice(0, ALT_TEXT_MAX_LENGTH).join('');
  } catch (error) {
    if (error instanceof AiError) throw badGateway(AI_MESSAGES.altError);
    throw error;
  }
}
