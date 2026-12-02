/**
 * The relay of a stored video to a network that wants the bytes (stage 5, decision D2): YouTube's resumable upload, Pinterest's video
 * upload and the Facebook Reel fallback. The server reads the object from R2 in ranges of at most 10 MB and hands each block on: no
 * temporary file, no decoding, no transcoding. Memory is one block. It is transport, not processing; every network that can pull a
 * video from its public URL does, and never comes through here.
 *
 * What a publisher does with the blocks: YouTube PUTs each one with `Content-Range: <contentRangeOf(block)>`; Pinterest and the Facebook
 * fallback pass the whole as a stream (`relayReadable`). The job timeout (900 s, as TryPost) is the practical ceiling of a video.
 */
import {Readable} from 'node:stream';

import {headObject, readObjectRange} from '../S3Service.js';

export const RELAY_BLOCK_BYTES = 10 * 1024 * 1024;
const DEFAULT_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 500;

/** A ranged read of stored bytes: the part of R2 the relay needs, behind an interface so a test needs no storage. */
export interface RangeReader {
  /** The object's size in bytes, or null when it does not exist. */
  size(key: string): Promise<number | null>;
  /** The bytes from `start` to `end`, both inclusive. */
  read(key: string, start: number, end: number): Promise<Buffer>;
}

export const r2Reader: RangeReader = {
  size: async key => (await headObject(key))?.size ?? null,
  read: readObjectRange,
};

export type MediaRelayErrorCode = 'media_missing' | 'media_read_failed' | 'media_changed';

export class MediaRelayError extends Error {
  constructor(readonly code: MediaRelayErrorCode, message: string) {
    super(message);
    this.name = 'MediaRelayError';
  }
}

export interface RelayBlock {
  /** First and last byte of this block in the object, both inclusive. */
  start: number;
  end: number;
  /** The object's size. */
  total: number;
  data: Buffer;
}

export interface RelayOptions {
  reader?: RangeReader;
  /** Never more than {@link RELAY_BLOCK_BYTES}. */
  blockBytes?: number;
  retries?: number;
  retryDelayMs?: number;
  /** Where to begin, for an upload that resumes (YouTube's session already holds the first bytes); the blocks still end at the object's size. */
  from?: number;
}

/** `Content-Range` of a block, as YouTube's resumable upload takes it: `bytes 0-10485759/25165824`. */
export const contentRangeOf = (block: Pick<RelayBlock, 'start' | 'end' | 'total'>): string => `bytes ${block.start}-${block.end}/${block.total}`;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** The stored object as blocks, lazily: the next range is read only when the consumer asks for the next block. */
export async function* streamObjectBlocks(key: string, options: RelayOptions = {}): AsyncGenerator<RelayBlock> {
  const reader = options.reader ?? r2Reader;
  const blockBytes = Math.min(Math.max(1, Math.trunc(options.blockBytes ?? RELAY_BLOCK_BYTES)), RELAY_BLOCK_BYTES);
  const retries = options.retries ?? DEFAULT_RETRIES;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

  const total = await reader.size(key);
  if (total === null) throw new MediaRelayError('media_missing', 'The stored media does not exist');

  for (let start = Math.min(Math.max(0, Math.trunc(options.from ?? 0)), total); start < total; start += blockBytes) {
    const end = Math.min(start + blockBytes, total) - 1;
    let data: Buffer | null = null;
    for (let attempt = 0; data === null; attempt++) {
      try {
        data = await reader.read(key, start, end);
      } catch {
        if (attempt >= retries) throw new MediaRelayError('media_read_failed', 'The stored media could not be read');
        await sleep(retryDelayMs);
      }
    }
    if (data.length !== end - start + 1) throw new MediaRelayError('media_changed', 'The stored media changed while it was being read');
    yield {start, end, total, data};
  }
}

/** The stored object as a byte stream for an upload that takes a body, one block in memory at a time. */
export const relayReadable = (key: string, options: RelayOptions = {}): Readable =>
  Readable.from((async function* () {
    for await (const block of streamObjectBlocks(key, options)) yield block.data;
  })());
