import {randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdtemp, open, rm, stat} from 'node:fs/promises';
import dns from 'node:dns/promises';
import net from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {classifyMedia, MEDIA_HARD_LIMIT_BYTES, type MediaKind} from '@plunk/shared';
import type {Media} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import {WorkflowExecutionService} from '../WorkflowExecutionService.js';
import * as S3Service from '../S3Service.js';
import {heicEnabled, signatureMatches} from './MediaUploads.js';
import {hostAllowed, type MediaSource} from './sources/MediaSources.js';

/**
 * The one way a remote file becomes a temporary upload (TryPost `RemoteMediaImporter`): an SSRF guard and the host
 * allow-list on every hop, a byte cap while streaming, the MIME sniffed from the bytes, then the cap of its type.
 * This is storage, not processing: the bytes go from the provider to the bucket without being decoded.
 */
export const IMPORT_FAILURES = {
  unreachable: 'unreachable',
  hostNotAllowed: 'host_not_allowed',
  typeNotAllowed: 'type_not_allowed',
  tooLarge: 'too_large',
} as const;
export type ImportFailure = (typeof IMPORT_FAILURES)[keyof typeof IMPORT_FAILURES] | string;

export interface RemoteFile {
  url: string;
  filename: string;
  headers?: Record<string, string>;
  allowedHosts?: string[] | null;
  source?: MediaSource | null;
  sourceMeta?: Record<string, unknown>;
}

export type ImportResult = {media: Media; failure?: undefined} | {media?: undefined; failure: ImportFailure};

const MAX_FILENAME_LENGTH = 255;
const MAX_REDIRECTS = 5;
const SNIFFED_MIMES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'video/mp4', 'video/quicktime', 'application/pdf'] as const;
const EXTENSIONS: Record<string, string> = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'application/pdf': 'pdf'};

/** The MIME of a file from its first bytes (what the provider says it is is not trusted). */
export function sniffMime(head: Buffer): string | null {
  return SNIFFED_MIMES.find(mime => signatureMatches(mime, head)) ?? null;
}

const stripBrackets = (hostname: string): string => (hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname);

class Blocked extends Error {
  constructor(readonly failure: ImportFailure) {
    super(failure);
  }
}

/** Resolves the host and refuses private, loopback and metadata addresses (the check runs on every hop). */
async function assertPublicHost(url: URL): Promise<void> {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Blocked(IMPORT_FAILURES.unreachable);
  const hostname = stripBrackets(url.hostname);
  const address = net.isIP(hostname) ? hostname : (await dns.lookup(hostname)).address;
  if (WorkflowExecutionService.isPrivateIp(address)) throw new Blocked(IMPORT_FAILURES.unreachable);
}

/** The filename kept for the row: its base name, at most 255 characters, else `download.<ext>` from the MIME. */
export function importFilename(filename: string, mime: string): string {
  const name = (filename.replace(/\\/g, '/').split('/').pop() ?? '').trim();
  if (name === '' || name === '.' || name === '..') return `download.${EXTENSIONS[mime] ?? 'bin'}`;
  if ([...name].length <= MAX_FILENAME_LENGTH) return name;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1, dot + 17) : '';
  const suffix = extension === '' ? '' : `.${extension}`;
  return [...(dot > 0 ? name.slice(0, dot) : name)].slice(0, MAX_FILENAME_LENGTH - suffix.length).join('') + suffix;
}

interface Download {
  path: string;
  head: Buffer;
  bytes: number;
}

export interface ImportOptions {
  /** Bounds the whole transfer, redirects included: a transfer that ends past it fails as `unreachable` before anything is stored. */
  deadline?: Date | null;
  followRedirects?: boolean;
  timeoutSeconds?: number;
}

const pastDeadline = (deadline: Date | null | undefined): boolean => deadline != null && Date.now() >= deadline.getTime();

/** Streams the file to a temporary path under a byte cap; a failure reason when blocked, oversized or unsuccessful. */
async function download(file: RemoteFile, cap: number, dir: string, options: ImportOptions): Promise<Download | ImportFailure> {
  if (pastDeadline(options.deadline)) return IMPORT_FAILURES.unreachable;
  const allowed = file.allowedHosts ?? null;
  let current = file.url;
  let headers: Record<string, string> = {...(file.headers ?? {})};
  const timeoutMs = Math.max(1, Math.min((options.timeoutSeconds ?? 600) * 1000, options.deadline ? options.deadline.getTime() - Date.now() : Number.MAX_SAFE_INTEGER));
  const signal = AbortSignal.timeout(timeoutMs);
  const target = path.join(dir, randomUUID());
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      await assertPublicHost(new URL(current));
      const response = await fetch(current, {headers, redirect: 'manual', signal});
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!options.followRedirects || !location) return IMPORT_FAILURES.unreachable;
        const next = new URL(location, current).toString();
        if (!hostAllowed(next, allowed)) return IMPORT_FAILURES.hostNotAllowed;
        // The token meant for the first host is never forwarded to another one (TryPost `SafeHttpFetcher`).
        if (new URL(next).host !== new URL(current).host) headers = {};
        current = next;
        continue;
      }
      if (!response.ok || !response.body) return IMPORT_FAILURES.unreachable;
      const declared = Number(response.headers.get('content-length') ?? 0);
      if (declared > cap) {
        await response.body.cancel().catch(() => undefined);
        return IMPORT_FAILURES.tooLarge;
      }
      const sink = await open(target, 'w');
      let bytes = 0;
      let head = Buffer.alloc(0);
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          bytes += chunk.length;
          if (bytes > cap) return IMPORT_FAILURES.tooLarge;
          if (head.length < 32) head = Buffer.concat([head, Buffer.from(chunk.subarray(0, 32 - head.length))]);
          await sink.write(chunk);
        }
      } finally {
        await sink.close();
      }
      if (bytes === 0) return IMPORT_FAILURES.unreachable;
      return {path: target, head, bytes};
    }
    return IMPORT_FAILURES.unreachable;
  } catch (error) {
    return error instanceof Blocked ? error.failure : IMPORT_FAILURES.unreachable;
  }
}

/**
 * Imports a remote file into the workspace's library as a temporary upload. `allowedTypes` are the media kinds the
 * file may be; the cap is that of the largest of them while streaming and that of the real type afterwards.
 */
export async function importRemoteFile(workspaceId: string, file: RemoteFile, allowedTypes: readonly MediaKind[], options: ImportOptions = {}): Promise<ImportResult> {
  if (allowedTypes.length === 0) return {failure: IMPORT_FAILURES.typeNotAllowed};
  if (!hostAllowed(file.url, file.allowedHosts ?? null)) return {failure: IMPORT_FAILURES.hostNotAllowed};
  if (!S3Service.isS3Enabled()) return {failure: IMPORT_FAILURES.unreachable};

  const dir = await mkdtemp(path.join(tmpdir(), 'plunk-media-'));
  try {
    const cap = Math.max(...allowedTypes.map(kind => MEDIA_HARD_LIMIT_BYTES[kind]));
    const result = await download(file, cap, dir, options);
    if (typeof result === 'string') return {failure: result};
    if (pastDeadline(options.deadline)) return {failure: IMPORT_FAILURES.unreachable};

    const mime = sniffMime(result.head);
    if (mime === null || (mime === 'image/heic' && !heicEnabled())) return {failure: IMPORT_FAILURES.typeNotAllowed};
    const kind = classifyMedia(mime);
    if (kind === null || !allowedTypes.includes(kind)) return {failure: IMPORT_FAILURES.typeNotAllowed};
    if (result.bytes > MEDIA_HARD_LIMIT_BYTES[kind]) return {failure: IMPORT_FAILURES.tooLarge};
    const size = (await stat(result.path)).size;

    const token = randomUUID();
    const key = S3Service.objectKey(workspaceId, `uploads/${randomUUID()}.${EXTENSIONS[mime] ?? 'bin'}`);
    await S3Service.putObject(key, createReadStream(result.path), mime, size);
    try {
      const media = await prisma.media.create({
        data: {
          workspaceId,
          uploadToken: token,
          type: kind,
          path: key,
          originalFilename: importFilename(file.filename, mime),
          mimeType: mime,
          size: BigInt(size),
          meta: {uploadedAt: new Date().toISOString(), ...(file.source ? {source: file.source, source_meta: file.sourceMeta ?? {}} : {})} as object,
        },
      });
      return {media};
    } catch (error) {
      await S3Service.deleteObject(key).catch(() => undefined);
      throw error;
    }
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}
