import {network} from '../network';

import {heicUploadError, sniffHeic, type UploadErrorReason} from './heic';
import {isHeic, isImage, isVideo, uploadTypeOf, type UploadLimits} from './mediaType';
import {probeImageSize, probeVideo} from './videoCover';

/**
 * Direct upload to storage (plan A3): the browser asks the API for a presigned URL, PUTs the file to the bucket itself
 * (the Plunk server never receives the bytes) and confirms. The queue around it is TryPost's `useMediaUpload`: every file
 * is checked against the limits before anything is sent, at most three uploads run at once across all queues, and
 * finished items are handed to `onReady` in the order the files were added.
 */

/** A media item as the composer keeps it (`PostMediaItem` plus the upload token until the post adopts it). */
export interface UploadedMedia {
  id: string;
  path: string;
  url: string;
  type: 'image' | 'video' | 'document';
  mime_type: string;
  original_filename: string;
  size: number;
  upload_token: string;
  created_at: string;
  meta: Record<string, unknown>;
}

interface UploadTicket {
  token: string;
  mediaId: string;
  url: string;
  headers: Record<string, string>;
}

export interface CompletedUpload {
  id: string;
  uploadToken: string;
  url: string;
  path: string;
  type: 'image' | 'video' | 'document';
  mimeType: string;
  originalFilename: string;
  size: number;
  meta: Record<string, unknown>;
}

export class UploadError extends Error {
  constructor(
    public readonly reason: UploadErrorReason,
    public readonly serverMessage?: string,
  ) {
    super(reason);
  }
}

export interface DirectUploadOptions {
  workspaceId: string;
  file: File;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  /** Used by tests and by callers that already measured the file. */
  measure?: (file: File) => Promise<{width?: number; height?: number; duration?: number}>;
  put?: typeof putObject;
}

/** Width, height and duration the browser reports when it registers the upload; a file it cannot read is sent without them. */
export async function measureFile(file: File): Promise<{width?: number; height?: number; duration?: number}> {
  if (isImage({mime_type: file.type, original_filename: file.name}) && !isHeic(file)) {
    const size = await probeImageSize(file);
    return size ?? {};
  }
  if (isVideo({mime_type: file.type, original_filename: file.name})) {
    const probe = await probeVideo(file);
    return {...(probe.width && probe.height ? {width: probe.width, height: probe.height} : {}), ...(probe.duration ? {duration: probe.duration} : {})};
  }
  return {};
}

/** PUTs the file to the presigned URL with upload progress; rejects with a `TypeError` on a network failure and an `AbortError` when cancelled. */
export function putObject(url: string, headers: Record<string, string>, file: File, options: {signal?: AbortSignal; onProgress?: (percent: number) => void} = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = event => {
      if (event.lengthComputable) options.onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    request.onload = () => (request.status >= 200 && request.status < 300 ? resolve() : reject(new UploadError('server')));
    request.onerror = () => reject(new TypeError('Network error'));
    request.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    const abort = () => request.abort();
    if (options.signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    options.signal?.addEventListener('abort', abort, {once: true});
    request.send(file);
  });
}

export const toMedia = (completed: CompletedUpload): UploadedMedia => ({
  id: completed.id,
  path: completed.path,
  url: completed.url,
  type: completed.type,
  mime_type: completed.mimeType,
  original_filename: completed.originalFilename,
  size: completed.size,
  upload_token: completed.uploadToken,
  created_at: new Date().toISOString(),
  meta: completed.meta,
});

const failure = (error: unknown): never => {
  if (error instanceof UploadError || (error instanceof DOMException && error.name === 'AbortError')) throw error;
  if (error instanceof TypeError) throw new UploadError('network');
  const status = (error as {status?: number} | null)?.status;
  if (status === 422 || status === 400 || status === 413) throw new UploadError('rejected', (error as Error).message);
  throw new UploadError('server');
};

/** The whole flow for one file: validate the bytes of a HEIC, measure, request the URL, PUT, confirm. */
export async function directUpload(options: DirectUploadOptions): Promise<UploadedMedia> {
  const {workspaceId, file, signal, onProgress} = options;
  try {
    const dimensions = await (options.measure ?? measureFile)(file);
    const ticket = await network.fetch<{success: boolean; data: UploadTicket}>('POST', `/workspaces/${workspaceId}/media/uploads`, {
      filename: file.name,
      contentType: file.type || 'application/octet-stream',
      size: file.size,
      ...dimensions,
    } as never);
    await (options.put ?? putObject)(ticket.data.url, ticket.data.headers, file, {signal, onProgress});
    const done = await network.fetch<{success: boolean; data: CompletedUpload}>('POST', `/workspaces/${workspaceId}/media/uploads/${ticket.data.token}/complete`);
    return toMedia(done.data);
  } catch (error) {
    return failure(error);
  }
}

export type UploadEntry =
  | {key: string; state: 'uploading'; file: File; progress: number; controller: AbortController}
  | {key: string; state: 'error'; file: File; reason: UploadErrorReason; limitBytes?: number; message?: string};

export type PendingImport = {key: string; state: 'importing'; label: string; replaces: string | null} | {key: string; state: 'error'; label: string; reason: string};

export const MAX_CONCURRENT_UPLOADS = 3;
const RETRYABLE: readonly UploadErrorReason[] = ['network', 'server'];
export const isRetryable = (reason: UploadErrorReason): boolean => RETRYABLE.includes(reason);

/** One limit for every queue on the page, so the shared and per-channel trays together never run more than three uploads. */
const slots = {active: 0, waiting: new Set<() => void>()};
const releaseSlot = (): void => {
  slots.active = Math.max(0, slots.active - 1);
  [...slots.waiting].forEach(pump => pump());
};
/** Test hook: forgets every queue and slot. */
export const resetUploadSlots = (): void => {
  slots.active = 0;
  slots.waiting.clear();
};

let sequence = 0;
const nextKey = (): string => `upload-${++sequence}`;

const uploading = (key: string, file: File): UploadEntry => ({key, state: 'uploading', file, progress: 0, controller: new AbortController()});

export interface MediaUploadQueueOptions {
  workspaceId: string;
  limits: () => UploadLimits;
  onReady: (item: UploadedMedia, key: string, replaces?: string | null) => void;
  upload?: (file: File, handlers: {signal: AbortSignal; onProgress: (percent: number) => void}) => Promise<UploadedMedia>;
}

/** Owns one upload queue (TryPost `useMediaUpload`); `subscribe`/`getSnapshot` make it usable with `useSyncExternalStore`. */
export class MediaUploadQueue {
  private entriesState: UploadEntry[] = [];
  private importsState: PendingImport[] = [];
  private readonly active = new Set<string>();
  private readonly finished = new Map<string, UploadedMedia>();
  private readonly finishedImports = new Map<string, UploadedMedia>();
  private readonly listeners = new Set<() => void>();
  private snapshot = {entries: [] as UploadEntry[], imports: [] as PendingImport[], busy: false, failed: false};
  private readonly pumpBound = () => this.pump();

  constructor(private options: MediaUploadQueueOptions) {
    slots.waiting.add(this.pumpBound);
  }

  /** Points the queue at the options of the latest render (its limits, upload and ready callbacks). */
  setOptions(options: MediaUploadQueueOptions): void {
    this.options = options;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  private emit(): void {
    this.snapshot = {
      entries: this.entriesState,
      imports: this.importsState,
      busy: this.entriesState.some(entry => entry.state === 'uploading') || this.importsState.some(entry => entry.state === 'importing'),
      failed: this.entriesState.some(entry => entry.state === 'error') || this.importsState.some(entry => entry.state === 'error'),
    };
    this.listeners.forEach(listener => listener());
  }

  private find(key: string): UploadEntry | undefined {
    return this.entriesState.find(entry => entry.key === key);
  }

  private replace(key: string, next: UploadEntry | null): void {
    this.entriesState = this.entriesState.flatMap(entry => (entry.key === key ? (next ? [next] : []) : [entry]));
    this.emit();
  }

  private entryFor(key: string, file: File): UploadEntry {
    const limits = this.options.limits();
    if (isHeic(file) && !limits.heic) return {key, state: 'error', file, reason: 'heic_unavailable'};
    const type = uploadTypeOf(file, limits.extensions);
    if (!type) return {key, state: 'error', file, reason: 'unsupported_type'};
    const limitBytes = limits.max_bytes[type];
    if (file.size > limitBytes) return {key, state: 'error', file, reason: 'too_large', limitBytes};
    return uploading(key, file);
  }

  /** Hands finished uploads to `onReady` in the order the files were added; an error entry does not hold the ones after it. */
  private flush(): void {
    for (const entry of [...this.entriesState]) {
      if (entry.state === 'error') continue;
      const item = this.finished.get(entry.key);
      if (!item) return;
      this.finished.delete(entry.key);
      this.replace(entry.key, null);
      this.options.onReady(item, entry.key);
    }
  }

  private setProgress(key: string, progress: number): void {
    this.entriesState = this.entriesState.map(entry => (entry.key === key && entry.state === 'uploading' ? {...entry, progress} : entry));
    this.emit();
  }

  private failureOf(entry: UploadEntry, error: unknown): Extract<UploadEntry, {state: 'error'}> {
    const base = {key: entry.key, state: 'error' as const, file: entry.file};
    if (error instanceof UploadError) return {...base, reason: error.reason, ...(error.serverMessage ? {message: error.serverMessage} : {})};
    if (error instanceof TypeError) return {...base, reason: 'network'};
    return {...base, reason: 'server'};
  }

  private async start(entry: Extract<UploadEntry, {state: 'uploading'}>): Promise<void> {
    this.active.add(entry.key);
    try {
      if (isHeic(entry.file)) {
        const head = new Uint8Array(await entry.file.slice(0, 64).arrayBuffer());
        const reason = heicUploadError(entry.file, sniffHeic(head), this.options.limits());
        if (reason) throw new UploadError(reason);
      }
      const upload = this.options.upload ?? ((file, handlers) => directUpload({workspaceId: this.options.workspaceId, file, ...handlers}));
      this.finished.set(entry.key, await upload(entry.file, {signal: entry.controller.signal, onProgress: progress => this.setProgress(entry.key, progress)}));
    } catch (error) {
      if (!entry.controller.signal.aborted && this.find(entry.key)) this.replace(entry.key, this.failureOf(entry, error));
    } finally {
      this.active.delete(entry.key);
      this.flush();
      releaseSlot();
    }
  }

  private pump(): void {
    for (const entry of this.entriesState) {
      if (slots.active >= MAX_CONCURRENT_UPLOADS) return;
      if (entry.state === 'uploading' && !this.active.has(entry.key) && !this.finished.has(entry.key)) {
        slots.active++;
        void this.start(entry);
      }
    }
  }

  add = (files: File[]): void => {
    this.entriesState = [...this.entriesState, ...files.map(file => this.entryFor(nextKey(), file))];
    this.emit();
    this.pump();
  };

  retry = (key: string): void => {
    const entry = this.find(key);
    if (entry?.state !== 'error' || !isRetryable(entry.reason)) return;
    this.replace(key, uploading(key, entry.file));
    this.pump();
  };

  private flushImports(): void {
    for (const entry of [...this.importsState]) {
      if (entry.state === 'error') continue;
      const item = this.finishedImports.get(entry.key);
      if (!item) return;
      this.finishedImports.delete(entry.key);
      this.importsState = this.importsState.filter(pending => pending.key !== entry.key);
      this.emit();
      this.options.onReady(item, entry.key, entry.replaces);
    }
  }

  addPending = (importId: string, label: string, replaces: string | null = null): void => {
    this.importsState = [...this.importsState, {key: importId, state: 'importing', label, replaces}];
    this.emit();
  };

  resolvePending = (importId: string, item: UploadedMedia | null, reason = 'import_failed'): void => {
    const pending = this.importsState.find(entry => entry.key === importId);
    if (pending?.state !== 'importing') return;
    if (item) {
      this.finishedImports.set(importId, item);
      this.flushImports();
      return;
    }
    this.importsState = this.importsState.map(entry => (entry.key === importId ? {key: importId, state: 'error' as const, label: pending.label, reason} : entry));
    this.emit();
    this.flushImports();
  };

  cancel = (key: string): void => {
    if (this.importsState.some(entry => entry.key === key)) {
      this.finishedImports.delete(key);
      this.importsState = this.importsState.filter(entry => entry.key !== key);
      this.emit();
      this.flushImports();
      return;
    }
    const entry = this.find(key);
    if (!entry) return;
    if (entry.state === 'uploading') entry.controller.abort();
    this.finished.delete(key);
    this.replace(key, null);
    this.flush();
    this.pump();
  };

  remove = this.cancel;

  clear = (): void => {
    for (const entry of this.entriesState) if (entry.state === 'uploading') entry.controller.abort();
    this.finished.clear();
    this.finishedImports.clear();
    this.entriesState = [];
    this.importsState = [];
    this.emit();
  };

  /** Aborts what is running and leaves the shared slots (the component using the queue is gone). */
  dispose = (): void => {
    slots.waiting.delete(this.pumpBound);
    this.clear();
  };
}
