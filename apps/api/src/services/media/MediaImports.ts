import {randomUUID} from 'node:crypto';

import type {MediaKind} from '@plunk/shared';
import type {Media} from '@plunk/db';

import {redis} from '../../database/redis.js';
import {decryptSocialToken, encryptSocialToken} from '../social/socialTokenCrypto.js';
import * as S3Service from '../S3Service.js';
import type {CompletedUpload} from './MediaUploads.js';
import {enqueueMediaImport, MEDIA_IMPORT_JOB} from './MediaImportQueue.js';
import {mediaSecretKey} from './sources/MediaSources.js';
import {GooglePhotosPicker} from './sources/GooglePhotos.js';
import type {RemoteFile} from './RemoteMediaImporter.js';

/** What a queued import is doing, kept in Redis for an hour and bound to the user and workspace that started it (TryPost `MediaImportStatus`). */
export const IMPORT_STATE = {pending: 'pending', done: 'done', failed: 'failed'} as const;
const STATUS_TTL_SECONDS = 3600;
const HEADERS_TTL_SECONDS = 600;

export interface ImportEntry {
  status: (typeof IMPORT_STATE)[keyof typeof IMPORT_STATE];
  userId: string;
  workspaceId: string;
  mediaId: string | null;
  reason: string | null;
  replaces: string | null;
}

const statusKey = (importId: string) => `media-import:${importId}`;
const headersKey = (importId: string) => `media-import-headers:${importId}`;

export async function pendingImport(importId: string, userId: string, workspaceId: string, replaces: string | null = null): Promise<void> {
  const entry: ImportEntry = {status: 'pending', userId, workspaceId, mediaId: null, reason: null, replaces};
  await redis.set(statusKey(importId), JSON.stringify(entry), 'EX', STATUS_TTL_SECONDS);
}

async function settle(importId: string, changes: Partial<ImportEntry>): Promise<void> {
  const raw = await redis.get(statusKey(importId));
  if (!raw) return;
  await redis.set(statusKey(importId), JSON.stringify({...(JSON.parse(raw) as ImportEntry), ...changes}), 'EX', STATUS_TTL_SECONDS);
}

export const completeImport = (importId: string, mediaId: string) => settle(importId, {status: 'done', mediaId});
export const failImport = (importId: string, reason: string) => settle(importId, {status: 'failed', reason});

/** The entry, or null when it expired or belongs to another user or workspace. */
export async function findImport(importId: string, userId: string, workspaceId: string): Promise<ImportEntry | null> {
  const raw = await redis.get(statusKey(importId));
  if (!raw) return null;
  const entry = JSON.parse(raw) as ImportEntry;
  return entry.userId === userId && entry.workspaceId === workspaceId ? entry : null;
}

/** Request headers of a pick (a Google bearer token) wait here, sealed, and never travel in the queued job (TryPost `MediaImportHeaders`). */
export async function putImportHeaders(importId: string, headers: Record<string, string>): Promise<void> {
  await redis.set(headersKey(importId), encryptSocialToken(JSON.stringify(headers), mediaSecretKey()), 'EX', HEADERS_TTL_SECONDS);
}

export async function pullImportHeaders(importId: string): Promise<Record<string, string>> {
  const sealed = (await redis.multi().get(headersKey(importId)).del(headersKey(importId)).exec())?.[0]?.[1];
  if (typeof sealed !== 'string') return {};
  try {
    const headers = JSON.parse(decryptSocialToken(sealed, mediaSecretKey())) as unknown;
    return headers && typeof headers === 'object' && !Array.isArray(headers) ? (headers as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export const forgetImportHeaders = (importId: string) => redis.del(headersKey(importId));

export interface ImportJobPayload {
  importId: string;
  workspaceId: string;
  userId: string;
  file: RemoteFile;
  types: MediaKind[];
  googlePhotosSession?: string | null;
}

/** The queued job is sealed (TryPost `ShouldBeEncrypted`): its URL and metadata never sit in Redis in the clear. */
export const sealJob = (payload: unknown): string => encryptSocialToken(JSON.stringify(payload), mediaSecretKey());
export const openJob = <T>(sealed: string): T => JSON.parse(decryptSocialToken(sealed, mediaSecretKey())) as T;

/**
 * Records a pending import for the user and workspace and queues the download of a file; its headers go to Redis, never
 * into the job. A string is a Google Photos picker session: every item picked in it becomes its own import, in the
 * user's order. Returns the import ids the composer waits on (TryPost `StartMediaImport`).
 */
export async function startMediaImport(userId: string, workspaceId: string, fileOrSession: RemoteFile | string, types: MediaKind[]): Promise<string[]> {
  if (typeof fileOrSession === 'string') return startGooglePhotosSession(userId, workspaceId, fileOrSession, types);
  const importId = randomUUID();
  await pendingImport(importId, userId, workspaceId);
  let file = fileOrSession;
  if (file.headers && Object.keys(file.headers).length > 0) {
    await putImportHeaders(importId, file.headers);
    file = {...file, headers: {}};
  }
  await enqueueMediaImport(MEDIA_IMPORT_JOB, sealJob({importId, workspaceId, userId, file, types} satisfies ImportJobPayload), importId);
  return [importId];
}

async function startGooglePhotosSession(userId: string, workspaceId: string, sessionId: string, types: MediaKind[]): Promise<string[]> {
  const picker = new GooglePhotosPicker();
  const accessToken = await GooglePhotosPicker.token(userId, sessionId);
  const files = accessToken === null ? null : await picker.pickedFiles(sessionId, accessToken);
  if (files === null) {
    await picker.discard(userId, sessionId);
    const importId = randomUUID();
    await pendingImport(importId, userId, workspaceId);
    await failImport(importId, GooglePhotosPicker.SESSION_EXPIRED);
    return [importId];
  }
  const downloads = files.filter(file => typeof file !== 'string');
  if (downloads.length === 0) await picker.discard(userId, sessionId);
  else await GooglePhotosPicker.trackImports(userId, sessionId, downloads.length);

  const ids: string[] = [];
  for (const file of files) {
    const importId = randomUUID();
    await pendingImport(importId, userId, workspaceId);
    if (typeof file === 'string') await failImport(importId, file);
    else await enqueueMediaImport(MEDIA_IMPORT_JOB, sealJob({importId, workspaceId, userId, file, types, googlePhotosSession: sessionId} satisfies ImportJobPayload), importId);
    ids.push(importId);
  }
  return ids;
}

/** A library row as the composer's tray takes it (the shape `completeUpload` answers). */
export function toCompletedUpload(media: Media): CompletedUpload {
  return {
    id: media.id,
    uploadToken: media.uploadToken ?? '',
    url: S3Service.publicUrlFor(media.path),
    path: media.path,
    type: media.type,
    mimeType: media.mimeType,
    originalFilename: media.originalFilename,
    size: Number(media.size),
    meta: (media.meta ?? {}) as Record<string, unknown>,
  };
}
