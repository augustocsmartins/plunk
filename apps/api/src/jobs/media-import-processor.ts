import {type Job, Worker} from 'bullmq';
import type {RedisOptions} from 'ioredis';
import signale from 'signale';

import {REDIS_URL} from '../app/constants.js';
import {prisma} from '../database/prisma.js';
import {CANVA_EXPORT_FAILURE, type CanvaExportPayload, exportCanvaDesign} from '../services/media/ExportCanvaDesign.js';
import {CANVA_EXPORT_JOB, importTimeoutSeconds, MEDIA_IMPORT_JOB, MEDIA_IMPORT_QUEUE} from '../services/media/MediaImportQueue.js';
import {completeImport, failImport, forgetImportHeaders, type ImportJobPayload, openJob, pullImportHeaders} from '../services/media/MediaImports.js';
import {IMPORT_FAILURES, importRemoteFile, type RemoteFile} from '../services/media/RemoteMediaImporter.js';
import {GooglePhotosPicker} from '../services/media/sources/GooglePhotos.js';
import {Unsplash} from '../services/media/sources/Unsplash.js';
import {parseRedisUrl} from '../utils/redis.js';

/** Whether the user still belongs to the workspace by the time the job runs (TryPost `can('createPost', $workspace)`). */
async function authorized(userId: string, workspaceId: string): Promise<boolean> {
  const [workspace, membership] = await Promise.all([
    prisma.workspace.findUnique({where: {id: workspaceId}, select: {id: true}}),
    prisma.membership.findUnique({where: {userId_workspaceId: {userId, workspaceId}}}),
  ]);
  return Boolean(workspace && membership);
}

async function store(payload: ImportJobPayload, file: RemoteFile): Promise<void> {
  const timeout = importTimeoutSeconds();
  const imported = await importRemoteFile(payload.workspaceId, file, payload.types, {deadline: new Date(Date.now() + Math.floor(timeout / 2) * 1000), followRedirects: true, timeoutSeconds: timeout});
  if (imported.failure !== undefined) return failImport(payload.importId, imported.failure);
  await completeImport(payload.importId, imported.media.id);
  const downloadLocation = (file.sourceMeta as {download_location?: unknown} | undefined)?.download_location;
  if (file.source === 'unsplash' && typeof downloadLocation === 'string' && downloadLocation !== '') await Unsplash.trackDownload(downloadLocation);
}

/** Downloads one picked file into the library (TryPost `ImportRemoteMedia::handle`). */
export async function importRemoteMedia(payload: ImportJobPayload): Promise<void> {
  const ok = await authorized(payload.userId, payload.workspaceId);
  if (payload.googlePhotosSession) {
    try {
      const accessToken = await GooglePhotosPicker.token(payload.userId, payload.googlePhotosSession);
      if (accessToken === null) return await failImport(payload.importId, GooglePhotosPicker.SESSION_EXPIRED);
      if (!ok) return await failImport(payload.importId, IMPORT_FAILURES.unreachable);
      await store(payload, {...payload.file, headers: GooglePhotosPicker.authorization(accessToken)});
    } finally {
      await new GooglePhotosPicker().releaseImport(payload.userId, payload.googlePhotosSession, payload.importId);
    }
    return;
  }
  const headers = await pullImportHeaders(payload.importId);
  if (!ok) return failImport(payload.importId, IMPORT_FAILURES.unreachable);
  await store(payload, Object.keys(headers).length > 0 ? {...payload.file, headers} : payload.file);
}

/** A job that died (a crash or the timeout): the tile fails and the Photos item is still released. */
export async function importRemoteMediaFailed(payload: ImportJobPayload): Promise<void> {
  await forgetImportHeaders(payload.importId);
  await failImport(payload.importId, IMPORT_FAILURES.unreachable);
  if (payload.googlePhotosSession) await new GooglePhotosPicker().releaseImport(payload.userId, payload.googlePhotosSession, payload.importId).catch(() => undefined);
}

export async function processMediaImportJob(job: Pick<Job, 'name' | 'data'>): Promise<void> {
  const {sealed} = job.data as {sealed: string};
  if (job.name === MEDIA_IMPORT_JOB) {
    const payload = openJob<ImportJobPayload>(sealed);
    try {
      await importRemoteMedia(payload);
    } catch (error) {
      await importRemoteMediaFailed(payload);
      throw error;
    }
    return;
  }
  if (job.name === CANVA_EXPORT_JOB) {
    const payload = openJob<CanvaExportPayload>(sealed);
    try {
      await exportCanvaDesign(payload);
    } catch (error) {
      await failImport(payload.importId, CANVA_EXPORT_FAILURE);
      throw error;
    }
    return;
  }
  throw new Error(`Unknown media import job: ${job.name}`);
}

export function createMediaImportWorker(): Worker {
  const connection: RedisOptions = {maxRetriesPerRequest: null, enableReadyCheck: false, ...parseRedisUrl(REDIS_URL)};
  const worker = new Worker(MEDIA_IMPORT_QUEUE, processMediaImportJob, {connection, concurrency: 3, lockDuration: (importTimeoutSeconds() + 30) * 1000});
  worker.on('failed', (job, err) => signale.error(`[MEDIA-IMPORT] Job ${job?.id} (${job?.name}) failed:`, err.name));
  worker.on('error', err => signale.error('[MEDIA-IMPORT] Worker error:', err.name));
  return worker;
}
