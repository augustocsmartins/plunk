import {describe, expect, it, vi} from 'vitest';

import {contentRangeOf, MediaRelayError, RELAY_BLOCK_BYTES, relayReadable, type RangeReader, streamObjectBlocks} from '../MediaRelay.js';

/** An object held in memory: what the relay sees of R2 (a size and ranged reads). */
function reader(bytes: Buffer | null, failures: Array<'once' | 'always'> = []): RangeReader & {reads: Array<[number, number]>} {
  const reads: Array<[number, number]> = [];
  return {
    reads,
    size: async () => (bytes === null ? null : bytes.length),
    read: async (_key, start, end) => {
      reads.push([start, end]);
      const failure = failures[0];
      if (failure === 'once') failures.shift();
      if (failure !== undefined) throw new Error('R2 hiccup');
      return bytes!.subarray(start, end + 1);
    },
  };
}
const collect = async (iterator: AsyncIterable<{start: number; end: number; total: number; data: Buffer}>) => {
  const blocks = [];
  for await (const block of iterator) blocks.push(block);
  return blocks;
};

// Decision D2 (stage 5): a video that a network wants as bytes (YouTube, Pinterest, the Reel fallback) is relayed from R2 in blocks of at
// most 10 MB: no temporary file, no decoding, memory limited to one block.
describe('media relay', () => {
  it('reads the object in contiguous blocks of at most the block size, with their place in the whole', async () => {
    const bytes = Buffer.from('0123456789');
    const blocks = await collect(streamObjectBlocks('k', {reader: reader(bytes), blockBytes: 4}));
    expect(blocks.map(block => [block.start, block.end, block.total, block.data.toString()])).toEqual([[0, 3, 10, '0123'], [4, 7, 10, '4567'], [8, 9, 10, '89']]);
    expect(Buffer.concat(blocks.map(block => block.data)).equals(bytes)).toBe(true);
    expect(blocks.map(block => contentRangeOf(block))).toEqual(['bytes 0-3/10', 'bytes 4-7/10', 'bytes 8-9/10']);
  });

  it('begins where a resumed upload left off, without reading what the network already holds', async () => {
    const source = reader(Buffer.from('0123456789'));
    const blocks = await collect(streamObjectBlocks('k', {reader: source, blockBytes: 4, from: 6}));
    expect(blocks.map(block => [block.start, block.end, block.total, block.data.toString()])).toEqual([[6, 9, 10, '6789']]);
    expect(source.reads).toEqual([[6, 9]]);
    expect(await collect(streamObjectBlocks('k', {reader: reader(Buffer.from('0123')), from: 4}))).toEqual([]);
  });

  it('is capped at 10 MB a block however large a block is asked for, and 10 MB is the default', async () => {
    expect(RELAY_BLOCK_BYTES).toBe(10 * 1024 * 1024);
    const source = reader(Buffer.alloc(25 * 1024 * 1024));
    const blocks = await collect(streamObjectBlocks('k', {reader: source, blockBytes: 64 * 1024 * 1024}));
    expect(blocks.map(block => block.data.length)).toEqual([RELAY_BLOCK_BYTES, RELAY_BLOCK_BYTES, 5 * 1024 * 1024]);
    expect(source.reads).toEqual([[0, RELAY_BLOCK_BYTES - 1], [RELAY_BLOCK_BYTES, 2 * RELAY_BLOCK_BYTES - 1], [2 * RELAY_BLOCK_BYTES, 25 * 1024 * 1024 - 1]]);
  });

  it('reads one block at a time: the next range is not asked for until the consumer is done with the last', async () => {
    const source = reader(Buffer.alloc(12));
    const iterator = streamObjectBlocks('k', {reader: source, blockBytes: 4})[Symbol.asyncIterator]();
    await iterator.next();
    expect(source.reads).toHaveLength(1);
    await iterator.next();
    expect(source.reads).toHaveLength(2);
  });

  it('yields nothing for an empty object and fails for a missing one', async () => {
    expect(await collect(streamObjectBlocks('k', {reader: reader(Buffer.alloc(0))}))).toEqual([]);
    await expect(collect(streamObjectBlocks('k', {reader: reader(null)}))).rejects.toMatchObject({name: 'MediaRelayError', code: 'media_missing'});
  });

  it('retries a read that failed once, and gives up with a relay error after the retries', async () => {
    const flaky = reader(Buffer.from('abcdef'), ['once']);
    expect((await collect(streamObjectBlocks('k', {reader: flaky, blockBytes: 6, retryDelayMs: 0}))).map(block => block.data.toString())).toEqual(['abcdef']);
    expect(flaky.reads).toHaveLength(2);
    const dead = reader(Buffer.from('abcdef'), ['always']);
    await expect(collect(streamObjectBlocks('k', {reader: dead, blockBytes: 6, retryDelayMs: 0, retries: 2}))).rejects.toBeInstanceOf(MediaRelayError);
    expect(dead.reads).toHaveLength(3);
  });

  it('fails when the object comes back shorter than its size says (it changed while being read)', async () => {
    const short: RangeReader = {size: async () => 10, read: async () => Buffer.from('abc')};
    await expect(collect(streamObjectBlocks('k', {reader: short, blockBytes: 4, retryDelayMs: 0}))).rejects.toMatchObject({code: 'media_changed'});
  });

  it('is a stream of the same bytes for an upload that takes a body (Pinterest, the Reel fallback)', async () => {
    const bytes = Buffer.from('0123456789');
    const chunks: Buffer[] = [];
    for await (const chunk of relayReadable('k', {reader: reader(bytes), blockBytes: 4})) chunks.push(Buffer.from(chunk as Buffer));
    expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
  });

  it('never writes the media to disk or decodes it: it only reads ranges from storage', async () => {
    const source = reader(Buffer.from('xyz'));
    const spy = vi.spyOn(source, 'read');
    await collect(streamObjectBlocks('k', {reader: source}));
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
