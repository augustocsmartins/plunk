import {Controller, Get, Middleware, Post} from '@overnightjs/core';
import type {MediaKind} from '@plunk/shared';
import type {NextFunction, Request, Response} from 'express';

import {NotFound, ValidationError} from '../exceptions/index.js';
import {prisma} from '../database/prisma.js';
import {isAuthenticated} from '../middleware/auth.js';
import {mediaImportRateLimit} from '../middleware/rateLimit.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {findImport, startMediaImport, toCompletedUpload} from '../services/media/MediaImports.js';
import type {RemoteFile} from '../services/media/RemoteMediaImporter.js';
import {DRIVE_FILE_ID_PATTERN, driveRemoteFile} from '../services/media/sources/GoogleMedia.js';
import {GOOGLE_PHOTOS_SESSION_PATTERN, GooglePhotosPicker} from '../services/media/sources/GooglePhotos.js';
import {downloadHosts, hostAllowed, isSourceEnabled, mediaSourceSettings, type PickerSource} from '../services/media/sources/MediaSources.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const ALL_TYPES: MediaKind[] = ['image', 'video', 'document'];
const invalid = (field: string, code = 'invalid'): never => {
  throw new ValidationError([{field, message: `The ${field} is invalid`, code}], `The ${field} is invalid`);
};
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const str = (body: Record<string, unknown>, field: string, max: number, required = true): string => {
  const value = body[field];
  if (value === undefined || value === null || value === '') return required ? invalid(field, 'required') : '';
  if (typeof value !== 'string' || value.length > max) return invalid(field);
  return value;
};
const httpsOn = (field: string, value: string, hosts: string[]): string => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalid(field);
  }
  return url.protocol === 'https:' && hostAllowed(value, hosts) ? value : invalid(field);
};
const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

type Arm = {types: MediaKind[]; payload: (body: Record<string, unknown>, userId: string) => Promise<RemoteFile | string>};

/** One arm per importable source, the way TryPost's `StoreMediaImportRequest::arms()` has them. */
const ARMS: Record<string, Arm> = {
  giphy: {
    types: ['image'],
    payload: async body => {
      const url = httpsOn('url', str(body, 'url', 2048), downloadHosts('giphy'));
      const gifId = str(body, 'gif_id', 64);
      if (!/^[A-Za-z0-9]+$/.test(gifId)) invalid('gif_id');
      const giphyUrl = str(body, 'giphy_url', 2048, false);
      if (giphyUrl) httpsOn('giphy_url', giphyUrl, [hostOf(mediaSourceSettings().giphy.website)]);
      return {url, filename: `giphy-${gifId}.gif`, allowedHosts: downloadHosts('giphy'), source: 'giphy', sourceMeta: {gif_id: gifId, ...(giphyUrl ? {giphy_url: giphyUrl} : {})}};
    },
  },
  unsplash: {
    types: ['image'],
    payload: async body => {
      const settings = mediaSourceSettings().unsplash;
      const url = httpsOn('url', str(body, 'url', 2048), downloadHosts('unsplash'));
      const downloadLocation = httpsOn('download_location', str(body, 'download_location', 2048), [hostOf(settings.api)]);
      const authorUrl = str(body, 'author_url', 2048, false);
      if (authorUrl) httpsOn('author_url', authorUrl, [hostOf(settings.website)]);
      return {
        url,
        filename: str(body, 'filename', 255),
        allowedHosts: downloadHosts('unsplash'),
        source: 'unsplash',
        sourceMeta: {photo_id: str(body, 'photo_id', 255), author_name: str(body, 'author_name', 255), ...(authorUrl ? {author_url: authorUrl} : {}), download_location: downloadLocation},
      };
    },
  },
  google_drive: {
    types: ALL_TYPES,
    payload: async body => {
      const file = body.file;
      if (!isRecord(file) || Object.keys(file).some(key => !['id', 'name'].includes(key))) return invalid('file');
      const id = str(file, 'id', 255);
      if (!DRIVE_FILE_ID_PATTERN.test(id)) invalid('file.id');
      return driveRemoteFile(str(body, 'access_token', 4096), {id, name: str(file, 'name', 255)});
    },
  },
  google_photos: {
    types: ALL_TYPES,
    payload: async (body, userId) => {
      const sessionId = str(body, 'session_id', 255);
      if (!GOOGLE_PHOTOS_SESSION_PATTERN.test(sessionId)) invalid('session_id');
      if ((await GooglePhotosPicker.token(userId, sessionId)) === null) invalid('session_id', 'session_expired');
      return sessionId;
    },
  },
};

/** Starts the imports of what the media pickers hand over and reports each one's status (TryPost `MediaImportController`). */
@Controller('workspaces')
export class MediaImport {
  @Post(':workspaceId/media/imports')
  @Middleware([isAuthenticated, requireWorkspaceMember, mediaImportRateLimit])
  @CatchAsync
  public async start(req: Request, res: Response, _next: NextFunction) {
    const body = isRecord(req.body) ? req.body : {};
    if ('files' in body) invalid('files', 'prohibited');
    const source = body.source;
    if (typeof source !== 'string' || !(source in ARMS) || !isSourceEnabled(source as PickerSource)) invalid('source');
    const arm = ARMS[source as string]!;
    const userId = res.locals.auth.userId as string;
    const payload = await arm.payload(body, userId);
    const importIds = await startMediaImport(userId, req.params.workspaceId as string, payload, arm.types);
    return res.status(202).json({success: true, data: {import_id: importIds[0], import_ids: importIds}});
  }

  @Get(':workspaceId/media/imports/:importId')
  @Middleware([isAuthenticated, requireWorkspaceMember])
  @CatchAsync
  public async show(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    const importId = req.params.importId as string;
    const entry = /^[0-9a-f-]{36}$/i.test(importId) ? await findImport(importId, res.locals.auth.userId as string, workspaceId) : null;
    if (!entry) throw new NotFound('Import');
    const media = entry.mediaId ? await prisma.media.findFirst({where: {id: entry.mediaId, workspaceId}}) : null;
    return res.status(200).json({success: true, data: {status: entry.status, media: media ? toCompletedUpload(media) : null, reason: entry.reason, replaces: entry.replaces}});
  }
}
